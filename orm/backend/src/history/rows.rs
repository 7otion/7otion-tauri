use std::collections::BTreeMap;

use sqlx::sqlite::{SqliteConnection, SqliteRow};
use sqlx::{Column, Row};

use crate::error::Result;
use crate::migrate::quote;
use crate::model::SqlValue;

use super::kind::Kind;
use super::row_change::RowChange;
use super::shape::{Shape, Shapes};

/// A row by column, without the generated ones.
pub(crate) type StoredRow = BTreeMap<String, SqlValue>;

/// The rows of a file's tables, read and written as they are stored.
pub(crate) struct Rows<'c>(pub(crate) &'c mut SqliteConnection);

impl Rows<'_> {
    pub(crate) async fn at(
        &mut self,
        shape: &Shape,
        key: &[SqlValue],
    ) -> Result<Option<StoredRow>> {
        Ok(self.matching(shape, &shape.primary, key).await?.pop())
    }

    /// The rows that hold `values` in `columns`, compared as the columns compare.
    pub(crate) async fn matching(
        &mut self,
        shape: &Shape,
        columns: &[String],
        values: &[SqlValue],
    ) -> Result<Vec<StoredRow>> {
        self.meeting(shape, &equal(shape, columns), values).await
    }

    /// The rows that meet `condition`, which takes `values`.
    pub(crate) async fn meeting(
        &mut self,
        shape: &Shape,
        condition: &str,
        values: &[SqlValue],
    ) -> Result<Vec<StoredRow>> {
        let selected: Vec<String> = shape.columns.iter().map(|column| quote(column)).collect();
        let sql = format!(
            "SELECT {} FROM {} WHERE {condition}",
            selected.join(", "),
            quote(&shape.name)
        );
        let mut query = sqlx::query(&sql);
        for value in values {
            query = value.clone().bind(query);
        }
        query
            .fetch_all(&mut *self.0)
            .await?
            .iter()
            .map(stored)
            .collect()
    }

    /// The values of the unique indexes `row` would be under, those SQLite computes included. It
    /// is written to ask, over whatever is in its way, and taken back: nothing stays of it.
    pub(crate) async fn computed(&mut self, shape: &Shape, row: &StoredRow) -> Result<StoredRow> {
        let names: Vec<String> = shape
            .unique
            .iter()
            .flatten()
            .map(|column| quote(column))
            .collect();
        let (insert, values) = insertion(shape, row, "INSERT OR REPLACE");
        let sql = format!("{insert} RETURNING {}", names.join(", "));
        let mut query = sqlx::query(&sql);
        for value in values {
            query = value.clone().bind(query);
        }

        begin(self.0).await?;
        let answered = query.fetch_one(&mut *self.0).await;
        sqlx::query("ROLLBACK").execute(&mut *self.0).await?;
        stored(&answered?)
    }

    pub(crate) async fn insert(&mut self, shape: &Shape, row: &StoredRow) -> Result<()> {
        let (sql, values) = insertion(shape, row, "INSERT");
        self.run(&sql, values).await?;
        Ok(())
    }

    /// Whether the row was there.
    pub(crate) async fn update(
        &mut self,
        shape: &Shape,
        key: &[SqlValue],
        set: &StoredRow,
    ) -> Result<bool> {
        let (assignments, values): (Vec<String>, Vec<&SqlValue>) = set
            .iter()
            .filter(|(column, _)| shape.columns.contains(column))
            .map(|(column, value)| (format!("{} = ?", quote(column)), value))
            .unzip();
        if assignments.is_empty() {
            return Ok(false);
        }
        let sql = format!(
            "UPDATE {} SET {} WHERE {}",
            quote(&shape.name),
            assignments.join(", "),
            equal(shape, &shape.primary)
        );
        self.run(&sql, values.into_iter().chain(key)).await
    }

    /// Whether the row was there.
    pub(crate) async fn delete(&mut self, shape: &Shape, key: &[SqlValue]) -> Result<bool> {
        let sql = format!(
            "DELETE FROM {} WHERE {}",
            quote(&shape.name),
            equal(shape, &shape.primary)
        );
        self.run(&sql, key).await
    }

    /// Makes `change` to a row that is as it was before it; one no longer there is passed over.
    pub(crate) async fn replay(&mut self, shapes: &Shapes, change: &RowChange) -> Result<()> {
        let Some(shape) = shapes.get(&change.table) else {
            return Ok(());
        };
        match change.kind {
            Kind::Created => self.insert(shape, &change.row_after()).await,
            Kind::Deleted => {
                self.delete(shape, &change.key(&shape.primary)).await?;
                Ok(())
            }
            Kind::Updated => {
                let set = change
                    .changed()
                    .map(|(column, change)| (column.clone(), change.after.clone()))
                    .collect();
                self.update(shape, &change.key(&shape.primary), &set)
                    .await?;
                Ok(())
            }
        }
    }

    /// Whether it changed a row.
    async fn run(
        &mut self,
        sql: &str,
        params: impl IntoIterator<Item = &SqlValue>,
    ) -> Result<bool> {
        let mut query = sqlx::query(sql);
        for param in params {
            query = param.clone().bind(query);
        }
        let done = query.execute(&mut *self.0).await?;
        Ok(done.rows_affected() > 0)
    }
}

/// Rows are written before those they point at, so foreign keys are checked at the commit.
pub(crate) async fn begin(connection: &mut SqliteConnection) -> Result<()> {
    sqlx::query("BEGIN IMMEDIATE")
        .execute(&mut *connection)
        .await?;
    sqlx::query("PRAGMA defer_foreign_keys = ON")
        .execute(&mut *connection)
        .await?;
    Ok(())
}

pub(crate) fn key_of(shape: &Shape, row: &StoredRow) -> Vec<SqlValue> {
    shape
        .primary
        .iter()
        .map(|column| row.get(column).cloned().unwrap_or(SqlValue::Null))
        .collect()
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

/// `statement` of `row` without the generated columns, and the values it takes.
fn insertion<'r>(
    shape: &Shape,
    row: &'r StoredRow,
    statement: &str,
) -> (String, Vec<&'r SqlValue>) {
    let (columns, values): (Vec<String>, Vec<&SqlValue>) = row
        .iter()
        .filter(|(column, _)| shape.columns.contains(column))
        .map(|(column, value)| (quote(column), value))
        .unzip();
    let marks = vec!["?"; columns.len()].join(", ");
    let sql = format!(
        "{statement} INTO {} ({}) VALUES ({marks})",
        quote(&shape.name),
        columns.join(", ")
    );
    (sql, values)
}

fn stored(row: &SqliteRow) -> Result<StoredRow> {
    row.columns()
        .iter()
        .enumerate()
        .map(|(at, column)| {
            let value = SqlValue::read(row.try_get_raw(at)?)?;
            Ok((column.name().to_owned(), value))
        })
        .collect()
}

fn equal(shape: &Shape, columns: &[String]) -> String {
    let conditions: Vec<String> = columns
        .iter()
        .map(|column| shape.comparison(column).equal(column))
        .collect();
    conditions.join(" AND ")
}
