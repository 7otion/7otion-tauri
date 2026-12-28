use sqlx::sqlite::SqliteConnection;

use crate::error::{Error, Result};

use super::log::HISTORY;
use super::row_change::RowChange;

/// A step and what it hangs on.
struct Node {
    parent_id: Option<i64>,
    redo_id: Option<i64>,
    has_rows: bool,
}

/// Where the file stands, and the step no undo goes past.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Standing {
    pub(crate) current: i64,
    pub(crate) floor: i64,
}

/// The step the file stands at, and where redo went from there.
#[derive(Clone, Copy, Default)]
pub(crate) struct Mark {
    current: i64,
    redo_id: Option<i64>,
}

/// The way from one step to another: back to the step both come from, then forward.
#[derive(Debug, Default)]
pub(crate) struct Route {
    /// The steps to take back, the first of them first.
    pub(crate) back: Vec<i64>,
    /// The steps to do again, the first of them first.
    pub(crate) forward: Vec<i64>,
}

/// The tree of steps in the file.
pub(crate) struct Steps<'c>(pub(crate) &'c mut SqliteConnection);

impl Steps<'_> {
    pub(crate) async fn exist(&mut self) -> Result<bool> {
        let found = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM sqlite_schema WHERE name = '_history_state')",
        )
        .fetch_one(&mut *self.0)
        .await?;
        Ok(found)
    }

    /// A REPLACE deletes the row in its way, which fires that row's triggers only so.
    pub(crate) async fn see_replaced(&mut self) -> Result<()> {
        sqlx::query("PRAGMA recursive_triggers = ON")
            .execute(&mut *self.0)
            .await?;
        Ok(())
    }

    pub(crate) async fn standing(&mut self) -> Result<Standing> {
        let (current, floor) =
            sqlx::query_as("SELECT \"current_id\", \"floor_id\" FROM \"_history_state\"")
                .fetch_one(&mut *self.0)
                .await?;
        Ok(Standing { current, floor })
    }

    /// What is written from here on belongs to a step of its own.
    pub(crate) async fn close(&mut self) -> Result<()> {
        sqlx::query(
            "UPDATE \"_history_state\" SET \"open_id\" = NULL WHERE \"open_id\" IS NOT NULL",
        )
        .execute(&mut *self.0)
        .await?;
        Ok(())
    }

    /// Where the file stands, for `return_to`; what is written from here on is a step of its own.
    pub(crate) async fn mark(&mut self) -> Result<Mark> {
        self.close().await?;
        let current = self.standing().await?.current;
        let redo_id = self.node(current).await?.redo_id;
        Ok(Mark { current, redo_id })
    }

    /// Takes the open step out of the history, its rows staying as it left them.
    pub(crate) async fn return_to(&mut self, mark: Mark) -> Result<()> {
        let open: Option<i64> = sqlx::query_scalar("SELECT \"open_id\" FROM \"_history_state\"")
            .fetch_one(&mut *self.0)
            .await?;
        let Some(open) = open else {
            return Ok(());
        };
        for sql in [
            "DELETE FROM \"_history_values\" WHERE \"row_id\" IN \
             (SELECT \"id\" FROM \"_history_rows\" WHERE \"step_id\" = ?)",
            "DELETE FROM \"_history_rows\" WHERE \"step_id\" = ?",
            "DELETE FROM \"_history_steps\" WHERE \"id\" = ?",
        ] {
            sqlx::query(sql).bind(open).execute(&mut *self.0).await?;
        }
        sqlx::query("UPDATE \"_history_steps\" SET \"redo_id\" = ? WHERE \"id\" = ?")
            .bind(mark.redo_id)
            .bind(mark.current)
            .execute(&mut *self.0)
            .await?;
        sqlx::query("UPDATE \"_history_state\" SET \"current_id\" = ?, \"open_id\" = NULL")
            .bind(mark.current)
            .execute(&mut *self.0)
            .await?;
        Ok(())
    }

    /// Gives the transaction just begun the id of its step, which is made once it changes a
    /// recorded row. Only a transaction that rolls back leaves its id to another.
    pub(crate) async fn open(&mut self) -> Result<i64> {
        let step = sqlx::query_scalar(
            "UPDATE \"_history_state\" SET \"open_id\" = \"next_id\", \"next_id\" = \"next_id\" + 1 \
             RETURNING \"open_id\"",
        )
        .fetch_one(&mut *self.0)
        .await?;
        Ok(step)
    }

    /// The step an undo comes to, past the steps a migration left without rows.
    pub(crate) async fn behind(&mut self) -> Result<Option<i64>> {
        let Standing { current, floor } = self.standing().await?;
        let mut at = current;
        while at > floor {
            let node = self.node(at).await?;
            let Some(parent) = node.parent_id else {
                break;
            };
            if node.has_rows {
                return Ok(Some(parent));
            }
            at = parent;
        }
        Ok(None)
    }

    /// The step a redo comes to.
    pub(crate) async fn ahead(&mut self) -> Result<Option<i64>> {
        let mut at = self.standing().await?.current;
        while let Some(next) = self.node(at).await?.redo_id {
            if self.node(next).await?.has_rows {
                return Ok(Some(next));
            }
            at = next;
        }
        Ok(None)
    }

    pub(crate) async fn assert_known(&mut self, step: i64) -> Result<()> {
        self.node(step).await?;
        Ok(())
    }

    /// Every step that changed rows, the last first, with what became of it and whether it is
    /// from before the step no undo goes past.
    pub(crate) async fn all(&mut self) -> Result<Vec<(i64, String, bool)>> {
        let steps = sqlx::query_as(
            "WITH RECURSIVE \
             done(id) AS ( \
                 SELECT \"current_id\" FROM \"_history_state\" \
                 UNION ALL \
                 SELECT s.\"parent_id\" FROM \"_history_steps\" AS s JOIN done ON s.\"id\" = done.id \
                 WHERE s.\"parent_id\" IS NOT NULL \
             ), \
             undone(id) AS ( \
                 SELECT s.\"redo_id\" FROM \"_history_steps\" AS s \
                 JOIN \"_history_state\" AS state ON s.\"id\" = state.\"current_id\" \
                 WHERE s.\"redo_id\" IS NOT NULL \
                 UNION ALL \
                 SELECT s.\"redo_id\" FROM \"_history_steps\" AS s JOIN undone ON s.\"id\" = undone.id \
                 WHERE s.\"redo_id\" IS NOT NULL \
             ) \
             SELECT s.\"id\", CASE \
                 WHEN s.\"id\" IN done THEN 'done' \
                 WHEN s.\"id\" IN undone THEN 'undone' \
                 ELSE 'setAside' \
             END, s.\"id\" < (SELECT \"floor_id\" FROM \"_history_state\") \
             FROM \"_history_steps\" AS s \
             WHERE EXISTS (SELECT 1 FROM \"_history_rows\" WHERE \"step_id\" = s.\"id\") \
             ORDER BY s.\"id\" DESC",
        )
        .fetch_all(&mut *self.0)
        .await?;
        Ok(steps)
    }

    /// Refuses a step the file does not have, and one from before a change undo cannot go past.
    pub(crate) async fn assert_open(&mut self, step: i64) -> Result<()> {
        self.node(step).await?;
        if step < self.standing().await?.floor {
            return Err(Error::ClosedStep(step));
        }
        Ok(())
    }

    /// A step comes after the one it hangs on, so the later of two is never above the other.
    pub(crate) async fn route(&mut self, from: i64, to: i64) -> Result<Route> {
        let mut route = Route::default();
        let (mut from, mut to) = (from, to);
        while from != to {
            let later = from.max(to);
            let parent = self
                .node(later)
                .await?
                .parent_id
                .ok_or(Error::UnknownStep(later))?;
            if later == from {
                route.back.push(from);
                from = parent;
            } else {
                route.forward.push(to);
                to = parent;
            }
        }
        route.forward.reverse();
        Ok(route)
    }

    /// The last step both come from, or the one of them the other comes from.
    pub(crate) async fn fork(&mut self, one: i64, other: i64) -> Result<i64> {
        let fork = sqlx::query_scalar(
            "WITH RECURSIVE \
             one(id) AS ( \
                 SELECT ?1 UNION ALL \
                 SELECT s.\"parent_id\" FROM \"_history_steps\" AS s JOIN one ON s.\"id\" = one.id \
                 WHERE s.\"parent_id\" IS NOT NULL \
             ), \
             other(id) AS ( \
                 SELECT ?2 UNION ALL \
                 SELECT s.\"parent_id\" FROM \"_history_steps\" AS s JOIN other ON s.\"id\" = other.id \
                 WHERE s.\"parent_id\" IS NOT NULL \
             ) \
             SELECT max(id) FROM one WHERE id IN other",
        )
        .bind(one)
        .bind(other)
        .fetch_one(&mut *self.0)
        .await?;
        Ok(fork)
    }

    /// Whether a step after `step` gave a row of `table` another key.
    pub(crate) async fn moved_keys(&mut self, table: &str, step: i64) -> Result<bool> {
        let moved = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM \"_history_rows\" AS r \
             JOIN \"_history_values\" AS v ON v.\"row_id\" = r.\"id\" \
             WHERE r.\"step_id\" > ?2 AND r.\"table_name\" = ?1 AND r.\"kind\" = 'updated' \
                 AND v.\"column_name\" IN (SELECT name FROM pragma_table_xinfo(?1) WHERE pk > 0) \
                 AND v.\"before\" IS NOT v.\"after\")",
        )
        .bind(table)
        .bind(step)
        .fetch_one(&mut *self.0)
        .await?;
        Ok(moved)
    }

    /// The step `step` was made after; itself for the first.
    pub(crate) async fn before(&mut self, step: i64) -> Result<i64> {
        Ok(self.node(step).await?.parent_id.unwrap_or(step))
    }

    /// The changes met on `route`, in order, as going that way makes them.
    pub(crate) async fn changes(&mut self, route: &Route) -> Result<Vec<RowChange>> {
        let mut changes = Vec::new();
        for step in &route.back {
            let step = HISTORY.read(self.0, Some(*step)).await?;
            changes.extend(step.into_iter().rev().map(RowChange::reversed));
        }
        for step in &route.forward {
            changes.extend(HISTORY.read(self.0, Some(*step)).await?);
        }
        Ok(changes)
    }

    /// Stands at the end of `route`, with redo leading back the way undo came.
    pub(crate) async fn stand_at(&mut self, step: i64, route: &Route) -> Result<()> {
        for passed in route.back.iter().chain(&route.forward) {
            sqlx::query(
                "UPDATE \"_history_steps\" SET \"redo_id\" = ?1 \
                 WHERE \"id\" = (SELECT \"parent_id\" FROM \"_history_steps\" WHERE \"id\" = ?1)",
            )
            .bind(passed)
            .execute(&mut *self.0)
            .await?;
        }
        sqlx::query("UPDATE \"_history_state\" SET \"current_id\" = ?, \"open_id\" = NULL")
            .bind(step)
            .execute(&mut *self.0)
            .await?;
        Ok(())
    }

    /// While paused, changes to recorded rows make no step.
    pub(crate) async fn pause(&mut self, is_paused: bool) -> Result<()> {
        sqlx::query("UPDATE \"_history_state\" SET \"is_paused\" = ?")
            .bind(is_paused)
            .execute(&mut *self.0)
            .await?;
        Ok(())
    }

    /// While moving, a deleted row may be one that is put back, so no trigger deletes what hangs
    /// on it.
    pub(crate) async fn move_rows(&mut self, is_moving: bool) -> Result<()> {
        sqlx::query("UPDATE \"_history_state\" SET \"is_moving\" = ?")
            .bind(is_moving)
            .execute(&mut *self.0)
            .await?;
        Ok(())
    }

    /// Makes a step of its own that no undo goes past.
    pub(crate) async fn stop_here(&mut self) -> Result<()> {
        sqlx::query(
            "INSERT INTO \"_history_steps\" (\"id\", \"parent_id\") \
             SELECT \"next_id\", \"current_id\" FROM \"_history_state\"",
        )
        .execute(&mut *self.0)
        .await?;
        sqlx::query(
            "UPDATE \"_history_state\" SET \"current_id\" = \"next_id\", \"floor_id\" = \"next_id\", \
             \"next_id\" = \"next_id\" + 1, \"open_id\" = NULL",
        )
        .execute(&mut *self.0)
        .await?;
        Ok(())
    }

    /// Forgets every step: the file as it is now is the one before the first. The ids go on, so
    /// none names two steps, and an open transaction keeps the one it was given.
    pub(crate) async fn clear(&mut self) -> Result<()> {
        for sql in [
            "DELETE FROM \"_history_values\"",
            "DELETE FROM \"_history_rows\"",
            "DELETE FROM \"_history_steps\" WHERE \"id\" <> 0",
            "UPDATE \"_history_steps\" SET \"redo_id\" = NULL",
            "UPDATE \"_history_state\" SET \"current_id\" = 0, \"floor_id\" = 0",
        ] {
            sqlx::query(sql).execute(&mut *self.0).await?;
        }
        Ok(())
    }

    async fn node(&mut self, step: i64) -> Result<Node> {
        let (parent_id, redo_id, has_rows) = sqlx::query_as(
            "SELECT \"parent_id\", \"redo_id\", EXISTS ( \
                 SELECT 1 FROM \"_history_rows\" WHERE \"step_id\" = s.\"id\" \
             ) FROM \"_history_steps\" AS s WHERE \"id\" = ?",
        )
        .bind(step)
        .fetch_optional(&mut *self.0)
        .await?
        .ok_or(Error::UnknownStep(step))?;
        Ok(Node {
            parent_id,
            redo_id,
            has_rows,
        })
    }
}
