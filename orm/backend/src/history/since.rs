use std::collections::{BTreeSet, HashMap};

use sqlx::sqlite::SqliteConnection;

use crate::error::Result;
use crate::model::SqlValue;

use super::kind::Kind;
use super::net::place;
use super::row_change::RowChange;
use super::shape::{Shape, Shapes};
use super::steps::Steps;

/// Where the rows of a step are by now, as later steps may have given them other keys and their
/// keys to other rows.
#[derive(Debug, Default)]
pub(crate) struct Since {
    /// By the key a row had, the one it has; none when it is gone.
    keys: HashMap<String, Option<Vec<SqlValue>>>,
    /// By the key a row has or was deleted with, the one it had; none for a row made since.
    origins: HashMap<String, Option<String>>,
}

impl Since {
    /// Of the rows in `changes`, as the file held them at `step`.
    pub(crate) async fn read(
        connection: &mut SqliteConnection,
        shapes: &Shapes,
        changes: &[RowChange],
        step: i64,
    ) -> Result<Self> {
        let tables: BTreeSet<&str> = changes.iter().map(|change| change.table.as_str()).collect();
        let mut steps = Steps(connection);
        let here = steps.standing().await?.current;
        let fork = steps.fork(step, here).await?;
        let mut moved = Vec::new();
        for table in tables {
            if steps.moved_keys(table, fork).await? {
                moved.push(table);
            }
        }

        let mut since = Self::default();
        if moved.is_empty() {
            return Ok(since);
        }
        let route = steps.route(step, here).await?;
        for change in steps.changes(&route).await? {
            if moved.contains(&change.table.as_str())
                && let Some(shape) = shapes.get(&change.table)
            {
                since.follow(shape, &change);
            }
        }
        Ok(since)
    }

    /// The key the row that had `key` has by now; none when it is gone.
    pub(crate) fn key(&self, shape: &Shape, key: Vec<SqlValue>) -> Option<Vec<SqlValue>> {
        match self.keys.get(&place(shape, &key)) {
            Some(now) => now.clone(),
            None => Some(key),
        }
    }

    fn follow(&mut self, shape: &Shape, change: &RowChange) {
        let at = place(shape, &change.key(&shape.primary));
        let key = change.key_after(&shape.primary);
        if change.kind == Kind::Created {
            self.come(at, key);
            return;
        }
        let origin = match self.origins.remove(&at) {
            Some(origin) => origin,
            None => Some(at.clone()),
        };
        let (now, after) = match change.kind {
            Kind::Deleted => (None, at),
            _ => (Some(key.clone()), place(shape, &key)),
        };
        if let Some(origin) = &origin {
            self.keys.insert(origin.clone(), now);
        }
        self.origins.insert(after, origin);
    }

    /// A row made under the key one had, or was deleted with, is that one again.
    fn come(&mut self, at: String, key: Vec<SqlValue>) {
        let is_gone = |origin: &String| self.keys.get(origin) == Some(&None);
        let origin = if is_gone(&at) {
            Some(at.clone())
        } else {
            self.origins.remove(&at).flatten().filter(is_gone)
        };
        if let Some(origin) = &origin {
            self.keys.insert(origin.clone(), Some(key));
        }
        self.origins.insert(at, origin);
    }
}
