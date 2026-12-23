use serde::Deserialize;
use sqlx::sqlite::SqliteConnection;

use crate::error::Result;
use crate::model::SqlValue;

use super::rows::{Rows, StoredRow};
use super::shape::{Shape, Shapes};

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

    /// The rows that point at `row`, of the parent.
    pub(crate) async fn pointing(
        &self,
        connection: &mut SqliteConnection,
        shapes: &Shapes,
        row: &StoredRow,
    ) -> Result<Vec<StoredRow>> {
        let Some(child) = shapes.get(&self.child) else {
            return Ok(Vec::new());
        };
        let Some(mut values) = values_in(row, &self.parent_columns) else {
            return Ok(Vec::new());
        };
        let mut columns = self.columns.clone();
        if let Some((column, name)) = &self.kind {
            columns.push(column.clone());
            values.push(SqlValue::Text(name.clone()));
        }
        Rows(connection).matching(child, &columns, &values).await
    }
}

/// None when the row has no value in one of `columns`.
pub(crate) fn values_in(row: &StoredRow, columns: &[String]) -> Option<Vec<SqlValue>> {
    columns
        .iter()
        .map(|column| match row.get(column) {
            None | Some(SqlValue::Null) => None,
            Some(value) => Some(value.clone()),
        })
        .collect()
}
