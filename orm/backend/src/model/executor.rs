use std::future::Future;

use sqlx::sqlite::{SqliteConnection, SqliteRow};
use sqlx::{Column, Row as _};
use tokio::sync::Mutex;

use super::field::{Field, SqlValue};
use crate::database::Database;
use crate::error::{Error, Result};
use crate::held_writer::HeldWriter;
use crate::hold::Hold;

pub struct Row {
    table: &'static str,
    columns: Vec<String>,
    values: Vec<SqlValue>,
}

impl Row {
    fn read(table: &'static str, row: &SqliteRow) -> Result<Self> {
        let columns = row
            .columns()
            .iter()
            .map(|column| column.name().to_owned())
            .collect();
        let values = (0..row.len())
            .map(|index| SqlValue::read(row.try_get_raw(index)?))
            .collect::<Result<Vec<_>>>()?;
        Ok(Self {
            table,
            columns,
            values,
        })
    }

    pub fn field<T: Field>(&mut self, column: &str) -> Result<T> {
        let name = super::column_name(column);
        let index = self
            .columns
            .iter()
            .position(|candidate| candidate == name)
            .ok_or_else(|| Error::UnknownColumn {
                table: self.table,
                column: name.to_owned(),
            })?;
        let value = std::mem::replace(&mut self.values[index], SqlValue::Null);
        T::from_sql(value).map_err(|expected| Error::FieldType {
            table: self.table,
            column: name.to_owned(),
            expected,
        })
    }
}

pub trait Executor: Sync {
    fn rows(
        &self,
        table: &'static str,
        sql: &str,
        params: Vec<SqlValue>,
    ) -> impl Future<Output = Result<Vec<Row>>> + Send;

    fn execute(&self, sql: &str, params: Vec<SqlValue>)
    -> impl Future<Output = Result<u64>> + Send;

    /// A transaction for work of several statements; none when these already run in one.
    fn begin(&self) -> impl Future<Output = Result<Option<Transaction<'_>>>> + Send {
        async { Ok(None) }
    }
}

async fn fetch(
    connection: &mut SqliteConnection,
    table: &'static str,
    sql: &str,
    params: Vec<SqlValue>,
) -> Result<Vec<Row>> {
    let mut query = sqlx::query(sql);
    for param in params {
        query = param.bind(query);
    }
    query
        .fetch_all(&mut *connection)
        .await?
        .iter()
        .map(|row| Row::read(table, row))
        .collect()
}

async fn run(connection: &mut SqliteConnection, sql: &str, params: Vec<SqlValue>) -> Result<u64> {
    let mut query = sqlx::query(sql);
    for param in params {
        query = param.bind(query);
    }
    Ok(query.execute(&mut *connection).await?.rows_affected())
}

impl Executor for Database {
    async fn rows(
        &self,
        table: &'static str,
        sql: &str,
        params: Vec<SqlValue>,
    ) -> Result<Vec<Row>> {
        if Database::needs_writer(sql) {
            let mut writer = self.hold_writer().await?;
            let rows = fetch(opened(&mut writer, self)?, table, sql, params).await;
            writer.let_go().await;
            return rows;
        }
        let mut reader = self.reader().await?;
        fetch(&mut reader, table, sql, params).await
    }

    async fn execute(&self, sql: &str, params: Vec<SqlValue>) -> Result<u64> {
        let mut writer = self.hold_writer().await?;
        let changed = run(opened(&mut writer, self)?, sql, params).await;
        writer.let_go().await;
        changed
    }

    async fn begin(&self) -> Result<Option<Transaction<'_>>> {
        self.transaction().await.map(Some)
    }
}

/// Dropped before its commit, it is rolled back as its writer is let go.
pub struct Transaction<'a> {
    database: &'a Database,
    writer: Mutex<Option<HeldWriter>>,
}

impl Database {
    pub async fn transaction(&self) -> Result<Transaction<'_>> {
        // Made before BEGIN is sent, so a call dropped while it waits is rolled back.
        let transaction = Transaction {
            database: self,
            writer: Mutex::new(Some(self.hold_writer().await?)),
        };
        transaction.execute(Hold::Write.begin(), Vec::new()).await?;
        Ok(transaction)
    }
}

impl Transaction<'_> {
    pub async fn commit(self) -> Result<()> {
        self.finish("COMMIT").await
    }

    pub async fn rollback(self) -> Result<()> {
        self.finish("ROLLBACK").await
    }

    async fn finish(self, sql: &str) -> Result<()> {
        let Some(mut writer) = self.writer.lock().await.take() else {
            return Ok(());
        };
        let connection = opened(&mut writer, self.database)?;
        let result = sqlx::query(sql).execute(&mut *connection).await;
        // One that failed to end is rolled back as the writer is let go.
        writer.let_go().await;
        result?;
        Ok(())
    }
}

impl Executor for Transaction<'_> {
    async fn rows(
        &self,
        table: &'static str,
        sql: &str,
        params: Vec<SqlValue>,
    ) -> Result<Vec<Row>> {
        let mut guard = self.writer.lock().await;
        let writer = guard
            .as_mut()
            .ok_or_else(|| Error::Closed(self.database.id().to_owned()))?;
        fetch(opened(writer, self.database)?, table, sql, params).await
    }

    async fn execute(&self, sql: &str, params: Vec<SqlValue>) -> Result<u64> {
        let mut guard = self.writer.lock().await;
        let writer = guard
            .as_mut()
            .ok_or_else(|| Error::Closed(self.database.id().to_owned()))?;
        run(opened(writer, self.database)?, sql, params).await
    }
}

fn opened<'w>(writer: &'w mut HeldWriter, database: &Database) -> Result<&'w mut SqliteConnection> {
    writer
        .connection_mut()
        .ok_or_else(|| Error::Closed(database.id().to_owned()))
}
