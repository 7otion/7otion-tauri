use sqlx::Row;
use sqlx::sqlite::SqliteConnection;

use crate::error::Result;
use crate::migrate::quote;
use crate::model::SqlValue;

use super::kind::Kind;
use super::row_change::{Change, RowChange};

/// Two tables that hold changed rows and, by column, the values each had before and after.
#[derive(Clone, Copy)]
pub(crate) struct Log {
    pub(crate) rows: &'static str,
    pub(crate) values: &'static str,
}

/// The steps of the file's history.
pub(crate) const HISTORY: Log = Log {
    rows: "_history_rows",
    values: "_history_values",
};

/// What the names of the tables and triggers of `WRITTEN` begin with.
pub(crate) const WRITTEN_PREFIX: &str = "_written_";

/// What Rust wrote since it took the writer, by key alone, in the writer's temporary schema.
pub(crate) const WRITTEN: Log = Log {
    rows: "_written_rows",
    values: "_written_values",
};

impl Log {
    /// The statement of a trigger that keeps the values of the row added to `rows` last. An
    /// updated row keeps its key, and of its other columns the ones that changed; those `named`
    /// are kept by name alone.
    pub(crate) fn values_sql(
        self,
        kind: Kind,
        kept: &[String],
        named: &[String],
        primary: &[String],
    ) -> String {
        let row = format!("(SELECT max(\"id\") FROM {})", quote(self.rows));
        let values = kept.iter().map(|column| {
            let name = literal(column);
            let column_name = quote(column);
            match kind {
                Kind::Created => format!("SELECT {row}, {name}, NULL, NEW.{column_name}"),
                Kind::Deleted => format!("SELECT {row}, {name}, OLD.{column_name}, NULL"),
                Kind::Updated => {
                    let select =
                        format!("SELECT {row}, {name}, OLD.{column_name}, NEW.{column_name}");
                    if primary.contains(column) {
                        select
                    } else {
                        format!("{select} WHERE {}", differs(column))
                    }
                }
            }
        });
        let names = named.iter().map(|column| {
            format!(
                "SELECT {row}, {}, NULL, NULL WHERE {}",
                literal(column),
                differs(column)
            )
        });
        let selects: Vec<String> = values.chain(names).collect();
        format!(
            "INSERT INTO {} (\"row_id\", \"column_name\", \"before\", \"after\") {}",
            quote(self.values),
            selects.join(" UNION ALL ")
        )
    }

    /// The rows of `step`, or every row when there are no steps, in the order they changed.
    pub(crate) async fn read(
        self,
        connection: &mut SqliteConnection,
        step: Option<i64>,
    ) -> Result<Vec<RowChange>> {
        let sql = format!(
            "SELECT r.\"id\", r.\"table_name\", r.\"kind\", v.\"column_name\", v.\"before\", v.\"after\" \
             FROM {} AS r JOIN {} AS v ON v.\"row_id\" = r.\"id\" {} ORDER BY r.\"id\"",
            quote(self.rows),
            quote(self.values),
            step.map_or("", |_| "WHERE r.\"step_id\" = ?")
        );
        let mut query = sqlx::query(&sql);
        if let Some(step) = step {
            query = query.bind(step);
        }

        let mut changes: Vec<RowChange> = Vec::new();
        let mut last = None;
        for row in query.fetch_all(&mut *connection).await? {
            let id: i64 = row.try_get(0)?;
            if last != Some(id) {
                last = Some(id);
                let kind: String = row.try_get(2)?;
                changes.push(RowChange::new(
                    row.try_get(1)?,
                    Kind::named(&kind).expect("the triggers write no other kind"),
                ));
            }
            let change = Change {
                before: SqlValue::read(row.try_get_raw(4)?)?,
                after: SqlValue::read(row.try_get_raw(5)?)?,
            };
            changes
                .last_mut()
                .expect("a row was pushed for its first value")
                .columns
                .insert(row.try_get(3)?, change);
        }
        Ok(changes)
    }
}

/// Whether an update changed `column`, letter case included whatever the column's collation.
pub(crate) fn differs(column: &str) -> String {
    let column = quote(column);
    format!("OLD.{column} IS NOT NEW.{column} COLLATE BINARY")
}

pub(crate) fn literal(text: &str) -> String {
    format!("'{}'", text.replace('\'', "''"))
}
