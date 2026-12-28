use std::collections::{BTreeSet, HashMap};

use sqlx::sqlite::SqliteConnection;

use crate::error::{Error, Result};
use crate::model::SqlValue;

use super::clash::{Choices, Clash, Keep, Reason};
use super::item::{Item, Want};
use super::items::Items;
use super::kind::Kind;
use super::plan::Plan;
use super::pointer::{OnDelete, Pointer};
use super::row_change::RowChange;
use super::rows::{Rows, StoredRow, key_of, values_in};
use super::shape::{Shape, Shapes};
use super::since::Since;
use super::text_rule::TextRule;

/// Works out what changes of a step can be made to the tables as they are now, and what stands
/// against the rest. It leaves nothing written.
pub(crate) struct Planner<'s> {
    shapes: &'s Shapes,
    pointers: &'s [Pointer],
    rules: &'s [TextRule],
    /// By table, the columns the app stamps on every write, which are no change of anyone's.
    stamps: &'s HashMap<String, Vec<String>>,
    choices: &'s Choices,
    /// Where the rows are that may have been changed since the step; none when they are as it
    /// left them.
    since: Option<Since>,
    items: Items<'s>,
    clashes: Vec<Clash>,
}

impl<'s> Planner<'s> {
    pub(crate) fn new(
        shapes: &'s Shapes,
        pointers: &'s [Pointer],
        rules: &'s [TextRule],
        stamps: &'s HashMap<String, Vec<String>>,
        choices: &'s Choices,
        since: Option<Since>,
    ) -> Self {
        Self {
            shapes,
            pointers,
            rules,
            stamps,
            choices,
            since,
            items: Items::default(),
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
        while self.settle(connection).await? || self.settle_arrivals(connection).await? {}
        Ok(Plan {
            items: self.items,
            clashes: self.clashes,
        })
    }

    /// Weighs one change against the row as it is now. Whether a row to create finds its key
    /// free is known once every change is met.
    async fn meet(&mut self, connection: &mut SqliteConnection, change: RowChange) -> Result<()> {
        let Some(shape) = self.shapes.get(&change.table) else {
            return Ok(());
        };
        let key = change.key(&shape.primary);
        if change.kind == Kind::Created {
            let row = change.row_after();
            self.items
                .push(Item::new(shape, key, None, Want::Create(row)));
            return Ok(());
        }

        let key = match &self.since {
            Some(since) => since.key(shape, key),
            None => Some(key),
        };
        let Some(key) = key else {
            return Ok(());
        };
        let Some(now) = Rows(connection).at(shape, &key).await? else {
            return Ok(());
        };
        if change.kind == Kind::Updated {
            let set = self.wanted(shape, &key, &now, &change)?;
            if !set.is_empty() {
                self.items
                    .push(Item::new(shape, key, Some(now), Want::Change(set)));
            }
            return Ok(());
        }

        let left = change.reversed().row_after();
        let is_changed = self.since.is_some() && !self.differing(shape, &now, &left).is_empty();
        let is_left = is_changed && {
            let clash = Clash::of_row(Reason::Changed, shape, &key, Some(&now), None)?;
            self.decide(clash) != Some(Keep::Step)
        };
        let mut item = Item::new(shape, key, Some(now), Want::Remove);
        item.is_left = is_left;
        self.items.push(item);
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
            if self.since.is_some() && *held != change.before {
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
            has_changed |= self.check_pointing(connection, at).await?
                || self.check_key(connection, at).await?
                || self.check_targets(connection, at).await?
                || self.check_unique(connection, at).await?
                || self.check_rules(connection, at).await?;
        }
        Ok(has_changed)
    }

    /// Rows that point at one the plan removes, or at a key it gives up, and that the plan does
    /// not remove or point elsewhere.
    async fn check_pointing(
        &mut self,
        connection: &mut SqliteConnection,
        at: usize,
    ) -> Result<bool> {
        let item = &self.items[at];
        let shape = item.shape;
        let Some(now) = item.now.clone() else {
            return Ok(false);
        };
        // Chosen, where there was a choice.
        let lets_go = item.lets_go;
        if lets_go && self.since.is_some() {
            return Ok(false);
        }
        let after = item.result();

        let mut others = Vec::new();
        let mut given_up = BTreeSet::new();
        let mut is_kept = false;
        let mut are_optional = true;
        for pointer in self.pointers {
            if !pointer.ends_at(shape)
                || shape.agree(&pointer.parent_columns, Some(&now), after.as_ref())
            {
                continue;
            }
            let Some(child) = self.shapes.get(&pointer.child) else {
                continue;
            };
            for row in pointer.pointing(connection, child, shape, &now).await? {
                let key = key_of(child, &row);
                if let Some(item) = self.items.holding(child, &key) {
                    let points_here = item
                        .result()
                        .is_some_and(|result| pointer.joins(child, &result, shape, &now));
                    if !points_here {
                        continue;
                    }
                    is_kept |= item.is_left && item.removes();
                }
                if !self.items.yields(child, &key) {
                    // One recorded only later has nothing that would bring its pointer back.
                    are_optional &= pointer.on_delete == OnDelete::Nullify && !child.is_recorded;
                    given_up.extend(pointer.parent_columns.iter().cloned());
                    others.push((child, key));
                }
            }
        }
        if others.is_empty() {
            return Ok(false);
        }

        // Of tables without a history, whose pointers are emptied as any delete would.
        if self.since.is_none() && are_optional && !is_kept {
            self.items[at].lets_go = true;
            return Ok(!lets_go);
        }

        let key = self.items[at].key.clone();
        let wins = !is_kept && {
            let clash = Clash::of_row(Reason::Used, shape, &key, Some(&now), after.as_ref())?
                .with(&others)?;
            self.decide(clash) == Some(Keep::Step)
        };
        if wins {
            self.items[at].lets_go = true;
        } else {
            let given_up: Vec<String> = given_up.into_iter().collect();
            self.items[at].leave(&given_up);
        }
        Ok(true)
    }

    /// A row that has the key of one to create, and keeps it.
    async fn check_key(&mut self, connection: &mut SqliteConnection, at: usize) -> Result<bool> {
        let shape = self.items[at].shape;
        let Want::Create(row) = self.items[at].want.clone() else {
            return Ok(false);
        };
        let key = self.items[at].key.clone();
        let Some(held) = Rows(connection).at(shape, &key).await? else {
            return Ok(false);
        };
        if self
            .items
            .gives_way(connection, shape, &held, &shape.primary)
            .await?
        {
            return Ok(false);
        }

        let set = self.differing(shape, &held, &row);
        if set.is_empty() {
            self.items[at].is_left = true;
            return Ok(true);
        }
        let clash = Clash::of_row(Reason::Taken, shape, &key, Some(&held), Some(&row))?;
        if self.decide(clash) == Some(Keep::Step) {
            self.items.overwrite(at, held, set);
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
        for pointer in self.pointers {
            let columns = pointer.own_columns();
            if !pointer.starts_at(shape) || !self.items[at].sets_any(&columns) {
                continue;
            }
            let Some(parent) = self.shapes.get(&pointer.parent) else {
                continue;
            };
            let Some(aim) = pointer.target(&row) else {
                continue;
            };
            if self
                .items
                .will_be_there(connection, pointer, shape, &row, parent, &aim)
                .await?
            {
                continue;
            }

            // The row the step would have there, which was decided against.
            let left = self.items.iter().find(|item| {
                std::ptr::eq(item.shape, parent)
                    && item
                        .step
                        .as_ref()
                        .is_some_and(|step| pointer.joins(shape, &row, parent, step))
            });
            let keeps_its_key = left.is_some_and(|item| item.now.is_some());
            if pointer.on_delete == OnDelete::Nullify && !keeps_its_key {
                self.items[at].empty(&pointer.emptied);
                return Ok(true);
            }
            if left.is_none() {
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

    /// Another row that holds a unique value an item would take, and keeps it.
    async fn check_unique(&mut self, connection: &mut SqliteConnection, at: usize) -> Result<bool> {
        let shape = self.items[at].shape;
        let Some(row) = self.items.whole(connection, &self.items[at]).await? else {
            return Ok(false);
        };
        for columns in &shape.unique {
            let now = self.items[at].now.as_ref();
            let Some(values) = values_in(&row, columns) else {
                continue;
            };
            if shape.agree(columns, now, Some(&row)) {
                continue;
            }
            for held in Rows(connection).matching(shape, columns, &values).await? {
                let is_itself =
                    now.is_some_and(|now| shape.agree(&shape.primary, Some(now), Some(&held)));
                if is_itself
                    || self
                        .items
                        .gives_way(connection, shape, &held, columns)
                        .await?
                {
                    continue;
                }

                let key = key_of(shape, &held);
                let own = self.items[at].key.clone();
                let step = self.items[at].result();
                let clash = Clash::of_row(Reason::Taken, shape, &own, Some(&held), step.as_ref())?
                    .with(&[(shape, key.clone())])?;
                if self.decide(clash) == Some(Keep::Step) {
                    if let Some(other) = self.items.holding_mut(shape, &key) {
                        other.is_left = true;
                    }
                    self.items.yielding.push((shape, held));
                } else {
                    self.items[at].leave(columns);
                }
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Another row that has what an item would take of a rule its table does not hold.
    async fn check_rules(&mut self, connection: &mut SqliteConnection, at: usize) -> Result<bool> {
        for rule in self.rules {
            let item = &self.items[at];
            let Some(rival) = rule
                .rival(connection, self.shapes, &self.items, item)
                .await?
            else {
                continue;
            };
            let step = item.result();
            let (held, step) = (rival.held.as_ref(), step.as_ref());
            let clash = Clash::of_row(Reason::Taken, item.shape, &item.key, held, step)?
                .with(&[(rival.texts, rival.key.clone())])?;
            if self.decide(clash) == Some(Keep::Step) {
                self.items
                    .give_way(connection, rival.texts, &rival.key)
                    .await?;
            } else if rule.is_of(self.items[at].shape) {
                self.items[at].leave(&rule.own);
            } else {
                // A text goes with what it was made from.
                self.items[at].is_left = true;
            }
            return Ok(true);
        }
        Ok(false)
    }

    /// Two rows the plan gives one unique value, as when the first was left out on the way here
    /// and the other made in its absence. The later is what the file held.
    async fn settle_arrivals(&mut self, connection: &mut SqliteConnection) -> Result<bool> {
        let mut has_changed = false;
        let mut taken: HashMap<String, usize> = HashMap::new();
        for at in 0..self.items.len() {
            if self.items[at].is_left {
                continue;
            }
            let shape = self.items[at].shape;
            let Some(row) = self.items.whole(connection, &self.items[at]).await? else {
                continue;
            };
            for columns in &shape.unique {
                let Some(values) = shape.folded_in(&row, columns) else {
                    continue;
                };
                let value = format!("{}/{columns:?}/{values:?}", shape.name);
                let Some(earlier) = taken.insert(value, at) else {
                    continue;
                };
                if !self.items[earlier].is_left {
                    self.share(earlier, at, columns)?;
                    has_changed = true;
                    break;
                }
            }
        }
        Ok(has_changed)
    }

    /// Settles which of two rows of the plan has the value both would take in `columns`.
    fn share(&mut self, earlier: usize, later: usize, columns: &[String]) -> Result<()> {
        let (one, other) = (&self.items[earlier], &self.items[later]);
        let (row, held) = (one.result(), other.result());
        let clash = Clash::of_row(
            Reason::Taken,
            one.shape,
            &one.key,
            held.as_ref(),
            row.as_ref(),
        )?
        .with(&[(other.shape, other.key.clone())])?;
        let gives_way = if self.decide(clash) == Some(Keep::Step) {
            later
        } else {
            earlier
        };
        self.items[gives_way].leave(columns);
        Ok(())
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
}
