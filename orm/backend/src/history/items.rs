use std::collections::HashMap;
use std::ops::{Index, IndexMut};

use sqlx::sqlite::SqliteConnection;

use crate::error::Result;
use crate::model::SqlValue;

use super::item::{Item, Want};
use super::net::place;
use super::pointer::Pointer;
use super::rows::{Rows, StoredRow, key_of};
use super::shape::Shape;

/// The rows of a plan. A key one of them gives up may be another's afterwards, so a row is found
/// by the key it has now or by the one the step gives it.
#[derive(Debug, Default)]
pub(crate) struct Items<'s> {
    all: Vec<Item<'s>>,
    held: HashMap<String, usize>,
    arriving: HashMap<String, usize>,
    /// Rows the step wins over: they go, so its own fit.
    pub(crate) yielding: Vec<(&'s Shape, StoredRow)>,
}

impl<'s> Items<'s> {
    pub(crate) fn push(&mut self, item: Item<'s>) {
        let at = self.all.len();
        if item.now.is_some() {
            self.held.insert(place(item.shape, &item.key), at);
        }
        if let Some(row) = &item.step {
            let key = key_of(item.shape, row);
            self.arriving.insert(place(item.shape, &key), at);
        }
        self.all.push(item);
    }

    pub(crate) fn len(&self) -> usize {
        self.all.len()
    }

    pub(crate) fn iter(&self) -> impl Iterator<Item = &Item<'s>> {
        self.all.iter()
    }

    /// The row that has `key` now.
    pub(crate) fn holding(&self, shape: &Shape, key: &[SqlValue]) -> Option<&Item<'s>> {
        let at = self.held.get(&place(shape, key))?;
        Some(&self.all[*at])
    }

    pub(crate) fn holding_mut(&mut self, shape: &Shape, key: &[SqlValue]) -> Option<&mut Item<'s>> {
        let at = self.held.get(&place(shape, key))?;
        Some(&mut self.all[*at])
    }

    /// The row the step gives `key`.
    pub(crate) fn arriving(&self, shape: &Shape, key: &[SqlValue]) -> Option<&Item<'s>> {
        let at = self.arriving.get(&place(shape, key))?;
        Some(&self.all[*at])
    }

    /// The row that has `key` once the plan is carried out.
    pub(crate) async fn planned(
        &self,
        connection: &mut SqliteConnection,
        shape: &Shape,
        key: &[SqlValue],
    ) -> Result<Option<StoredRow>> {
        if let Some(item) = self.arriving(shape, key).filter(|item| !item.is_left) {
            return Ok(item.result());
        }
        if self.yields(shape, key) {
            return Ok(None);
        }
        let Some(item) = self.holding(shape, key) else {
            return Rows(connection).at(shape, key).await;
        };
        let stays = |row: &StoredRow| shape.agree(&shape.primary, item.now.as_ref(), Some(row));
        Ok(item.result().filter(stays))
    }

    /// Leaves the row `key` out of the plan, and has it go where it is there now.
    pub(crate) async fn give_way(
        &mut self,
        connection: &mut SqliteConnection,
        shape: &'s Shape,
        key: &[SqlValue],
    ) -> Result<()> {
        let at = self.arriving.get(&place(shape, key));
        if let Some(at) = at.or_else(|| self.held.get(&place(shape, key))) {
            self.all[*at].is_left = true;
        }
        if let Some(held) = Rows(connection).at(shape, key).await? {
            self.yielding.push((shape, held));
        }
        Ok(())
    }

    /// Makes of a row to create the change of `held`, which has its key and stays.
    pub(crate) fn overwrite(&mut self, at: usize, held: StoredRow, set: StoredRow) {
        let shape = self.all[at].shape;
        let key = key_of(shape, &held);
        if let Some(other) = self.holding_mut(shape, &key) {
            other.is_left = true;
        }
        self.held.insert(place(shape, &key), at);
        let item = &mut self.all[at];
        item.key = key;
        item.now = Some(held);
        item.want = Want::Change(set);
    }

    pub(crate) fn yields(&self, shape: &Shape, key: &[SqlValue]) -> bool {
        let key = shape.folded(&shape.primary, key);
        self.yielding.iter().any(|(other, row)| {
            std::ptr::eq(*other, shape)
                && shape.folded_in(row, &shape.primary).as_ref() == Some(&key)
        })
    }

    /// The row as the plan leaves it, with what SQLite computes for a unique index.
    pub(crate) async fn whole(
        &self,
        connection: &mut SqliteConnection,
        item: &Item<'s>,
    ) -> Result<Option<StoredRow>> {
        let Some(mut row) = item.result() else {
            return Ok(None);
        };
        if item.shape.has_computed_unique() {
            let computed = Rows(connection).computed(item.shape, &row).await?;
            row.extend(computed);
        }
        Ok(Some(row))
    }

    /// Whether `held`, which is there now, no longer holds what it does in `columns` once the
    /// plan is carried out.
    pub(crate) async fn gives_way(
        &self,
        connection: &mut SqliteConnection,
        shape: &Shape,
        held: &StoredRow,
        columns: &[String],
    ) -> Result<bool> {
        let key = key_of(shape, held);
        if self.yields(shape, &key) {
            return Ok(true);
        }
        let Some(item) = self.holding(shape, &key) else {
            return Ok(false);
        };
        if item.is_left {
            return Ok(false);
        }
        let after = self.whole(connection, item).await?;
        if !shape.computes(columns) {
            return Ok(!shape.agree(columns, Some(held), after.as_ref()));
        }
        let before = Rows(connection).computed(shape, held).await?;
        Ok(!shape.agree(columns, Some(&before), after.as_ref()))
    }

    /// Whether a row `row`, of `child`, points at with `aim` is there once the plan is carried
    /// out.
    pub(crate) async fn will_be_there(
        &self,
        connection: &mut SqliteConnection,
        pointer: &Pointer,
        child: &Shape,
        row: &StoredRow,
        parent: &Shape,
        aim: &[SqlValue],
    ) -> Result<bool> {
        for held in pointer.targets(connection, child, parent, aim).await? {
            if !self
                .gives_way(connection, parent, &held, &pointer.parent_columns)
                .await?
            {
                return Ok(true);
            }
        }
        let arrives = |item: &Item<'_>| {
            !item.is_left
                && std::ptr::eq(item.shape, parent)
                && item
                    .result()
                    .is_some_and(|result| pointer.joins(child, row, parent, &result))
        };
        // By its key, which most rows are pointed at by, before looking through them all.
        if pointer.parent_columns == parent.primary
            && self.arriving(parent, aim).is_some_and(arrives)
        {
            return Ok(true);
        }
        Ok(self.all.iter().any(arrives))
    }
}

impl<'s> Index<usize> for Items<'s> {
    type Output = Item<'s>;

    fn index(&self, at: usize) -> &Item<'s> {
        &self.all[at]
    }
}

impl IndexMut<usize> for Items<'_> {
    fn index_mut(&mut self, at: usize) -> &mut Self::Output {
        &mut self.all[at]
    }
}

impl<'s> IntoIterator for Items<'s> {
    type Item = Item<'s>;
    type IntoIter = std::vec::IntoIter<Item<'s>>;

    fn into_iter(self) -> Self::IntoIter {
        self.all.into_iter()
    }
}
