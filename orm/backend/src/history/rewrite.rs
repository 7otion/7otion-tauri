use std::collections::{BTreeMap, BTreeSet};

use sqlx::Row;
use sqlx::sqlite::SqliteConnection;

use crate::error::Result;
use crate::model::SqlValue;

use super::kind::Kind;
use super::log::literal;
use super::recorded_row::RecordedRow;

/// Gives a kept row the shape its table has now.
pub type ConvertRow = fn(&mut RecordedRow);

/// What the steps of a file's history hold of one table, changed as a migration changes the table.
pub(crate) struct Rewrite;

impl Rewrite {
    pub(crate) fn rename_column(table: &str, from: &str, to: &str) -> String {
        format!(
            "UPDATE \"_history_values\" SET \"column_name\" = {} \
             WHERE \"column_name\" = {} AND \"row_id\" IN ({})",
            literal(to),
            literal(from),
            rows_of(table)
        )
    }

    /// An update that changed nothing else goes with it.
    pub(crate) fn drop_column(table: &str, column: &str) -> [String; 3] {
        let rows = rows_of(table);
        [
            format!(
                "DELETE FROM \"_history_values\" WHERE \"column_name\" = {} AND \"row_id\" IN ({rows})",
                literal(column)
            ),
            format!(
                "DELETE FROM \"_history_values\" WHERE \"row_id\" IN ({rows} AND \"kind\" = 'updated' \
                 AND NOT EXISTS (SELECT 1 FROM \"_history_values\" AS v \
                 WHERE v.\"row_id\" = \"_history_rows\".\"id\" AND v.\"before\" IS NOT v.\"after\"))"
            ),
            format!(
                "DELETE FROM \"_history_rows\" WHERE \"id\" IN ({rows}) \
                 AND NOT EXISTS (SELECT 1 FROM \"_history_values\" AS v \
                 WHERE v.\"row_id\" = \"_history_rows\".\"id\")"
            ),
        ]
    }

    pub(crate) fn rename_table(from: &str, to: &str) -> String {
        format!(
            "UPDATE \"_history_rows\" SET \"table_name\" = {} WHERE \"table_name\" = {}",
            literal(to),
            literal(from)
        )
    }

    pub(crate) fn drop_table(table: &str) -> [String; 2] {
        [
            format!(
                "DELETE FROM \"_history_values\" WHERE \"row_id\" IN ({})",
                rows_of(table)
            ),
            format!(
                "DELETE FROM \"_history_rows\" WHERE \"table_name\" = {}",
                literal(table)
            ),
        ]
    }

    /// Runs `convert` on every row kept of `table`, as it was before its step and after.
    pub(crate) async fn convert(
        connection: &mut SqliteConnection,
        table: &str,
        convert: ConvertRow,
    ) -> Result<()> {
        let rows: Vec<(i64, String)> = sqlx::query_as(
            "SELECT \"id\", \"kind\" FROM \"_history_rows\" WHERE \"table_name\" = ?",
        )
        .bind(table)
        .fetch_all(&mut *connection)
        .await?;
        for (row, kind) in rows {
            let kind = Kind::named(&kind).expect("the triggers write no other kind");
            Self::convert_row(connection, row, kind, convert).await?;
        }
        Ok(())
    }

    async fn convert_row(
        connection: &mut SqliteConnection,
        row: i64,
        kind: Kind,
        convert: ConvertRow,
    ) -> Result<()> {
        let mut before = Self::side(connection, row, "before").await?;
        let mut after = Self::side(connection, row, "after").await?;
        // The side of a created row before it, and of a deleted one after, is no row.
        if kind == Kind::Created {
            before.values.clear();
        } else {
            convert(&mut before);
        }
        if kind == Kind::Deleted {
            after.values.clear();
        } else {
            convert(&mut after);
        }

        sqlx::query("DELETE FROM \"_history_values\" WHERE \"row_id\" = ?")
            .bind(row)
            .execute(&mut *connection)
            .await?;
        let columns: BTreeSet<&String> = before.values.keys().chain(after.values.keys()).collect();
        for column in columns {
            let value =
                |side: &RecordedRow| side.values.get(column).cloned().unwrap_or(SqlValue::Null);
            let insert = sqlx::query(
                "INSERT INTO \"_history_values\" (\"row_id\", \"column_name\", \"before\", \"after\") \
                 VALUES (?, ?, ?, ?)",
            )
            .bind(row)
            .bind(column);
            let insert = value(&before).bind(insert);
            value(&after).bind(insert).execute(&mut *connection).await?;
        }
        Ok(())
    }

    async fn side(connection: &mut SqliteConnection, row: i64, side: &str) -> Result<RecordedRow> {
        let sql = format!(
            "SELECT \"column_name\", \"{side}\" FROM \"_history_values\" WHERE \"row_id\" = ?"
        );
        let mut values = BTreeMap::new();
        for held in sqlx::query(&sql)
            .bind(row)
            .fetch_all(&mut *connection)
            .await?
        {
            values.insert(held.try_get(0)?, SqlValue::read(held.try_get_raw(1)?)?);
        }
        Ok(RecordedRow { values })
    }
}

fn rows_of(table: &str) -> String {
    format!(
        "SELECT \"id\" FROM \"_history_rows\" WHERE \"table_name\" = {}",
        literal(table)
    )
}
