use std::collections::BTreeMap;

use crate::model::{Field, SqlValue};

/// A row as a step of the history keeps it, for a migration to give the shape its table has now.
/// A step that created or deleted the row holds every column; one that updated it, the key and
/// the columns it changed.
pub struct RecordedRow {
    pub(crate) values: BTreeMap<String, SqlValue>,
}

impl RecordedRow {
    /// None when the step does not hold the column, or holds another type in it.
    pub fn get<T: Field>(&self, column: &str) -> Option<T> {
        T::from_sql(self.values.get(column)?.clone()).ok()
    }

    pub fn set(&mut self, column: &str, value: impl Field) {
        self.values.insert(column.to_owned(), value.to_sql());
    }

    /// Whether the step holds the column.
    pub fn has(&self, column: &str) -> bool {
        self.values.contains_key(column)
    }
}
