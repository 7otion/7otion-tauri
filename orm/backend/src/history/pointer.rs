use serde::Deserialize;
use sqlx::sqlite::SqliteConnection;

use crate::error::Result;
use crate::model::SqlValue;

use super::comparison::Comparison;
use super::rows::{Rows, StoredRow, values_in};
use super::shape::Shape;

/// What becomes of a row when the one it points at is deleted, as its model says.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum OnDelete {
    Cascade,
    Nullify,
    Restrict,
}

/// A relation that points from rows of one table at rows of another, whether or not the file has
/// a foreign key for it.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Pointer {
    pub(crate) child: String,
    pub(crate) columns: Vec<String>,
    pub(crate) parent: String,
    pub(crate) parent_columns: Vec<String>,
    /// The columns `nullify` empties.
    pub(crate) emptied: Vec<String>,
    /// The column that names the table pointed at, and its value for `parent`.
    pub(crate) kind: Option<(String, String)>,
    pub(crate) on_delete: OnDelete,
}

impl Pointer {
    pub(crate) fn starts_at(&self, shape: &Shape) -> bool {
        self.child.eq_ignore_ascii_case(&shape.name)
    }

    pub(crate) fn ends_at(&self, shape: &Shape) -> bool {
        self.parent.eq_ignore_ascii_case(&shape.name)
    }

    /// The columns of the child that say what it points at.
    pub(crate) fn own_columns(&self) -> Vec<String> {
        self.columns
            .iter()
            .chain(self.kind.iter().map(|(column, _)| column))
            .cloned()
            .collect()
    }

    /// The values `row`, of the child, points at; None when it points at nothing here.
    pub(crate) fn target(&self, row: &StoredRow) -> Option<Vec<SqlValue>> {
        if let Some((column, name)) = &self.kind
            && !matches!(row.get(column), Some(SqlValue::Text(held)) if held == name)
        {
            return None;
        }
        values_in(row, &self.columns)
    }

    /// `values` of either side, the same for all that make a row of `child` point at one of
    /// `parent`.
    pub(crate) fn folded(
        &self,
        child: &Shape,
        parent: &Shape,
        values: &[SqlValue],
    ) -> Vec<SqlValue> {
        self.comparisons(child, parent)
            .zip(values)
            .map(|(comparison, value)| comparison.folded(value))
            .collect()
    }

    /// Whether `row`, of `child`, points at `target`, of `parent`.
    pub(crate) fn joins(
        &self,
        child: &Shape,
        row: &StoredRow,
        parent: &Shape,
        target: &StoredRow,
    ) -> bool {
        let folded = |values: Vec<SqlValue>| self.folded(child, parent, &values);
        self.target(row).is_some_and(|aim| {
            values_in(target, &self.parent_columns).map(folded) == Some(folded(aim))
        })
    }

    /// The rows of `child` that point at `row`, of `parent`.
    pub(crate) async fn pointing(
        &self,
        connection: &mut SqliteConnection,
        child: &Shape,
        parent: &Shape,
        row: &StoredRow,
    ) -> Result<Vec<StoredRow>> {
        let Some(mut values) = values_in(row, &self.parent_columns) else {
            return Ok(Vec::new());
        };
        let mut conditions: Vec<String> = self
            .comparisons(child, parent)
            .zip(&self.columns)
            .map(|(comparison, column)| comparison.equal(column))
            .collect();
        if let Some((column, name)) = &self.kind {
            conditions.push(child.comparison(column).equal(column));
            values.push(SqlValue::Text(name.clone()));
        }
        Rows(connection)
            .meeting(child, &conditions.join(" AND "), &values)
            .await
    }

    /// The rows of `parent` that `aim` points at.
    pub(crate) async fn targets(
        &self,
        connection: &mut SqliteConnection,
        child: &Shape,
        parent: &Shape,
        aim: &[SqlValue],
    ) -> Result<Vec<StoredRow>> {
        let conditions: Vec<String> = self
            .comparisons(child, parent)
            .zip(&self.parent_columns)
            .map(|(comparison, column)| comparison.equal(column))
            .collect();
        Rows(connection)
            .meeting(parent, &conditions.join(" AND "), aim)
            .await
    }

    /// As SQLite checks a foreign key, by the parent's column, and whatever the case where the
    /// child's says so too.
    fn comparisons(&self, child: &Shape, parent: &Shape) -> impl Iterator<Item = Comparison> {
        self.columns
            .iter()
            .zip(&self.parent_columns)
            .map(|(column, target)| {
                let (own, held) = (child.comparison(column), parent.comparison(target));
                Comparison {
                    is_nocase: own.is_nocase || held.is_nocase,
                    ..held
                }
            })
    }
}
