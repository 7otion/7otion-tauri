use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use serde_json::Value as JsonValue;
use sqlx::sqlite::SqliteConnection;

use crate::database::{Database, TxId};
use crate::databases::HandleId;
use crate::error::{Code, Error, Result};
use crate::translate;

use super::clash::{Choices, Clash, Keep, object};
use super::kind::Kind;
use super::log::HISTORY;
use super::net::Net;
use super::outside::Outside;
use super::plan::Plan;
use super::planner::Planner;
use super::pointer::Pointer;
use super::position::Position;
use super::row_change::RowChange;
use super::rows::{Rows, begin};
use super::since::Since;
use super::steps::{Route, Steps};
use super::teller::Teller;
use super::written::{Written, key_object};

/// Where to go in the history.
#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Destination {
    Undo,
    Redo,
    Step(i64),
}

/// Which way one step is made again, whatever came after it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Direction {
    TakeBack,
    BringBack,
}

/// What the app's models know of the tables and the file does not say.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Relations {
    pub(crate) pointers: Vec<Pointer>,
    /// By table, the columns stamped on every write.
    pub(crate) stamps: HashMap<String, Vec<String>>,
}

impl Relations {
    /// With the pointers no model of the app's knows.
    fn joined(mut self, own: &[Pointer]) -> Self {
        self.pointers.extend_from_slice(own);
        self
    }
}

/// What a move did, or the clashes for which it did nothing.
#[derive(Debug, Serialize)]
pub(crate) struct Moved {
    rows: Vec<Written>,
    clashes: Vec<Clash>,
    position: Option<Position>,
}

/// A row two steps differ in, with the columns they differ in, or every one where it is only
/// in one of them.
#[derive(Debug, Serialize)]
pub(crate) struct Difference {
    table: String,
    kind: Kind,
    key: JsonValue,
    before: JsonValue,
    after: JsonValue,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Listed {
    id: i64,
    state: String,
    is_closed: bool,
}

impl Database {
    /// Goes to a step by the changes between here and there, exactly as they were made. Where the
    /// tables no longer take one, as a row outside the history that is gone, it is a clash;
    /// `leaves_out` goes on without it.
    pub(crate) async fn travel(
        &self,
        by: HandleId,
        to: Destination,
        relations: Relations,
        leaves_out: bool,
    ) -> Result<Moved> {
        let teller = self.recording()?;
        let relations = &relations.joined(&teller.pointers);
        let mut writer = self.acquire_writer().await?;
        let connection = writer.open(self.id())?;

        let Some(step) = target(connection, to).await? else {
            return Ok(moved(teller, connection, by, Vec::new()).await);
        };
        let here = Steps(connection).standing().await?.current;
        let route = Steps(connection).route(here, step).await?;
        let changes = Steps(connection).changes(&route).await?;

        begin(connection).await?;
        let replayed = replay(connection, teller, relations, &changes, step, &route).await;
        let refused = match end(connection, replayed).await {
            Ok(rows) => return Ok(moved(teller, connection, by, rows).await),
            Err(error) if is_misfit(&error) => error,
            Err(error) => return Err(error),
        };
        tracing::debug!(database = %self.id(), step, %refused, "a step does not fit as it was made");

        let choices = if leaves_out {
            Choices::LeaveOut
        } else {
            Choices::Given(HashMap::new())
        };
        let changes = Net::of(&teller.shapes, changes);
        let plan = Planner::new(
            &teller.shapes,
            &relations.pointers,
            &teller.text_rules,
            &relations.stamps,
            &choices,
            None,
        )
        .plan(connection, changes)
        .await?;
        if !plan.clashes.is_empty() {
            return Ok(clashing(plan.clashes));
        }

        begin(connection).await?;
        let applied = async {
            Steps(connection).pause(true).await?;
            let rows = carry_out(connection, teller, relations, plan).await?;
            Steps(connection).pause(false).await?;
            Steps(connection).stand_at(step, &route).await?;
            Ok(rows)
        }
        .await;
        let rows = end(connection, applied).await?;
        Ok(moved(teller, connection, by, rows).await)
    }

    /// Makes the changes of one step, or their reverse, as a step of its own. What was changed
    /// since, or is no longer as the step needs it, is a clash until `choices` decides it.
    pub(crate) async fn repeat(
        &self,
        by: HandleId,
        step: i64,
        direction: Direction,
        relations: Relations,
        choices: HashMap<String, Keep>,
    ) -> Result<Moved> {
        let teller = self.recording()?;
        let relations = &relations.joined(&teller.pointers);
        let mut writer = self.acquire_writer().await?;
        let connection = writer.open(self.id())?;

        Steps(connection).assert_open(step).await?;
        let made = Net::of(&teller.shapes, HISTORY.read(connection, Some(step)).await?);
        let (changes, met_at) = match direction {
            Direction::TakeBack => (
                made.into_iter().rev().map(RowChange::reversed).collect(),
                step,
            ),
            Direction::BringBack => (made, Steps(connection).before(step).await?),
        };
        let since = Since::read(connection, &teller.shapes, &changes, met_at).await?;
        let choices = Choices::Given(choices);
        let plan = Planner::new(
            &teller.shapes,
            &relations.pointers,
            &teller.text_rules,
            &relations.stamps,
            &choices,
            Some(since),
        )
        .plan(connection, changes)
        .await?;
        if !plan.clashes.is_empty() {
            return Ok(clashing(plan.clashes));
        }

        begin(connection).await?;
        let applied = carry_out(connection, teller, relations, plan).await;
        let rows = end(connection, applied).await?;
        Ok(moved(teller, connection, by, rows).await)
    }

    /// What going from one step to another changes.
    pub(crate) async fn compare(&self, from: i64, to: i64) -> Result<Vec<Difference>> {
        let teller = self.recording()?;
        let mut reader = self.reader().await?;
        let mut steps = Steps(&mut reader);
        steps.assert_open(from).await?;
        steps.assert_open(to).await?;
        let route = steps.route(from, to).await?;
        let changes = steps.changes(&route).await?;
        differences(teller, changes)
    }

    /// What one step changed.
    pub(crate) async fn changes(&self, step: i64) -> Result<Vec<Difference>> {
        let teller = self.recording()?;
        let mut reader = self.reader().await?;
        Steps(&mut reader).assert_known(step).await?;
        differences(teller, HISTORY.read(&mut reader, Some(step)).await?)
    }

    /// Forgets every step, within `tx` where one is given. Where the history stands after it;
    /// none while the transaction is open, whose commit tells.
    pub(crate) async fn clear(&self, by: HandleId, tx: Option<TxId>) -> Result<Option<Position>> {
        let teller = self.recording()?;
        if let Some(tx) = tx {
            let pinned = self.pinned(by, tx).await?;
            let mut writer = pinned.writer.lock().await;
            let connection = writer.open(self.id())?;
            if Self::ended(connection).await == Some(true) {
                return Err(Error::UnknownTransaction(tx));
            }
            Steps(connection).clear().await?;
            return Ok(None);
        }

        let mut writer = self.acquire_writer().await?;
        let connection = writer.open(self.id())?;
        begin(connection).await?;
        let cleared = Steps(connection).clear().await;
        end(connection, cleared).await?;
        let position = teller.position(connection).await;
        teller.send(Some(by), Vec::new(), position);
        Ok(position)
    }

    /// The app's tables the file keeps the changes of.
    pub(crate) fn recorded(&self) -> Vec<String> {
        self.teller()
            .shapes
            .all()
            .filter(|shape| shape.is_recorded && !translate::is_own(&shape.name))
            .map(|shape| shape.name.clone())
            .collect()
    }

    /// Where the history stands.
    pub(crate) async fn position(&self) -> Result<Option<Position>> {
        if !self.teller().keeps_history {
            return Ok(None);
        }
        let mut reader = self.reader().await?;
        Ok(self.teller().position(&mut reader).await)
    }

    /// Every step that changed rows, the last first.
    pub(crate) async fn steps(&self) -> Result<Vec<Listed>> {
        self.recording()?;
        let mut reader = self.reader().await?;
        let listed = Steps(&mut reader).all().await?;
        Ok(listed
            .into_iter()
            .map(|(id, state, is_closed)| Listed {
                id,
                state,
                is_closed,
            })
            .collect())
    }

    pub(crate) fn recording(&self) -> Result<&Teller> {
        let teller = self.teller();
        if teller.keeps_history {
            Ok(teller)
        } else {
            Err(Error::NoHistory(self.id().to_owned()))
        }
    }
}

/// None when there is nothing to undo or redo.
async fn target(connection: &mut SqliteConnection, to: Destination) -> Result<Option<i64>> {
    let mut steps = Steps(connection);
    match to {
        Destination::Undo => steps.behind().await,
        Destination::Redo => steps.ahead().await,
        Destination::Step(step) => {
            steps.assert_open(step).await?;
            Ok(Some(step))
        }
    }
}

async fn replay(
    connection: &mut SqliteConnection,
    teller: &Teller,
    relations: &Relations,
    changes: &[RowChange],
    step: i64,
    route: &Route,
) -> Result<Vec<Written>> {
    Steps(connection).pause(true).await?;
    Steps(connection).move_rows(true).await?;
    for change in changes {
        Rows(connection).replay(&teller.shapes, change).await?;
    }
    Steps(connection).move_rows(false).await?;
    Steps(connection).pause(false).await?;
    Steps(connection).stand_at(step, route).await?;

    let mut net = Net::of(&teller.shapes, changes.iter().cloned());
    net.retain(|change| !change.is_idle());
    Outside::of(&teller.shapes, &relations.pointers)
        .check(connection, &net)
        .await?;
    Written::all(&teller.shapes, &net)
}

async fn carry_out<'s>(
    connection: &mut SqliteConnection,
    teller: &'s Teller,
    relations: &'s Relations,
    plan: Plan<'s>,
) -> Result<Vec<Written>> {
    Steps(connection).move_rows(true).await?;
    let written = plan
        .apply(
            connection,
            &teller.shapes,
            &relations.pointers,
            &teller.text_rules,
        )
        .await?;
    Steps(connection).move_rows(false).await?;
    Ok(written)
}

/// Commits what worked, and rolls back what did not or could not be committed.
pub(crate) async fn end<T>(connection: &mut SqliteConnection, result: Result<T>) -> Result<T> {
    let committed = match result {
        Ok(value) => sqlx::query("COMMIT")
            .execute(&mut *connection)
            .await
            .map(|_| value)
            .map_err(Error::from),
        Err(error) => Err(error),
    };
    if committed.is_err() {
        // After an error that ended the transaction there is nothing to roll back.
        let _ = sqlx::query("ROLLBACK").execute(&mut *connection).await;
    }
    committed
}

/// Tells the other pages of `rows`, which the page `by` is answered.
pub(crate) async fn moved(
    teller: &Teller,
    connection: &mut SqliteConnection,
    by: HandleId,
    rows: Vec<Written>,
) -> Moved {
    let position = teller.position(connection).await;
    if !rows.is_empty() {
        teller.send(Some(by), rows.clone(), position);
    }
    Moved {
        rows,
        clashes: Vec::new(),
        position,
    }
}

fn clashing(clashes: Vec<Clash>) -> Moved {
    Moved {
        rows: Vec::new(),
        clashes,
        position: None,
    }
}

/// Whether the tables no longer take what was made.
fn is_misfit(error: &Error) -> bool {
    matches!(
        error.code(),
        Code::Unique | Code::ForeignKey | Code::NotNull | Code::Check
    )
}

fn differences(teller: &Teller, changes: Vec<RowChange>) -> Result<Vec<Difference>> {
    let mut net = Net::of(&teller.shapes, changes);
    net.retain(|change| !change.is_idle());
    let mut differences = Vec::with_capacity(net.len());
    for change in net {
        let Some(shape) = teller.shapes.get(&change.table) else {
            continue;
        };
        let (before, after) = change.sides();
        differences.push(Difference {
            table: shape.name.clone(),
            kind: change.kind,
            key: key_object(shape, &change.key_after(&shape.primary))?,
            before: before.as_ref().map_or(Ok(JsonValue::Null), object)?,
            after: after.as_ref().map_or(Ok(JsonValue::Null), object)?,
        });
    }
    Ok(differences)
}
