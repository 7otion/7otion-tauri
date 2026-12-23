use std::collections::HashMap;

use sqlx::sqlite::SqliteConnection;

use crate::error::{Error, Result};
use crate::model::SqlValue;

use super::clash::{Choices, Clash, Keep, Reason};
use super::item::{Item, Want};
use super::kind::Kind;
use super::net::place;
use super::plan::Plan;
use super::pointer::{OnDelete, Pointer, values_in};
use super::row_change::RowChange;
use super::rows::{Rows, StoredRow, key_of};
use super::shape::{Shape, Shapes};

/// Works out what changes of a step can be made to the tables as they are now, and what stands
/// against the rest. It writes nothing.
pub(crate) struct Planner<'s> {
    shapes: &'s Shapes,
    pointers: &'s [Pointer],
    /// By table, the columns the app stamps on every write, which are no change of anyone's.
    stamps: &'s HashMap<String, Vec<String>>,
    choices: &'s Choices,
    /// Whether the rows may have been changed since the step left them.
    is_checked: bool,
    items: Vec<Item<'s>>,
    places: HashMap<String, usize>,
    /// Rows the step wins over: they go, so its own fit.
    yielding: Vec<(&'s Shape, StoredRow)>,
    clashes: Vec<Clash>,
}

impl<'s> Planner<'s> {
    pub(crate) fn new(
        shapes: &'s Shapes,
        pointers: &'s [Pointer],
        stamps: &'s HashMap<String, Vec<String>>,
        choices: &'s Choices,
        is_checked: bool,
    ) -> Self {
        Self {
            shapes,
            pointers,
            stamps,
            choices,
            is_checked,
            items: Vec::new(),
            places: HashMap::new(),
            yielding: Vec::new(),
            clashes: Vec::new(),
        }
    }

    pub(crate) async fn plan(
        mut self,
        connection: &mut SqliteConnection,
        changes: Vec<RowChange>,
    ) -> Result<Plan<'s>> {
        for change in changes {
            self.meet(connection, change).await?;
        }
        while self.settle(connection).await? {}
        Ok(Plan {
            items: self
                .items
                .into_iter()
                .filter(|item| !item.is_left)
                .collect(),
            yielding: self.yielding,
            clashes: self.clashes,
        })
    }

    /// Weighs one change against the row as it is now.
    async fn meet(&mut self, connection: &mut SqliteConnection, change: RowChange) -> Result<()> {
        let Some(shape) = self.shapes.get(&change.table) else {
            return Ok(());
        };
        let key = change.key(&shape.primary);
        let now = Rows(connection).at(shape, &key).await?;
        let (want, is_left) = match (change.kind, &now) {
            (Kind::Created, None) => (Want::Create(change.row_after()), false),
            (Kind::Created, Some(now)) => {
                let row = change.row_after();
                let set = self.differing(shape, now, &row);
                if set.is_empty() {
                    return Ok(());
                }
                let clash = Clash::of_row(Reason::Taken, shape, &key, Some(now), Some(&row))?;
                (Want::Change(set), self.decide(clash) != Some(Keep::Step))
            }
            (_, None) => return Ok(()),
            (Kind::Deleted, Some(now)) => {
                let left = change.clone().reversed().row_after();
                let is_changed = self.is_checked && !self.differing(shape, now, &left).is_empty();
                let is_left = is_changed && {
                    let clash = Clash::of_row(Reason::Changed, shape, &key, Some(now), None)?;
                    self.decide(clash) != Some(Keep::Step)
                };
                (Want::Remove, is_left)
            }
            (Kind::Updated, Some(now)) => {
                let set = self.wanted(shape, &key, now, &change)?;
                if set.is_empty() {
                    return Ok(());
                }
                (Want::Change(set), false)
            }
        };
        self.places
            .insert(place(&shape.name, &key), self.items.len());
        self.items.push(Item {
            shape,
            key,
            now,
            want,
            is_left,
        });
        Ok(())
    }

    /// The columns of an update to set: those that do not hold the value already, and that
    /// nobody changed since or the step wins.
    fn wanted(
        &mut self,
        shape: &Shape,
        key: &[SqlValue],
        now: &StoredRow,
        change: &RowChange,
    ) -> Result<StoredRow> {
        let mut set = StoredRow::new();
        for (column, change) in change.changed() {
            let Some(held) = now.get(column) else {
                continue;
            };
            if *held == change.after {
                continue;
            }
            if self.is_checked && *held != change.before {
                if self.is_stamp(shape, column) {
                    continue;
                }
                let clash =
                    Clash::of_column(Reason::Changed, shape, key, column, held, &change.after)?;
                if self.decide(clash) != Some(Keep::Step) {
                    continue;
                }
            }
            set.insert(column.clone(), change.after.clone());
        }
        Ok(set)
    }

    /// One pass over the plan. What is decided of one row may decide another, so it is made again
    /// until nothing changes.
    async fn settle(&mut self, connection: &mut SqliteConnection) -> Result<bool> {
        let mut has_changed = false;
        for at in 0..self.items.len() {
            if self.items[at].is_left {
                continue;
            }
            has_changed |= if self.items[at].want.removes() {
                self.check_pointing(connection, at).await?
            } else {
                self.check_targets(connection, at).await?
                    || self.check_unique(connection, at).await?
            };
        }
        Ok(has_changed)
    }

    /// Rows that point at one the plan removes, and that it does not remove or point elsewhere.
    async fn check_pointing(
        &mut self,
        connection: &mut SqliteConnection,
        at: usize,
    ) -> Result<bool> {
        let shape = self.items[at].shape;
        let (Want::Remove, Some(now)) = (&self.items[at].want, self.items[at].now.clone()) else {
            return Ok(false);
        };

        let mut others = Vec::new();
        let mut is_kept = false;
        let mut are_optional = true;
        for pointer in self
            .pointers
            .iter()
            .filter(|pointer| pointer.ends_at(shape))
        {
            let Some(child) = self.shapes.get(&pointer.child) else {
                continue;
            };
            let aim = values_in(&now, &pointer.parent_columns);
            for row in pointer.pointing(connection, self.shapes, &now).await? {
                let key = key_of(child, &row);
                if let Some(item) = self.item_at(child, &key) {
                    let points_here = item
                        .result()
                        .is_some_and(|result| pointer.target(&result) == aim);
                    if !points_here {
                        continue;
                    }
                    is_kept |= item.is_left && item.want.removes();
                }
                if !self.yields(child, &key) {
                    are_optional &= pointer.on_delete == OnDelete::Nullify;
                    others.push((child, key));
                }
            }
        }
        if others.is_empty() {
            return Ok(false);
        }

        // Every recorded row is as the step met it, so these are of tables without a history,
        // whose pointers are emptied as any delete would.
        if !self.is_checked && are_optional && !is_kept {
            self.items[at].want = Want::RemoveWithPointing;
            return Ok(true);
        }

        let key = self.items[at].key.clone();
        let wins = !is_kept && {
            let clash =
                Clash::of_row(Reason::Used, shape, &key, Some(&now), None)?.with(&others)?;
            self.decide(clash) == Some(Keep::Step)
        };
        if wins {
            self.items[at].want = Want::RemoveWithPointing;
        } else {
            self.items[at].is_left = true;
        }
        Ok(true)
    }

    /// The rows an item would point at, which must be there once the plan is carried out.
    async fn check_targets(
        &mut self,
        connection: &mut SqliteConnection,
        at: usize,
    ) -> Result<bool> {
        let shape = self.items[at].shape;
        let Some(row) = self.items[at].result() else {
            return Ok(false);
        };
        for pointer in self
            .pointers
            .iter()
            .filter(|pointer| pointer.starts_at(shape))
        {
            let columns = pointer.own_columns();
            let Some(parent) = self.shapes.get(&pointer.parent) else {
                continue;
            };
            let Some(aim) = pointer.target(&row) else {
                continue;
            };
            if !self.items[at].sets_any(&columns)
                || self
                    .will_be_there(connection, parent, &pointer.parent_columns, &aim)
                    .await?
            {
                continue;
            }

            if pointer.on_delete == OnDelete::Nullify {
                self.items[at].empty(&pointer.emptied);
                return Ok(true);
            }
            let is_left_too = self.items.iter().any(|item| {
                item.is_left
                    && std::ptr::eq(item.shape, parent)
                    && matches!(&item.want, Want::Create(row)
                        if values_in(row, &pointer.parent_columns).as_ref() == Some(&aim))
            });
            if !is_left_too {
                let key = self.items[at].key.clone();
                let column = &pointer.columns[0];
                let clash = match &self.items[at].now {
                    None => Clash::of_row(Reason::Missing, shape, &key, None, Some(&row))?,
                    Some(now) => {
                        let held = now.get(column).unwrap_or(&SqlValue::Null);
                        Clash::of_column(Reason::Missing, shape, &key, column, held, &aim[0])?
                    }
                };
                if self.decide(clash.with(&[(parent, aim)])?) == Some(Keep::Step) {
                    return Err(Error::PointsNowhere {
                        child: shape.name.clone(),
                        parent: parent.name.clone(),
                    });
                }
            }
            self.items[at].leave(&columns);
            return Ok(true);
        }
        Ok(false)
    }

    /// Another row that holds a unique value an item would take.
    async fn check_unique(&mut self, connection: &mut SqliteConnection, at: usize) -> Result<bool> {
        let shape = self.items[at].shape;
        let Some(row) = self.items[at].result() else {
            return Ok(false);
        };
        for columns in &shape.unique {
            let Some(values) = values_in(&row, columns) else {
                continue;
            };
            if !self.items[at].sets_any(columns) {
                continue;
            }
            for held in Rows(connection).matching(shape, columns, &values).await? {
                let key = key_of(shape, &held);
                let is_itself = self.items[at].now.is_some() && key == self.items[at].key;
                let gives_way = self.item_at(shape, &key).is_some_and(|item| {
                    item.result()
                        .is_none_or(|result| values_in(&result, columns).as_ref() != Some(&values))
                });
                if is_itself || gives_way || self.yields(shape, &key) {
                    continue;
                }

                let own = self.items[at].key.clone();
                let clash = Clash::of_row(Reason::Taken, shape, &own, Some(&held), Some(&row))?
                    .with(&[(shape, key.clone())])?;
                if self.decide(clash) == Some(Keep::Step) {
                    if let Some(other) = self.places.get(&place(&shape.name, &key)) {
                        self.items[*other].is_left = true;
                    }
                    self.yielding.push((shape, held));
                } else {
                    self.items[at].leave(columns);
                }
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Whether a row of `shape` holds `values` in `columns` once the plan is carried out.
    async fn will_be_there(
        &self,
        connection: &mut SqliteConnection,
        shape: &'s Shape,
        columns: &[String],
        values: &[SqlValue],
    ) -> Result<bool> {
        for row in Rows(connection).matching(shape, columns, values).await? {
            let key = key_of(shape, &row);
            let stays = self.item_at(shape, &key).is_none_or(|item| {
                item.result()
                    .is_some_and(|result| values_in(&result, columns) == values_in(&row, columns))
            });
            if stays && !self.yields(shape, &key) {
                return Ok(true);
            }
        }
        let arrives = |item: &Item<'_>| {
            !item.is_left
                && std::ptr::eq(item.shape, shape)
                && item
                    .result()
                    .and_then(|result| values_in(&result, columns))
                    .is_some_and(|held| held == values)
        };
        // By its key, which most rows are pointed at by, before looking through them all.
        if columns == shape.primary && self.item_at(shape, values).is_some_and(arrives) {
            return Ok(true);
        }
        Ok(self.items.iter().any(arrives))
    }

    /// None when it is still to be asked; the plan goes on as if the row now there stayed.
    fn decide(&mut self, clash: Clash) -> Option<Keep> {
        match self.choices {
            Choices::LeaveOut => Some(Keep::Now),
            Choices::Given(choices) => {
                let choice = choices.get(&clash.id).copied();
                if choice.is_none() {
                    self.clashes.push(clash);
                }
                choice
            }
        }
    }

    /// The columns of `wanted` that `now` holds another value in.
    fn differing(&self, shape: &Shape, now: &StoredRow, wanted: &StoredRow) -> StoredRow {
        wanted
            .iter()
            .filter(|(column, value)| {
                now.get(*column).is_some_and(|held| held != *value) && !self.is_stamp(shape, column)
            })
            .map(|(column, value)| (column.clone(), value.clone()))
            .collect()
    }

    fn is_stamp(&self, shape: &Shape, column: &String) -> bool {
        self.stamps
            .get(&shape.name)
            .is_some_and(|stamps| stamps.contains(column))
    }

    fn item_at(&self, shape: &Shape, key: &[SqlValue]) -> Option<&Item<'s>> {
        let at = self.places.get(&place(&shape.name, key))?;
        Some(&self.items[*at])
    }

    fn yields(&self, shape: &Shape, key: &[SqlValue]) -> bool {
        self.yielding
            .iter()
            .any(|(other, row)| std::ptr::eq(*other, shape) && key_of(shape, row) == key)
    }
}
