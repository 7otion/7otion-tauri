use std::collections::BTreeMap;

use sqlx::sqlite::SqliteConnection;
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
        let selected: Vec<String> = shape.columns.iter().map(|column| quote(column)).collect();
        let sql = format!(
            "SELECT {} FROM {} WHERE {}",
            selected.join(", "),
            quote(&shape.name),
            equal(columns)
        );
        let mut query = sqlx::query(&sql);
        for value in values {
            query = value.clone().bind(query);
        }
        query
            .fetch_all(&mut *self.0)
            .await?
            .iter()
            .map(|row| {
                row.columns()
                    .iter()
                    .enumerate()
                    .map(|(at, column)| {
                        let value = SqlValue::read(row.try_get_raw(at)?)?;
                        Ok((column.name().to_owned(), value))
                    })
                    .collect()
            })
            .collect()
    }

    pub(crate) async fn insert(&mut self, shape: &Shape, row: &StoredRow) -> Result<()> {
        let (columns, values): (Vec<String>, Vec<&SqlValue>) = row
            .iter()
            .filter(|(column, _)| shape.columns.contains(column))
            .map(|(column, value)| (quote(column), value))
            .unzip();
        let marks = vec!["?"; columns.len()].join(", ");
        let sql = format!(
            "INSERT INTO {} ({}) VALUES ({marks})",
            quote(&shape.name),
            columns.join(", ")
        );
        self.run(&sql, values).await
    }

    pub(crate) async fn update(
        &mut self,
        shape: &Shape,
        key: &[SqlValue],
        set: &StoredRow,
    ) -> Result<()> {
        let (assignments, values): (Vec<String>, Vec<&SqlValue>) = set
            .iter()
            .filter(|(column, _)| shape.columns.contains(column))
            .map(|(column, value)| (format!("{} = ?", quote(column)), value))
            .unzip();
        if assignments.is_empty() {
            return Ok(());
        }
        let sql = format!(
            "UPDATE {} SET {} WHERE {}",
            quote(&shape.name),
            assignments.join(", "),
            equal(&shape.primary)
        );
        self.run(&sql, values.into_iter().chain(key)).await
    }

    pub(crate) async fn delete(&mut self, shape: &Shape, key: &[SqlValue]) -> Result<()> {
        let sql = format!(
            "DELETE FROM {} WHERE {}",
            quote(&shape.name),
            equal(&shape.primary)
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
            Kind::Deleted => self.delete(shape, &change.key(&shape.primary)).await,
            Kind::Updated => {
                let set = change
                    .changed()
                    .map(|(column, change)| (column.clone(), change.after.clone()))
                    .collect();
                self.update(shape, &change.key(&shape.primary), &set).await
            }
        }
    }

    async fn run(&mut self, sql: &str, params: impl IntoIterator<Item = &SqlValue>) -> Result<()> {
        let mut query = sqlx::query(sql);
        for param in params {
            query = param.clone().bind(query);
        }
        query.execute(&mut *self.0).await?;
        Ok(())
    }
}

pub(crate) fn key_of(shape: &Shape, row: &StoredRow) -> Vec<SqlValue> {
    shape
        .primary
        .iter()
        .map(|column| row.get(column).cloned().unwrap_or(SqlValue::Null))
        .collect()
}

fn equal(columns: &[String]) -> String {
    let conditions: Vec<String> = columns
        .iter()
        .map(|column| format!("{} = ?", quote(column)))
        .collect();
    conditions.join(" AND ")
}
