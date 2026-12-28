use crate::history::differs;
use crate::migrate::quote;

/// The primary key of a translated table, which its hidden tables begin with.
#[derive(Clone, Copy)]
pub(super) struct Key<'t>(pub(super) &'t [String]);

impl Key<'_> {
    pub(super) fn names(self) -> String {
        self.each(", ", quote)
    }

    /// Its values in `row`.
    pub(super) fn of(self, row: &str) -> String {
        self.each(", ", |column| format!("{row}.{}", quote(column)))
    }

    /// Whether the row a statement meets is `row`.
    pub(super) fn is(self, row: &str) -> String {
        self.each(" AND ", |column| {
            let column = quote(column);
            format!("{column} = {row}.{column}")
        })
    }

    /// Whether two rows have the same key.
    pub(super) fn joins(self, one: &str, other: &str) -> String {
        self.each(" AND ", |column| {
            let column = quote(column);
            format!("{one}.{column} = {other}.{column}")
        })
    }

    /// Whether an update gave the row another key.
    pub(super) fn differs(self) -> String {
        self.each(" OR ", differs)
    }

    /// The assignments that give a row the updated key.
    pub(super) fn follows(self) -> String {
        self.each(", ", |column| {
            let column = quote(column);
            format!("{column} = NEW.{column}")
        })
    }

    fn each(self, separator: &str, sql: impl Fn(&str) -> String) -> String {
        let columns: Vec<String> = self.0.iter().map(|column| sql(column)).collect();
        columns.join(separator)
    }
}
