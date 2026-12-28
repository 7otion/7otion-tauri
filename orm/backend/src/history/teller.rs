use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use serde::Serialize;
use sqlx::sqlite::SqliteConnection;

use crate::databases::HandleId;
use crate::error::Result;
use crate::translate;

use super::pointer::Pointer;
use super::position::Position;
use super::shape::Shapes;
use super::steps::Steps;
use super::text_rule::TextRule;
use super::watch::Watch;
use super::written::Written;

/// What open pages are told of a write they did not make.
#[derive(Clone, Debug, Serialize)]
pub(crate) struct Notice {
    database: String,
    /// The handle of the page that wrote, which knows already; none for Rust.
    by: Option<HandleId>,
    rows: Vec<Written>,
    position: Option<Position>,
}

pub(crate) type Notify = Arc<dyn Fn(Notice) + Send + Sync>;

/// Knows what an open file records, and tells the open pages what Rust writes to it.
pub(crate) struct Teller {
    database: String,
    pub(crate) shapes: Shapes,
    /// Between the crate's own tables and the app's, which no model of the app's knows.
    pub(crate) pointers: Vec<Pointer>,
    /// The unique rules no index of the tables themselves holds.
    pub(crate) text_rules: Vec<TextRule>,
    /// The history's tables are in the file, whose flags triggers read whether or not a table is
    /// recorded.
    has_history_tables: bool,
    /// A table is recorded, so the app has steps to undo.
    pub(crate) keeps_history: bool,
    taken: AtomicU64,
    notify: Option<Notify>,
}

impl Teller {
    /// On the writer connection, once the file has its schema.
    pub(crate) async fn open(
        connection: &mut SqliteConnection,
        database: String,
        notify: Option<Notify>,
    ) -> Result<Self> {
        let shapes = Shapes::read(connection).await?;
        let keeps_history = shapes.all().any(|shape| shape.is_recorded);
        let teller = Self {
            database,
            pointers: translate::pointers(&shapes),
            text_rules: translate::rules(&shapes),
            has_history_tables: Steps(connection).exist().await?,
            keeps_history,
            shapes,
            taken: AtomicU64::new(0),
            notify,
        };
        teller.prepare(connection).await?;
        Ok(teller)
    }

    /// What it needs on a connection before that is the writer.
    pub(crate) async fn prepare(&self, connection: &mut SqliteConnection) -> Result<()> {
        if self.has_history_tables {
            Steps(connection).see_replaced().await?;
        }
        if self.notify.is_some() {
            Watch::install(connection, &self.shapes).await?;
        }
        Ok(())
    }

    /// Whoever takes the writer next makes a step of its own.
    pub(crate) async fn begin(&self, connection: &mut SqliteConnection) -> Result<()> {
        if self.keeps_history {
            Steps(connection).close().await?;
        }
        Ok(())
    }

    /// None for a file that keeps no history. One that cannot be read is logged, not an error: the
    /// write it is asked after has happened.
    pub(crate) async fn position(&self, connection: &mut SqliteConnection) -> Option<Position> {
        if !self.keeps_history {
            return None;
        }
        // Before it is read, so one read beside a write is never taken for the later.
        let order = self.taken.fetch_add(1, Ordering::Relaxed);
        match Self::read_position(connection, order).await {
            Ok(position) => Some(position),
            Err(error) => {
                tracing::error!(database = %self.database, %error, "where the history stands could not be read");
                None
            }
        }
    }

    async fn read_position(connection: &mut SqliteConnection, order: u64) -> Result<Position> {
        let mut steps = Steps(connection);
        Ok(Position {
            order,
            current: steps.standing().await?.current,
            undoable: steps.behind().await?.is_some(),
            redoable: steps.ahead().await?.is_some(),
        })
    }

    /// Whether anyone is told.
    pub(crate) async fn listen(&self, connection: &mut SqliteConnection) -> bool {
        if self.notify.is_none() {
            return false;
        }
        match Watch::start(connection).await {
            Ok(()) => true,
            Err(error) => {
                tracing::error!(database = %self.database, %error, "open pages are not told of this write");
                false
            }
        }
    }

    /// The rows written since `listen`.
    pub(crate) async fn heard(&self, connection: &mut SqliteConnection) -> Result<Vec<Written>> {
        Watch::stop(connection, &self.shapes).await
    }

    /// Tells what was written since `listen`, and where the history stands with it.
    pub(crate) async fn tell(
        &self,
        connection: &mut SqliteConnection,
        has_moved_history: bool,
    ) -> Result<()> {
        let rows = self.heard(connection).await?;
        if rows.is_empty() && !has_moved_history {
            return Ok(());
        }
        let position = self.position(connection).await;
        self.send(None, rows, position);
        Ok(())
    }

    pub(crate) fn send(
        &self,
        by: Option<HandleId>,
        rows: Vec<Written>,
        position: Option<Position>,
    ) {
        if let Some(notify) = &self.notify {
            notify(Notice {
                database: self.database.clone(),
                by,
                rows,
                position,
            });
        }
    }
}
