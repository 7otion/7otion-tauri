use sqlx::sqlite::SqliteConnection;
use sqlx::{Executor, raw_sql};

use crate::error::Result;
use crate::migrate::quote;

use super::kind::Kind;
use super::log::{WRITTEN, differs, literal};
use super::net::Net;
use super::row_change::RowChange;
use super::shape::{Shape, Shapes};
use super::written::{Written, key_object};

/// Notes the rows written on the writer connection while it is asked to, in the connection's
/// temporary schema: nothing of it is in the file, and a rollback takes it back.
pub(crate) struct Watch;

impl Watch {
    pub(crate) async fn install(connection: &mut SqliteConnection, shapes: &Shapes) -> Result<()> {
        let mut script = "CREATE TEMP TABLE \"_written_watch\" (\"is_on\" INTEGER NOT NULL); \
             INSERT INTO \"_written_watch\" VALUES (0); \
             CREATE TEMP TABLE \"_written_rows\" ( \
                 \"id\" INTEGER PRIMARY KEY, \"table_name\" TEXT, \"kind\" TEXT); \
             CREATE TEMP TABLE \"_written_values\" ( \
                 \"row_id\" INTEGER, \"column_name\" TEXT, \"before\" ANY, \"after\" ANY) STRICT;"
            .to_owned();
        for shape in shapes.all().filter(|shape| !shape.primary.is_empty()) {
            for kind in Kind::ALL {
                script.push_str(&trigger(shape, kind));
            }
        }
        (&mut *connection).execute(raw_sql(&script)).await?;
        Ok(())
    }

    pub(crate) async fn start(connection: &mut SqliteConnection) -> Result<()> {
        (&mut *connection)
            .execute(raw_sql("UPDATE \"_written_watch\" SET \"is_on\" = 1"))
            .await?;
        Ok(())
    }

    /// The rows written since `start`, each once.
    pub(crate) async fn stop(
        connection: &mut SqliteConnection,
        shapes: &Shapes,
    ) -> Result<Vec<Written>> {
        let changes = WRITTEN.read(connection, None).await?;
        (&mut *connection)
            .execute(raw_sql(
                "UPDATE \"_written_watch\" SET \"is_on\" = 0; \
                 DELETE FROM \"_written_rows\"; DELETE FROM \"_written_values\"",
            ))
            .await?;
        let mut net = Net::of(shapes, changes);
        net.retain(|change| Self::is_tellable(shapes, change));
        Written::all(shapes, &net)
    }

    /// Not a row whose key JavaScript cannot hold, which no page can have read.
    fn is_tellable(shapes: &Shapes, change: &RowChange) -> bool {
        let Some(shape) = shapes.get(&change.table) else {
            return false;
        };
        let keys = [change.key(&shape.primary), change.key_after(&shape.primary)];
        keys.iter().all(|key| key_object(shape, key).is_ok())
    }
}

fn trigger(shape: &Shape, kind: Kind) -> String {
    let mut when = "(SELECT \"is_on\" FROM \"_written_watch\") = 1".to_owned();
    let mut named = Vec::new();
    if kind == Kind::Updated {
        named.extend(
            shape
                .columns
                .iter()
                .filter(|column| !shape.primary.contains(column))
                .cloned(),
        );
        let changed: Vec<String> = shape.columns.iter().map(|name| differs(name)).collect();
        when.push_str(&format!(" AND ({})", changed.join(" OR ")));
    }
    format!(
        "CREATE TEMP TRIGGER {} AFTER {} ON main.{} WHEN {when} BEGIN \
         INSERT INTO \"_written_rows\" (\"table_name\", \"kind\") VALUES ({}, {}); {}; END;",
        quote(&format!("_written_{}_{}", kind.name(), shape.name)),
        kind.statement(),
        quote(&shape.name),
        literal(&shape.name),
        literal(kind.name()),
        WRITTEN.values_sql(kind, &shape.primary, &named, &shape.primary)
    )
}
