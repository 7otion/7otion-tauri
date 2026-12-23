use std::future::Future;

use sqlx::sqlite::{SqliteConnection, SqliteRow};
use sqlx::{Column, Executor as _, Row as _, raw_sql};
use tokio::sync::Mutex;

use super::field::{Field, SqlValue};
use crate::database::Database;
use crate::error::{Error, Result};
use crate::held_writer::HeldWriter;
use crate::history::Steps;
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

    /// The rows a write answers, as `read` makes them. A database and a transaction take back a
    /// write with a row it refuses.
    fn write<T: Send>(
        &self,
        table: &'static str,
        sql: &str,
        params: Vec<SqlValue>,
        read: fn(Row) -> Result<T>,
    ) -> impl Future<Output = Result<Vec<T>>> + Send {
        async move {
            let rows = self.rows(table, sql, params).await?;
            rows.into_iter().map(read).collect()
        }
    }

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

/// Inside a savepoint, so a write with a row `read` refuses is taken back.
async fn fetch_written<T>(
    connection: &mut SqliteConnection,
    table: &'static str,
    sql: &str,
    params: Vec<SqlValue>,
    read: fn(Row) -> Result<T>,
) -> Result<Vec<T>> {
    sqlx::query("SAVEPOINT model_write")
        .execute(&mut *connection)
        .await?;
    let written = fetch(connection, table, sql, params)
        .await
        .and_then(|rows| rows.into_iter().map(read).collect());
    // After a failed statement either may fail harmlessly: one that ended the transaction took
    // the savepoint with it.
    if written.is_err() {
        let _ = sqlx::query("ROLLBACK TO model_write")
            .execute(&mut *connection)
            .await;
    }
    let released = sqlx::query("RELEASE model_write")
        .execute(&mut *connection)
        .await;
    let written = written?;
    released?;
    Ok(written)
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

    async fn write<T: Send>(
        &self,
        table: &'static str,
        sql: &str,
        params: Vec<SqlValue>,
        read: fn(Row) -> Result<T>,
    ) -> Result<Vec<T>> {
        let mut writer = self.hold_writer().await?;
        let written = fetch_written(opened(&mut writer, self)?, table, sql, params, read).await;
        writer.let_go().await;
        written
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
        // A call dropped while BEGIN waits lets go of the writer, which rolls it back.
        let mut writer = self.hold_writer().await?;
        opened(&mut writer, self)?
            .execute(raw_sql(Hold::Write.begin()))
            .await?;
        Ok(Transaction {
            database: self,
            writer: Mutex::new(Some(writer)),
        })
    }

    /// Forgets every step of the history, so there is nothing to undo or redo; the tables stay as
    /// they are.
    pub async fn clear_history(&self) -> Result<()> {
        let transaction = self.transaction().await?;
        transaction.clear_history().await?;
        transaction.commit().await
    }
}

impl Transaction<'_> {
    pub async fn commit(self) -> Result<()> {
        self.finish("COMMIT").await
    }

    pub async fn rollback(self) -> Result<()> {
        self.finish("ROLLBACK").await
    }

    /// As `Database::clear_history`, with what this transaction wrote so far, once it commits.
    pub async fn clear_history(&self) -> Result<()> {
        self.database.recording()?;
        let mut held = self.writer.lock().await;
        Steps(self.connection(&mut held).await?).clear().await?;
        if let Some(writer) = held.as_mut() {
            writer.tell_position();
        }
        Ok(())
    }

    async fn finish(self, sql: &str) -> Result<()> {
        let mut held = self.writer.lock().await;
        let result = sqlx::query(sql)
            .execute(self.connection(&mut held).await?)
            .await;
        // One that failed to end is rolled back as the writer is let go.
        if let Some(writer) = held.take() {
            writer.let_go().await;
        }
        result?;
        Ok(())
    }

    /// Refused once SQLite is out of the transaction, where a write would be kept by itself.
    async fn connection<'w>(
        &self,
        held: &'w mut Option<HeldWriter>,
    ) -> Result<&'w mut SqliteConnection> {
        let connection = held
            .as_mut()
            .and_then(HeldWriter::connection_mut)
            .ok_or_else(|| Error::Closed(self.database.id().to_owned()))?;
        if Database::ended(connection).await == Some(true) {
            return Err(Error::TransactionEnded);
        }
        Ok(connection)
    }
}

impl Executor for Transaction<'_> {
    async fn rows(
        &self,
        table: &'static str,
        sql: &str,
        params: Vec<SqlValue>,
    ) -> Result<Vec<Row>> {
        let mut held = self.writer.lock().await;
        fetch(self.connection(&mut held).await?, table, sql, params).await
    }

    async fn execute(&self, sql: &str, params: Vec<SqlValue>) -> Result<u64> {
        let mut held = self.writer.lock().await;
        run(self.connection(&mut held).await?, sql, params).await
    }

    async fn write<T: Send>(
        &self,
        table: &'static str,
        sql: &str,
        params: Vec<SqlValue>,
        read: fn(Row) -> Result<T>,
    ) -> Result<Vec<T>> {
        let mut held = self.writer.lock().await;
        fetch_written(self.connection(&mut held).await?, table, sql, params, read).await
    }
}

fn opened<'w>(writer: &'w mut HeldWriter, database: &Database) -> Result<&'w mut SqliteConnection> {
    writer
        .connection_mut()
        .ok_or_else(|| Error::Closed(database.id().to_owned()))
}
