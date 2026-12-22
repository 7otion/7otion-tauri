use std::future::Future;

use sqlx::sqlite::{SqliteConnection, SqliteRow};
use sqlx::{Column, Row as _};
use tokio::sync::{Mutex, OwnedMutexGuard};

use super::field::{Field, SqlValue};
use crate::database::{Database, Writer};
use crate::error::{Error, Result};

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
            let mut writer = self.acquire_writer().await?;
            return fetch(writer.open(self.id())?, table, sql, params).await;
        }
        let mut reader = self.reader().await?;
        fetch(&mut reader, table, sql, params).await
    }

    async fn execute(&self, sql: &str, params: Vec<SqlValue>) -> Result<u64> {
        let mut writer = self.acquire_writer().await?;
        run(writer.open(self.id())?, sql, params).await
    }

    async fn begin(&self) -> Result<Option<Transaction<'_>>> {
        self.transaction().await.map(Some)
    }
}

pub struct Transaction<'a> {
    database: &'a Database,
    writer: Mutex<Option<OwnedMutexGuard<Writer>>>,
}

impl Database {
    pub async fn transaction(&self) -> Result<Transaction<'_>> {
        // Made before BEGIN is sent, so a call dropped while it waits is rolled back.
        let transaction = Transaction {
            database: self,
            writer: Mutex::new(Some(self.acquire_writer().await?)),
        };
        transaction.execute("BEGIN IMMEDIATE", Vec::new()).await?;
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
        let connection = writer.open(self.database.id())?;
        let result = sqlx::query(sql).execute(&mut *connection).await;
        if result.is_err() {
            let _ = sqlx::query("ROLLBACK").execute(&mut *connection).await;
        }
        result?;
        Ok(())
    }
}

impl Drop for Transaction<'_> {
    fn drop(&mut self) {
        let Some(mut writer) = self.writer.get_mut().take() else {
            return;
        };
        let id = self.database.id().to_owned();
        tauri::async_runtime::spawn(async move {
            if let Ok(connection) = writer.open(&id) {
                let _ = sqlx::query("ROLLBACK").execute(&mut *connection).await;
            }
        });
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
        fetch(writer.open(self.database.id())?, table, sql, params).await
    }

    async fn execute(&self, sql: &str, params: Vec<SqlValue>) -> Result<u64> {
        let mut guard = self.writer.lock().await;
        let writer = guard
            .as_mut()
            .ok_or_else(|| Error::Closed(self.database.id().to_owned()))?;
        run(writer.open(self.database.id())?, sql, params).await
    }
}
