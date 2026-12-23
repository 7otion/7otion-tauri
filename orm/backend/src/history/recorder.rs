use crate::migrate::quote;

use super::kind::Kind;
use super::log::{HISTORY, differs, literal};

/// The first row a step changes makes the step: under the id its transaction was given, or the
/// next one, after the step the file stands at.
const OPEN_STEP: &str = "INSERT INTO \"_history_steps\" (\"id\", \"parent_id\") \
     SELECT coalesce(\"open_id\", \"next_id\"), \"current_id\" FROM \"_history_state\" \
     WHERE \"open_id\" IS NOT \"current_id\"; \
     UPDATE \"_history_steps\" \
     SET \"redo_id\" = (SELECT coalesce(\"open_id\", \"next_id\") FROM \"_history_state\") \
     WHERE \"id\" = (SELECT \"current_id\" FROM \"_history_state\" WHERE \"open_id\" IS NOT \"current_id\"); \
     UPDATE \"_history_state\" SET \
     \"current_id\" = coalesce(\"open_id\", \"next_id\"), \
     \"open_id\" = coalesce(\"open_id\", \"next_id\"), \
     \"next_id\" = max(\"next_id\", coalesce(\"open_id\", \"next_id\") + 1) \
     WHERE \"open_id\" IS NOT \"current_id\"";

/// The triggers that write a table's changed rows into the file's history.
pub(crate) struct Recorder<'t> {
    pub(crate) table: &'t str,
    /// Without the generated ones, which the others decide.
    pub(crate) columns: Vec<String>,
    pub(crate) primary: &'t [String],
}

impl Recorder<'_> {
    /// Each trigger's name and SQL.
    pub(crate) fn triggers(&self) -> Vec<(String, String)> {
        Kind::ALL
            .into_iter()
            .map(|kind| (Self::name(self.table, kind), self.create_sql(kind)))
            .collect()
    }

    pub(crate) fn drop_sql(table: &str) -> Vec<String> {
        Kind::ALL
            .into_iter()
            .map(|kind| format!("DROP TRIGGER {}", quote(&Self::name(table, kind))))
            .collect()
    }

    fn name(table: &str, kind: Kind) -> String {
        format!("_history_{}_{table}", kind.name())
    }

    fn create_sql(&self, kind: Kind) -> String {
        let table = self.table;
        let mut when = "(SELECT \"is_paused\" FROM \"_history_state\") = 0".to_owned();
        if kind == Kind::Updated {
            let changed: Vec<String> = self.columns.iter().map(|name| differs(name)).collect();
            when.push_str(&format!(" AND ({})", changed.join(" OR ")));
        }
        format!(
            "CREATE TRIGGER {} AFTER {} ON {} WHEN {when} BEGIN {OPEN_STEP}; \
             INSERT INTO {} (\"step_id\", \"table_name\", \"kind\") \
             SELECT \"current_id\", {}, {} FROM \"_history_state\"; {}; END",
            quote(&Self::name(table, kind)),
            kind.statement(),
            quote(table),
            quote(HISTORY.rows),
            literal(table),
            literal(kind.name()),
            HISTORY.values_sql(kind, &self.columns, &[], self.primary)
        )
    }
}
