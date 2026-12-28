use crate::history::Kind;
use crate::migrate::quote;

/// A trigger that keeps hidden tables right after a write to `table`.
pub(super) struct Trigger {
    pub(super) name: String,
    pub(super) kind: Kind,
    pub(super) table: String,
    /// The columns an update must set to fire it; none for the other kinds.
    pub(super) columns: Vec<String>,
    pub(super) condition: Option<String>,
    pub(super) statements: Vec<String>,
}

impl Trigger {
    pub(super) fn create_sql(&self) -> String {
        let columns: Vec<String> = self.columns.iter().map(|column| quote(column)).collect();
        let of = if columns.is_empty() {
            String::new()
        } else {
            format!(" OF {}", columns.join(", "))
        };
        let when = self
            .condition
            .as_ref()
            .map_or(String::new(), |condition| format!(" WHEN {condition}"));
        format!(
            "CREATE TRIGGER {} AFTER {}{of} ON {}{when} BEGIN\n    {};\nEND",
            quote(&self.name),
            self.kind.statement(),
            quote(&self.table),
            self.statements.join(";\n    ")
        )
    }
}
