use std::collections::HashSet;

use sqlx::sqlite::SqliteConnection;

use crate::error::{Error, Result};
use crate::model::SqlValue;

use super::items::Items;
use super::kind::Kind;
use super::net::place;
use super::pointer::{OnDelete, Pointer};
use super::rows::{Rows, StoredRow, key_of};
use super::shape::{Shape, Shapes};
use super::written::Written;

/// A row that is no longer what others point at.
#[derive(Clone)]
pub(crate) struct Leaving<'s> {
    pub(crate) shape: &'s Shape,
    pub(crate) row: StoredRow,
    /// What it is instead; none when it is deleted.
    pub(crate) after: Option<StoredRow>,
}

/// Deletes rows, and does to those that point at them what their relations say. A row the plan
/// itself points elsewhere or deletes is passed over.
pub(crate) struct Remover<'p, 's> {
    shapes: &'s Shapes,
    pointers: &'s [Pointer],
    items: &'p Items<'s>,
    seen: HashSet<String>,
}

impl<'p, 's> Remover<'p, 's> {
    pub(crate) fn new(shapes: &'s Shapes, pointers: &'s [Pointer], items: &'p Items<'s>) -> Self {
        Self {
            shapes,
            pointers,
            items,
            seen: HashSet::new(),
        }
    }

    pub(crate) async fn remove(
        mut self,
        connection: &mut SqliteConnection,
        rows: Vec<Leaving<'s>>,
    ) -> Result<Vec<Written>> {
        let mut going: Vec<Leaving<'s>> = Vec::new();
        for leaving in rows {
            if leaving.after.is_some() || self.meets(leaving.shape, &leaving.row) {
                going.push(leaving);
            }
        }

        let mut emptied = Vec::new();
        let mut held = Vec::new();
        let mut at = 0;
        while at < going.len() {
            let Leaving { shape, row, after } = going[at].clone();
            at += 1;
            for pointer in self.pointers {
                let Some(child) = self.shapes.get(&pointer.child) else {
                    continue;
                };
                if !pointer.ends_at(shape)
                    || shape.agree(&pointer.parent_columns, Some(&row), after.as_ref())
                {
                    continue;
                }
                for pointing in pointer.pointing(connection, child, shape, &row).await? {
                    if self.points_elsewhere(pointer, child, &pointing, shape, &row) {
                        continue;
                    }
                    match pointer.on_delete {
                        OnDelete::Cascade if self.meets(child, &pointing) => going.push(Leaving {
                            shape: child,
                            row: pointing,
                            after: None,
                        }),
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
        for Leaving { shape, row, after } in going.iter().rev() {
            if after.is_some() {
                continue;
            }
            let key = key_of(shape, row);
            Rows(connection).delete(shape, &key).await?;
            written.push(Written::new(shape, Kind::Deleted, &key)?);
        }
        Ok(written)
    }

    fn points_elsewhere(
        &self,
        pointer: &Pointer,
        child: &Shape,
        pointing: &StoredRow,
        parent: &Shape,
        row: &StoredRow,
    ) -> bool {
        self.items
            .holding(child, &key_of(child, pointing))
            .is_some_and(|item| {
                item.result()
                    .is_none_or(|result| !pointer.joins(child, &result, parent, row))
            })
    }

    /// Whether the row is met for the first time.
    fn meets(&mut self, shape: &Shape, row: &StoredRow) -> bool {
        self.seen.insert(place(shape, &key_of(shape, row)))
    }

    fn goes(&self, shape: &Shape, row: &StoredRow) -> bool {
        self.seen.contains(&place(shape, &key_of(shape, row)))
    }
}
