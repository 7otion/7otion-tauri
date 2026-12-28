use sqlx::sqlite::SqliteConnection;

use crate::error::Result;
use crate::model::SqlValue;

use super::clash::Clash;
use super::item::Want;
use super::items::Items;
use super::kind::Kind;
use super::pointer::Pointer;
use super::remover::{Leaving, Remover};
use super::rows::{Rows, StoredRow, key_of};
use super::shape::{Shape, Shapes};
use super::text_rule::TextRule;
use super::written::Written;

/// What to do to the tables, and the clashes that keep it from being done. Foreign keys are to
/// be checked at the commit: rows are written before those they point at.
pub(crate) struct Plan<'s> {
    pub(crate) items: Items<'s>,
    pub(crate) clashes: Vec<Clash>,
}

impl<'s> Plan<'s> {
    pub(crate) async fn apply(
        self,
        connection: &mut SqliteConnection,
        shapes: &'s Shapes,
        pointers: &'s [Pointer],
        rules: &[TextRule],
    ) -> Result<Vec<Written>> {
        let leaving = self.leaving();
        let mut written = Remover::new(shapes, pointers, &self.items)
            .remove(connection, leaving)
            .await?;

        let mut changes = Vec::new();
        let mut arriving = Vec::new();
        for item in self.items {
            if item.is_left {
                continue;
            }
            match item.want {
                Want::Create(row) => arriving.push((item.shape, None, row)),
                Want::Change(set) => changes.push((item.shape, item.key, set)),
                Want::Remove => {
                    if Rows(connection).delete(item.shape, &item.key).await? {
                        written.push(Written::new(item.shape, Kind::Deleted, &item.key)?);
                    }
                }
            }
        }

        // Rows that trade unique values cannot be updated one by one: they are taken out first.
        for (shape, key, set) in changes {
            if takes_unique(shape, &set) || rules.iter().any(|rule| rule.is_met_by(shape, &set)) {
                // Gone when what it pointed at let go of it.
                let Some(mut row) = Rows(connection).at(shape, &key).await? else {
                    continue;
                };
                Rows(connection).delete(shape, &key).await?;
                let columns: Vec<String> = set.keys().cloned().collect();
                row.extend(set);
                arriving.push((shape, Some((key, columns)), row));
            } else if Rows(connection).update(shape, &key, &set).await? {
                written.push(Written::updated(shape, &key, set.keys())?);
            }
        }
        for (shape, before, row) in arriving {
            Rows(connection).insert(shape, &row).await?;
            written.extend(arrived(shape, before, &key_of(shape, &row))?);
        }
        Ok(Written::ordered(written))
    }

    /// The rows whose going, or change of key, is to reach those that point at them.
    fn leaving(&self) -> Vec<Leaving<'s>> {
        let yielding = self.items.yielding.iter().map(|(shape, row)| Leaving {
            shape,
            row: row.clone(),
            after: None,
        });
        let letting_go = self
            .items
            .iter()
            .filter(|item| item.lets_go && !item.is_left)
            .filter_map(|item| {
                Some(Leaving {
                    shape: item.shape,
                    row: item.now.clone()?,
                    after: item.result(),
                })
            });
        yielding.chain(letting_go).collect()
    }
}

fn takes_unique(shape: &Shape, set: &StoredRow) -> bool {
    shape.unique.iter().any(|columns| {
        shape.computes(columns) || columns.iter().any(|column| set.contains_key(column))
    })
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
