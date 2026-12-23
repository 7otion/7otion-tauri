use std::collections::BTreeSet;

use sqlx::sqlite::SqliteConnection;

use crate::error::Result;

use super::steps::{Mark, Steps};

/// Whether a file's history goes on past the migrations it runs. It does not past one that
/// changed the rows of a recorded table and did not convert what the history keeps of them.
#[derive(Default)]
pub(crate) struct Carried {
    mark: Mark,
    stops: bool,
}

impl Carried {
    /// Before each migration.
    pub(crate) async fn begin(&mut self, connection: &mut SqliteConnection) -> Result<()> {
        self.mark = Mark::default();
        if Steps(connection).exist().await? {
            self.mark = Steps(connection).mark().await?;
        }
        Ok(())
    }

    /// After each migration. What it wrote is no step: the history stands where it stood.
    pub(crate) async fn past(
        &mut self,
        connection: &mut SqliteConnection,
        converted: &BTreeSet<String>,
        retyped: &BTreeSet<String>,
    ) -> Result<()> {
        if !Steps(connection).exist().await? {
            return Ok(());
        }
        let written: Vec<String> = sqlx::query_scalar(
            "SELECT DISTINCT \"table_name\" FROM \"_history_rows\" \
             WHERE \"step_id\" = (SELECT \"open_id\" FROM \"_history_state\")",
        )
        .fetch_all(&mut *connection)
        .await?;
        Steps(connection).return_to(self.mark).await?;

        for table in written.iter().chain(retyped) {
            if !converted.contains(table) && Self::keeps(connection, table).await? {
                self.stops = true;
            }
        }
        Ok(())
    }

    /// Stops the history if a row it keeps of `table` has no value for `column`, which every row
    /// must have now.
    pub(crate) async fn require(
        &mut self,
        connection: &mut SqliteConnection,
        table: &str,
        column: &str,
        fills_itself: bool,
    ) -> Result<()> {
        if self.stops {
            return Ok(());
        }
        self.stops = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM \"_history_rows\" AS r \
             LEFT JOIN \"_history_values\" AS v \
                 ON v.\"row_id\" = r.\"id\" AND v.\"column_name\" = ?2 \
             WHERE r.\"table_name\" = ?1 \
                 AND r.\"step_id\" > (SELECT \"floor_id\" FROM \"_history_state\") \
                 AND CASE \
                     WHEN v.\"row_id\" IS NULL THEN r.\"kind\" <> 'updated' AND NOT ?3 \
                     WHEN r.\"kind\" = 'created' THEN v.\"after\" IS NULL \
                     WHEN r.\"kind\" = 'deleted' THEN v.\"before\" IS NULL \
                     ELSE v.\"before\" IS NULL OR v.\"after\" IS NULL \
                 END)",
        )
        .bind(table)
        .bind(column)
        .bind(fills_itself)
        .fetch_one(&mut *connection)
        .await?;
        Ok(())
    }

    /// After the last migration.
    pub(crate) async fn settle(
        self,
        connection: &mut SqliteConnection,
        database: &str,
    ) -> Result<()> {
        if self.stops {
            tracing::info!(
                database,
                "undo goes no further back: a migration changed rows and did not convert their history"
            );
            Steps(connection).stop_here().await?;
        }
        Ok(())
    }

    /// Whether a step undo can still reach holds a row of `table`.
    async fn keeps(connection: &mut SqliteConnection, table: &str) -> Result<bool> {
        let keeps = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM \"_history_rows\" WHERE \"table_name\" = ? \
             AND \"step_id\" > (SELECT \"floor_id\" FROM \"_history_state\"))",
        )
        .bind(table)
        .fetch_one(&mut *connection)
        .await?;
        Ok(keeps)
    }
}
