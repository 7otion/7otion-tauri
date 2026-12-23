use std::collections::BTreeMap;

use crate::model::SqlValue;

use super::kind::Kind;
use super::rows::StoredRow;

/// One column's value before and after.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Change {
    pub(crate) before: SqlValue,
    pub(crate) after: SqlValue,
}

/// One row a step changed: a created or deleted one with every column, an updated one with its
/// key and the columns that changed.
#[derive(Clone, Debug)]
pub(crate) struct RowChange {
    pub(crate) table: String,
    pub(crate) kind: Kind,
    pub(crate) columns: BTreeMap<String, Change>,
}

impl RowChange {
    pub(crate) fn new(table: String, kind: Kind) -> Self {
        Self {
            table,
            kind,
            columns: BTreeMap::new(),
        }
    }

    /// The change that takes this one back.
    pub(crate) fn reversed(mut self) -> Self {
        self.kind = self.kind.reversed();
        for change in self.columns.values_mut() {
            std::mem::swap(&mut change.before, &mut change.after);
        }
        self
    }

    /// The key the row is found under before the change; a created row's own.
    pub(crate) fn key(&self, primary: &[String]) -> Vec<SqlValue> {
        match self.kind {
            Kind::Created => self.key_after(primary),
            Kind::Updated | Kind::Deleted => {
                self.key_values(primary, |change| change.before.clone())
            }
        }
    }

    /// The key the row has after the change; a deleted row's last.
    pub(crate) fn key_after(&self, primary: &[String]) -> Vec<SqlValue> {
        match self.kind {
            Kind::Created | Kind::Updated => {
                self.key_values(primary, |change| change.after.clone())
            }
            Kind::Deleted => self.key(primary),
        }
    }

    /// Whether the row is after the change as it was before.
    pub(crate) fn is_idle(&self) -> bool {
        self.kind == Kind::Updated && self.changed().next().is_none()
    }

    /// The columns that hold another value after the change.
    pub(crate) fn changed(&self) -> impl Iterator<Item = (&String, &Change)> {
        self.columns
            .iter()
            .filter(|(_, change)| change.before != change.after)
    }

    /// The row before and after: whole where it is only in one, or the columns that differ.
    pub(crate) fn sides(&self) -> (Option<StoredRow>, Option<StoredRow>) {
        let side = |value: fn(&Change) -> &SqlValue| -> StoredRow {
            self.columns
                .iter()
                .filter(|(_, change)| self.kind != Kind::Updated || change.before != change.after)
                .map(|(column, change)| (column.clone(), value(change).clone()))
                .collect()
        };
        (
            (self.kind != Kind::Created).then(|| side(|change| &change.before)),
            (self.kind != Kind::Deleted).then(|| side(|change| &change.after)),
        )
    }

    /// The row as it is after the change, in the columns the change holds.
    pub(crate) fn row_after(&self) -> StoredRow {
        self.columns
            .iter()
            .map(|(column, change)| (column.clone(), change.after.clone()))
            .collect()
    }

    fn key_values(&self, primary: &[String], side: impl Fn(&Change) -> SqlValue) -> Vec<SqlValue> {
        primary
            .iter()
            .map(|column| self.columns.get(column).map_or(SqlValue::Null, &side))
            .collect()
    }
}
