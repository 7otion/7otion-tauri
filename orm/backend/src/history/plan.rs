use sqlx::sqlite::SqliteConnection;

use crate::error::Result;
use crate::model::SqlValue;

use super::clash::Clash;
use super::item::{Item, Want};
use super::kind::Kind;
use super::pointer::Pointer;
use super::remover::Remover;
use super::rows::{Rows, StoredRow, key_of};
use super::shape::{Shape, Shapes};
use super::written::Written;

/// What to do to the tables, and the clashes that keep it from being done. Foreign keys are to
/// be checked at the commit: rows are written before those they point at.
pub(crate) struct Plan<'s> {
    pub(crate) items: Vec<Item<'s>>,
    /// Rows that go so the step's own fit.
    pub(crate) yielding: Vec<(&'s Shape, StoredRow)>,
    pub(crate) clashes: Vec<Clash>,
}

impl Plan<'_> {
    pub(crate) async fn apply(
        self,
        connection: &mut SqliteConnection,
        shapes: &Shapes,
        pointers: &[Pointer],
    ) -> Result<Vec<Written>> {
        let mut written = Vec::new();
        let mut going = self.yielding;
        let mut changes = Vec::new();
        let mut arriving = Vec::new();

        for item in self.items {
            match item.want {
                Want::Create(row) => arriving.push((item.shape, None, row)),
                Want::Change(set) => changes.push((item.shape, item.key, set)),
                Want::Remove => {
                    Rows(connection).delete(item.shape, &item.key).await?;
                    written.push(Written::new(item.shape, Kind::Deleted, &item.key)?);
                }
                Want::RemoveWithPointing => going.extend(item.now.map(|row| (item.shape, row))),
            }
        }

        // Rows that trade unique values cannot be updated one by one: they are taken out first.
        for (shape, key, set) in changes {
            if takes_unique(shape, &set) {
                let Some(mut row) = Rows(connection).at(shape, &key).await? else {
                    continue;
                };
                Rows(connection).delete(shape, &key).await?;
                let columns: Vec<String> = set.keys().cloned().collect();
                row.extend(set);
                arriving.push((shape, Some((key, columns)), row));
            } else {
                Rows(connection).update(shape, &key, &set).await?;
                written.push(Written::updated(shape, &key, set.keys())?);
            }
        }

        written.extend(
            Remover::new(shapes, pointers)
                .remove(connection, going)
                .await?,
        );
        for (shape, before, row) in arriving {
            Rows(connection).insert(shape, &row).await?;
            written.extend(arrived(shape, before, &key_of(shape, &row))?);
        }
        Ok(written)
    }
}

fn takes_unique(shape: &Shape, set: &StoredRow) -> bool {
    shape
        .unique
        .iter()
        .flatten()
        .any(|column| set.contains_key(column))
}

/// A row that was there under another key is one gone and one come.
fn arrived(
    shape: &Shape,
    before: Option<(Vec<SqlValue>, Vec<String>)>,
    key: &[SqlValue],
) -> Result<Vec<Written>> {
    let created = Written::new(shape, Kind::Created, key)?;
    match before {
        Some((before, columns)) if before == key => {
            Ok(vec![Written::updated(shape, key, &columns)?])
        }
        Some((before, _)) => Ok(vec![Written::new(shape, Kind::Deleted, &before)?, created]),
        None => Ok(vec![created]),
    }
}
