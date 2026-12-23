use std::collections::HashSet;

use sqlx::sqlite::SqliteConnection;

use crate::error::{Error, Result};
use crate::model::SqlValue;

use super::kind::Kind;
use super::net::place;
use super::pointer::{OnDelete, Pointer};
use super::rows::{Rows, StoredRow, key_of};
use super::shape::{Shape, Shapes};
use super::written::Written;

/// Deletes rows, and does to those that point at them what their relations say.
pub(crate) struct Remover<'s> {
    shapes: &'s Shapes,
    pointers: &'s [Pointer],
    seen: HashSet<String>,
}

impl<'s> Remover<'s> {
    pub(crate) fn new(shapes: &'s Shapes, pointers: &'s [Pointer]) -> Self {
        Self {
            shapes,
            pointers,
            seen: HashSet::new(),
        }
    }

    pub(crate) async fn remove(
        mut self,
        connection: &mut SqliteConnection,
        rows: Vec<(&'s Shape, StoredRow)>,
    ) -> Result<Vec<Written>> {
        let mut going: Vec<(&Shape, StoredRow)> = Vec::new();
        for (shape, row) in rows {
            if self.meets(shape, &row) {
                going.push((shape, row));
            }
        }

        let mut emptied = Vec::new();
        let mut held = Vec::new();
        let mut at = 0;
        while at < going.len() {
            let (shape, row) = going[at].clone();
            at += 1;
            for pointer in self
                .pointers
                .iter()
                .filter(|pointer| pointer.ends_at(shape))
            {
                let Some(child) = self.shapes.get(&pointer.child) else {
                    continue;
                };
                for pointing in pointer.pointing(connection, self.shapes, &row).await? {
                    match pointer.on_delete {
                        OnDelete::Cascade if self.meets(child, &pointing) => {
                            going.push((child, pointing));
                        }
                        OnDelete::Cascade => {}
                        OnDelete::Nullify => emptied.push((child, pointing, &pointer.emptied)),
                        OnDelete::Restrict => held.push((child, pointing, shape)),
                    }
                }
            }
        }

        // Asked once everything that goes is known: a row that goes too holds nothing back.
        if let Some((child, _, parent)) = held.iter().find(|(child, row, _)| !self.goes(child, row))
        {
            return Err(Error::StillPointedAt {
                child: child.name.clone(),
                parent: parent.name.clone(),
            });
        }

        let mut written = Vec::new();
        for (child, row, columns) in emptied {
            if self.goes(child, &row) {
                continue;
            }
            let key = key_of(child, &row);
            let set = columns
                .iter()
                .map(|column| (column.clone(), SqlValue::Null))
                .collect();
            Rows(connection).update(child, &key, &set).await?;
            written.push(Written::updated(child, &key, columns)?);
        }
        for (shape, row) in going.iter().rev() {
            let key = key_of(shape, row);
            Rows(connection).delete(shape, &key).await?;
            written.push(Written::new(shape, Kind::Deleted, &key)?);
        }
        Ok(written)
    }

    /// Whether the row is met for the first time.
    fn meets(&mut self, shape: &Shape, row: &StoredRow) -> bool {
        self.seen.insert(place(&shape.name, &key_of(shape, row)))
    }

    fn goes(&self, shape: &Shape, row: &StoredRow) -> bool {
        self.seen.contains(&place(&shape.name, &key_of(shape, row)))
    }
}
