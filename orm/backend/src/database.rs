use std::collections::{HashMap, HashSet};
use std::ops::{Deref, DerefMut};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value as JsonValue;
use sqlx::sqlite::{SqliteConnection, SqliteTransactionManager};
use sqlx::{Column, Connection, Either, Executor, Row, Statement, TransactionManager, raw_sql};
use tokio::sync::{Mutex, OwnedMutexGuard, Semaphore, SemaphorePermit};
use tokio::time::timeout;

use crate::config::DatabaseConfig;
use crate::databases::HandleId;
use crate::error::{Error, Failure, Result};
use crate::held_writer::HeldWriter;
use crate::history::{Notify, Position, Steps, Teller};
use crate::hold::Hold;
use crate::migrate::Migrations;
use crate::placeholders::{Placeholders, numbered};
use crate::value;

/// Identifies one open transaction. Never reused within a process.
pub(crate) type TxId = u64;

/// Short, since a page that loads the file again waits for it.
const CLOSING_READS_WAIT: Duration = Duration::from_secs(1);

/// Has a connection read the schema again if it changed since it last did.
const SEE_SCHEMA: &str = "SELECT 1 FROM sqlite_master LIMIT 1";

static NEXT_TRANSACTION: AtomicU64 = AtomicU64::new(1);

/// One open database file: a writer connection, and read-only connections for everything else.
pub struct Database {
    id: String,
    path: PathBuf,
    config: DatabaseConfig,
    writer: Arc<Mutex<Writer>>,
    teller: Arc<Teller>,
    readers: Readers,
    transactions: Mutex<HashMap<TxId, Arc<Pinned>>>,
    /// Handles that may still begin a transaction. Changed only while `transactions` is locked,
    /// so a begin that waited for the writer sees a release or a close that came meanwhile.
    live: std::sync::Mutex<HashSet<HandleId>>,
}

/// None once the database is closed.
pub(crate) struct Writer {
    pub(crate) connection: Option<SqliteConnection>,
}

/// A transaction: the writer, held from BEGIN until COMMIT or ROLLBACK.
pub(crate) struct Pinned {
    handle: HandleId,
    /// The step it makes once it changes a recorded row; none in a file that keeps no history.
    step: Option<i64>,
    /// Locked for each statement, so the statements of one transaction run one at a time.
    pub(crate) writer: Mutex<OwnedMutexGuard<Writer>>,
}

/// What `run` answers: rows as column names plus positional values,
/// so names are not repeated per row.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Answer {
    pub(crate) columns: Vec<String>,
    pub(crate) rows: Vec<Vec<JsonValue>>,
    /// Always 0 for `select`.
    pub(crate) rows_affected: u64,
    /// The statement carried a `tx` and left the connection outside any transaction.
    pub(crate) transaction_ended: bool,
    /// Where the history stands after a statement on the writer; none inside a transaction, and
    /// for a file that keeps none.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) position: Option<Position>,
    /// Spent waiting for a connection: a reader from the pool, or the writer.
    pub(crate) waited_ms: f64,
    /// Spent in SQLite running the statement and reading its rows.
    pub(crate) ran_ms: f64,
    /// From the command's entry to its answer, the two above included; 0 off the command path.
    pub(crate) plugin_ms: f64,
}

impl Database {
    pub(crate) async fn open(
        id: String,
        path: &Path,
        config: DatabaseConfig,
        migrations: Option<&Migrations>,
        notify: Option<Notify>,
    ) -> Result<Self> {
        // The writer first: it creates the file and puts it in WAL mode, which a reader cannot.
        let mut writer = config.connect(path, false).await?;
        if let Some(migrations) = migrations {
            migrations.apply(&mut writer, &id).await?;
        }
        let teller = Teller::open(&mut writer, id.clone(), notify).await?;

        let mut readers = Vec::with_capacity(config.reader_count());
        for _ in 0..config.reader_count() {
            readers.push(config.connect(path, true).await?);
        }

        Ok(Self {
            id,
            path: path.to_path_buf(),
            config,
            writer: Arc::new(Mutex::new(Writer {
                connection: Some(writer),
            })),
            teller: Arc::new(teller),
            readers: Readers::new(readers),
            transactions: Mutex::new(HashMap::new()),
            live: std::sync::Mutex::new(HashSet::new()),
        })
    }

    /// `handle` may begin transactions until it is released or the database closes.
    pub(crate) fn attach(&self, handle: HandleId) {
        self.live
            .lock()
            .expect("no handle is attached while panicking")
            .insert(handle);
    }

    /// The resolved path, which identifies the database to the plugin.
    pub fn id(&self) -> &str {
        &self.id
    }

    /// The writer connection, held until the guard drops; every write and transaction waits.
    pub async fn lock(&self) -> Result<WriterGuard> {
        Ok(WriterGuard(self.hold_writer().await?))
    }

    /// Writes the database as it stands to `into`, a file that must not exist yet, through
    /// SQLite's `VACUUM INTO` on a reader, so writes go on meanwhile.
    pub async fn back_up(&self, into: impl AsRef<Path>) -> Result<()> {
        let into = into.as_ref();
        let target = into.to_str().ok_or_else(|| {
            std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                format!("{} is not valid text", into.display()),
            )
        })?;
        let mut reader = self.readers.acquire(&self.id).await?;
        sqlx::query("VACUUM INTO ?")
            .bind(target)
            .execute(&mut *reader)
            .await?;
        Ok(())
    }

    pub(crate) fn config(&self) -> &DatabaseConfig {
        &self.config
    }

    /// Runs one statement. Inside a transaction it takes the writer that transaction holds;
    /// outside one it runs on a reader when SQLite says the statement only reads.
    pub(crate) async fn run(
        &self,
        handle: HandleId,
        sql: &str,
        params: Vec<JsonValue>,
        tx: Option<TxId>,
    ) -> std::result::Result<Answer, Failure> {
        tracing::debug!(database = %self.id, handle, tx, sql, params = params.len(), "run");
        if sql.contains('\0') {
            return Err(Error::NulInStatement.into());
        }

        let Some(tx) = tx else {
            if !Self::needs_writer(sql) {
                let waiting = Instant::now();
                let mut reader = self.reader().await?;
                let waited = waiting.elapsed();
                if Self::reads_only(&mut reader, sql).await {
                    let running = Instant::now();
                    let answer = Self::run_prepared(&mut reader, sql, params).await?;
                    return Ok(Self::timed(answer, waited, running.elapsed()));
                }
            }

            let waiting = Instant::now();
            let mut writer = self.acquire_writer().await?;
            let waited = waiting.elapsed();
            let connection = writer.open(&self.id)?;
            let running = Instant::now();
            let mut result = Self::run_counted(connection, sql, params).await;
            let ran = running.elapsed();

            // A script may open a transaction and stop short of ending it; the writer is
            // never handed on inside one.
            if Self::ended(connection).await == Some(false) {
                let _ = sqlx::query("ROLLBACK").execute(&mut *connection).await;
                result = result.and(Err(Error::LeftOpen));
            }
            let position = self.teller.position(connection).await;
            return match result {
                Ok(answer) => Ok(Answer {
                    position,
                    ..Self::timed(answer, waited, ran)
                }),
                Err(error) => Err(Failure {
                    error,
                    transaction_ended: false,
                    position: position.map(Box::new),
                }),
            };
        };

        let pinned = self.pinned(handle, tx).await?;
        let waiting = Instant::now();
        let mut writer = pinned.writer.lock().await;
        let waited = waiting.elapsed();
        let connection = writer.open(&self.id)?;

        // Queued behind a statement that ended the transaction: run now, it would run outside it.
        if Self::ended(connection).await == Some(true) {
            drop(writer);
            self.forget(tx).await;
            return Err(Error::UnknownTransaction(tx).into());
        }

        let running = Instant::now();
        let result = Self::run_counted(connection, sql, params).await;
        let ran = running.elapsed();
        let ended = Self::ended(connection).await.unwrap_or(false);
        drop(writer);
        if ended {
            self.forget(tx).await;
        }

        match result {
            Ok(answer) => Ok(Answer {
                transaction_ended: ended,
                ..Self::timed(answer, waited, ran)
            }),
            Err(error) => Err(Failure {
                error,
                transaction_ended: ended,
                position: None,
            }),
        }
    }

    /// Takes the writer and keeps it until the transaction ends.
    pub(crate) async fn begin(&self, handle: HandleId) -> Result<TxId> {
        let mut writer = self.acquire_writer().await?;
        let step = match self.open_transaction(writer.open(&self.id)?).await {
            Ok(step) => step,
            Err(error) => {
                let _ = sqlx::query("ROLLBACK")
                    .execute(&mut *writer.open(&self.id)?)
                    .await;
                return Err(error);
            }
        };

        let tx = NEXT_TRANSACTION.fetch_add(1, Ordering::Relaxed);

        let mut transactions = self.transactions.lock().await;
        // Released, or the database closed, while this waited: nothing could end the transaction.
        let live = self
            .live
            .lock()
            .expect("no handle is attached while panicking")
            .contains(&handle);
        if !live {
            drop(transactions);
            let _ = sqlx::query("ROLLBACK")
                .execute(&mut *writer.open(&self.id)?)
                .await;
            return Err(Error::UnknownHandle(handle));
        }

        tracing::debug!(database = %self.id, handle, tx, "begin");
        transactions.insert(
            tx,
            Arc::new(Pinned {
                handle,
                step,
                writer: Mutex::new(writer),
            }),
        );
        Ok(tx)
    }

    /// Answers the step it makes.
    async fn open_transaction(&self, connection: &mut SqliteConnection) -> Result<Option<i64>> {
        (&mut *connection)
            .execute(raw_sql(Hold::Write.begin()))
            .await?;
        if !self.teller.keeps_history {
            return Ok(None);
        }
        Steps(connection).open().await.map(Some)
    }

    /// The step the transaction makes, for the app to name it by.
    pub(crate) async fn step_of(&self, handle: HandleId, tx: TxId) -> Result<Option<i64>> {
        Ok(self.pinned(handle, tx).await?.step)
    }

    /// Where the history stands after it.
    pub(crate) async fn commit(&self, handle: HandleId, tx: TxId) -> Result<Option<Position>> {
        tracing::debug!(database = %self.id, handle, tx, "commit");
        let pinned = self.take(handle, tx).await?;
        Self::finish(&pinned, "COMMIT", &self.id).await?;
        let mut writer = pinned.writer.lock().await;
        Ok(match writer.connection.as_mut() {
            Some(connection) => self.teller.position(connection).await,
            None => None,
        })
    }

    pub(crate) async fn rollback(&self, handle: HandleId, tx: TxId) -> Result<()> {
        tracing::debug!(database = %self.id, handle, tx, "rollback");
        let pinned = self.take(handle, tx).await?;
        Self::finish(&pinned, "ROLLBACK", &self.id).await
    }

    /// Rolls back every transaction `handle` left open; reports how many.
    pub(crate) async fn release_handle(&self, handle: HandleId) -> usize {
        let left: Vec<Arc<Pinned>> = {
            let mut transactions = self.transactions.lock().await;
            self.live
                .lock()
                .expect("no handle is attached while panicking")
                .remove(&handle);
            let ids: Vec<TxId> = transactions
                .iter()
                .filter(|(_, pinned)| pinned.handle == handle)
                .map(|(tx, _)| *tx)
                .collect();
            ids.iter()
                .filter_map(|tx| transactions.remove(tx))
                .collect()
        };

        for pinned in &left {
            if let Err(error) = Self::finish(pinned, "ROLLBACK", &self.id).await {
                tracing::error!(database = %self.id, handle, %error, "rolling back a transaction its handle left open failed");
            }
        }
        left.len()
    }

    pub(crate) async fn close(&self) -> Result<()> {
        let open: Vec<Arc<Pinned>> = {
            let mut transactions = self.transactions.lock().await;
            self.live
                .lock()
                .expect("no handle is attached while panicking")
                .clear();
            transactions.drain().map(|(_, pinned)| pinned).collect()
        };
        for pinned in open {
            if let Err(error) = Self::finish(&pinned, "ROLLBACK", &self.id).await {
                tracing::error!(database = %self.id, %error, "rolling back before closing failed");
            }
        }

        // The writer last: only a writing connection closed alone moves the WAL into the file.
        self.readers.close().await;
        if let Some(connection) = self.writer.lock().await.connection.take() {
            connection.close().await?;
        }
        Ok(())
    }

    /// Runs the statement that ends a transaction. A COMMIT that fails is followed
    /// by a ROLLBACK, so the writer is never handed on inside a transaction.
    async fn finish(pinned: &Pinned, sql: &str, id: &str) -> Result<()> {
        let mut writer = pinned.writer.lock().await;
        let connection = writer.open(id)?;

        let result = sqlx::query(sql).execute(&mut *connection).await;
        if result.is_err() && Self::ended(connection).await != Some(true) {
            let _ = sqlx::query("ROLLBACK").execute(&mut *connection).await;
        }
        result?;
        Ok(())
    }

    /// A reader at one moment of the file until it drops. SQLite prepares a statement again when
    /// the schema changed under it, while sqlx keeps the columns it was first prepared with.
    pub(crate) async fn reader(&self) -> Result<Reader<'_>> {
        let mut reader = self.readers.acquire(&self.id).await?;
        SqliteTransactionManager::begin(&mut reader, None).await?;
        sqlx::query(SEE_SCHEMA).execute(&mut *reader).await?;
        Ok(reader)
    }

    pub(crate) async fn acquire_writer(&self) -> Result<OwnedMutexGuard<Writer>> {
        let wait = self.config.writer_wait_duration();
        let mut writer = timeout(wait, self.writer.clone().lock_owned())
            .await
            .map_err(|_| Error::WriterBusy {
                database: self.id.clone(),
                waited_ms: wait.as_millis() as u64,
            })?;

        let connection = writer.open(&self.id)?;
        let seen = sqlx::query(SEE_SCHEMA).execute(&mut *connection).await;
        if let Err(sqlx::Error::WorkerCrashed) = seen {
            tracing::error!(database = %self.id, "the writer connection crashed and is opened again");
            *connection = self.open_writer().await?;
        }
        self.teller.begin(connection).await?;
        Ok(writer)
    }

    /// In place of one whose worker panicked in sqlx, on which nothing runs any more.
    async fn open_writer(&self) -> Result<SqliteConnection> {
        let mut writer = self.config.connect(&self.path, false).await?;
        self.teller.prepare(&mut writer).await?;
        Ok(writer)
    }

    /// The writer for Rust code, whose writes the open pages are told of.
    pub(crate) async fn hold_writer(&self) -> Result<HeldWriter> {
        let writer = self.acquire_writer().await?;
        let has_pages = !self
            .live
            .lock()
            .expect("no handle is attached while panicking")
            .is_empty();
        let mut held = HeldWriter::new(writer, self.teller.clone());
        if has_pages {
            held.listen().await;
        }
        Ok(held)
    }

    pub(crate) fn teller(&self) -> &Teller {
        &self.teller
    }

    pub(crate) async fn pinned(&self, handle: HandleId, tx: TxId) -> Result<Arc<Pinned>> {
        match self.transactions.lock().await.get(&tx) {
            Some(pinned) if pinned.handle == handle => Ok(pinned.clone()),
            _ => Err(Error::UnknownTransaction(tx)),
        }
    }

    async fn take(&self, handle: HandleId, tx: TxId) -> Result<Arc<Pinned>> {
        let mut transactions = self.transactions.lock().await;
        match transactions.get(&tx) {
            Some(pinned) if pinned.handle == handle => Ok(transactions
                .remove(&tx)
                .expect("the transaction was found just above")),
            _ => Err(Error::UnknownTransaction(tx)),
        }
    }

    /// The writer is released once the last statement holding the transaction lets go.
    async fn forget(&self, tx: TxId) {
        self.transactions.lock().await.remove(&tx);
    }

    fn timed(answer: Answer, waited: Duration, ran: Duration) -> Answer {
        Answer {
            waited_ms: waited.as_secs_f64() * 1000.0,
            ran_ms: ran.as_secs_f64() * 1000.0,
            ..answer
        }
    }

    async fn run_prepared(
        connection: &mut SqliteConnection,
        sql: &str,
        params: Vec<JsonValue>,
    ) -> Result<Answer> {
        let statement = (&mut *connection).prepare(sql).await?;

        let placeholders = match statement.parameters() {
            Some(Either::Left(types)) => types.len(),
            Some(Either::Right(count)) => count,
            None => 0,
        };
        if placeholders != params.len() {
            return Err(Error::ParamCount {
                placeholders,
                params: params.len(),
            });
        }
        for (place, placeholder) in Placeholders::of(sql) {
            if !placeholder.is_bindable() {
                return Err(Error::PlaceholderName(sql[place].to_owned()));
            }
        }

        let columns = statement
            .columns()
            .iter()
            .map(|column| column.name().to_owned())
            .collect();

        let text = numbered(sql);
        let mut query = sqlx::query(&text);
        for (index, param) in params.into_iter().enumerate() {
            query = value::bind(query, index + 1, param)?;
        }

        let rows = query
            .fetch_all(&mut *connection)
            .await?
            .iter()
            .map(|row| {
                (0..row.len())
                    .map(|index| value::to_json(row.try_get_raw(index)?))
                    .collect::<Result<Vec<_>>>()
            })
            .collect::<Result<Vec<_>>>()?;

        Ok(Answer {
            columns,
            rows,
            rows_affected: 0,
            transaction_ended: false,
            position: None,
            waited_ms: 0.0,
            ran_ms: 0.0,
            plugin_ms: 0.0,
        })
    }

    /// On the writer, a statement that returns rows runs inside a `Hold`.
    async fn run_on_writer(
        connection: &mut SqliteConnection,
        statement: &Inspected,
        sql: &str,
        params: Vec<JsonValue>,
    ) -> Result<Answer> {
        // A PRAGMA may refuse to run inside a transaction, as `journal_mode` does.
        let pragma = Self::first_word(sql)
            .get(..6)
            .is_some_and(|word| word.eq_ignore_ascii_case("PRAGMA"));
        let hold = match statement {
            _ if pragma || !statement.returns_rows => None,
            Inspected {
                readonly: false, ..
            } if statement.is_outside => Some(Hold::Write),
            Inspected {
                readonly: false, ..
            } => Some(Hold::Savepoint),
            _ => (statement.is_outside && statement.alone).then_some(Hold::Read),
        };
        let Some(hold) = hold else {
            return Self::run_prepared(connection, sql, params).await;
        };

        (&mut *connection).execute(raw_sql(hold.begin())).await?;
        match Self::run_prepared(connection, sql, params).await {
            Ok(answer) => {
                // Outside a transaction this is the commit, where a deferred constraint fails.
                (&mut *connection).execute(raw_sql(hold.keep())).await?;
                Ok(answer)
            }
            Err(error) => {
                // It may fail harmlessly: a statement that ended the transaction left nothing to undo.
                let _ = (&mut *connection).execute(raw_sql(hold.undo())).await;
                Err(error)
            }
        }
    }

    /// Several statements in one string, run in order, answering no rows: each statement's
    /// rows would need its own columns. Preparing the string whole would refuse a statement
    /// that depends on an earlier one, as an INSERT into a table just created does.
    async fn run_script(connection: &mut SqliteConnection, sql: &str) -> Result<Answer> {
        // Checked in the text, before anything runs: a statement that cannot be prepared
        // ahead would otherwise bind NULL.
        if Placeholders::of(sql).next().is_some() {
            return Err(Error::ScriptPlaceholder);
        }

        (&mut *connection).execute(raw_sql(sql)).await?;
        Ok(Answer {
            columns: Vec::new(),
            rows: Vec::new(),
            rows_affected: 0,
            transaction_ended: false,
            position: None,
            waited_ms: 0.0,
            ran_ms: 0.0,
            plugin_ms: 0.0,
        })
    }

    /// The statement, then what it changed, asked of the same connection before anything else runs on it.
    /// `changes()` still holds the last INSERT, UPDATE or DELETE's count after any other statement,
    /// so it is taken only when `total_changes()` moved.
    async fn run_counted(
        connection: &mut SqliteConnection,
        sql: &str,
        params: Vec<JsonValue>,
    ) -> Result<Answer> {
        let (before,): (i64,) = sqlx::query_as("SELECT total_changes()")
            .fetch_one(&mut *connection)
            .await?;

        // One statement answers its rows; a script of several answers none.
        let statement = Self::inspect(connection, sql).await?;
        let answer = if params.is_empty() && !statement.alone {
            Self::run_script(connection, sql).await?
        } else {
            Self::run_on_writer(connection, &statement, sql, params).await?
        };

        let (changes, after): (i64, i64) = sqlx::query_as("SELECT changes(), total_changes()")
            .fetch_one(&mut *connection)
            .await?;
        let rows_affected = if after == before { 0 } else { changes.max(0) };

        Ok(Answer {
            rows_affected: rows_affected as u64,
            ..answer
        })
    }

    /// Whether the statement belongs on the writer whatever `sqlite3_stmt_readonly` would say.
    /// The first group of keywords the flag answers wrongly: they change connection or
    /// transaction state without writing pages. The second plainly writes and is taken at its
    /// word, so an ordinary write never waits for a reader before waiting for the writer.
    pub(crate) fn needs_writer(sql: &str) -> bool {
        const WRITER_FIRST_WORDS: &[&str] = &[
            "PRAGMA",
            "ATTACH",
            "DETACH",
            "BEGIN",
            "COMMIT",
            "END",
            "ROLLBACK",
            "SAVEPOINT",
            "RELEASE",
            "INSERT",
            "UPDATE",
            "DELETE",
            "REPLACE",
            "CREATE",
            "DROP",
            "ALTER",
            "VACUUM",
            "ANALYZE",
            "REINDEX",
        ];

        let word: String = Self::first_word(sql)
            .chars()
            .take_while(char::is_ascii_alphabetic)
            .collect();
        WRITER_FIRST_WORDS
            .iter()
            .any(|keyword| word.eq_ignore_ascii_case(keyword))
    }

    /// Past what SQLite skips before a statement, so a keyword cannot hide behind it: whitespace,
    /// comments, semicolons and byte order marks.
    fn first_word(sql: &str) -> &str {
        let mut rest = sql;
        loop {
            rest = rest.trim_start_matches(|character: char| {
                character.is_whitespace() || matches!(character, ';' | '\u{feff}')
            });
            rest = if let Some(after) = rest.strip_prefix("--") {
                after.find('\n').map_or("", |at| &after[at + 1..])
            } else if let Some(after) = rest.strip_prefix("/*") {
                after.find("*/").map_or("", |at| &after[at + 2..])
            } else {
                return rest;
            };
        }
    }

    /// Whether SQLite will only read, asked of the connection the statement would run on.
    /// False when it cannot be prepared there, and false for a script: the flag describes
    /// the first statement only.
    async fn reads_only(connection: &mut SqliteConnection, sql: &str) -> bool {
        Self::inspect(connection, sql)
            .await
            .is_ok_and(|statement| statement.alone && statement.readonly)
    }

    /// The first statement of `sql`, prepared on `connection` without running it.
    async fn inspect(connection: &mut SqliteConnection, sql: &str) -> Result<Inspected> {
        // SQLite refuses a text long before it is this long.
        let length = i32::try_from(sql.len()).unwrap_or(i32::MAX);
        let mut handle = connection.lock_handle().await?;

        // SAFETY: the handle is locked, so the connection's worker is not using it meanwhile, and
        // SQLite reads the `length` bytes it is given and leaves `tail` among them.
        unsafe {
            let database = handle.as_raw_handle().as_ptr();
            let mut statement = std::ptr::null_mut();
            let mut tail = std::ptr::null();
            let code = libsqlite3_sys::sqlite3_prepare_v2(
                database,
                sql.as_ptr().cast(),
                length,
                &mut statement,
                &mut tail,
            );
            if code != libsqlite3_sys::SQLITE_OK {
                let reason = handle.last_error().expect("SQLite refused the statement");
                return Err(sqlx::Error::from(reason).into());
            }

            // Of a text that holds no statement `statement` is null, which these take.
            let readonly = libsqlite3_sys::sqlite3_stmt_readonly(statement) != 0;
            let returns_rows = libsqlite3_sys::sqlite3_column_count(statement) > 0;
            libsqlite3_sys::sqlite3_finalize(statement);
            let past = tail.cast::<u8>().offset_from_unsigned(sql.as_ptr());
            Ok(Inspected {
                alone: Self::first_word(&sql[past..]).is_empty(),
                readonly,
                returns_rows,
                is_outside: libsqlite3_sys::sqlite3_get_autocommit(database) != 0,
            })
        }
    }

    /// Whether the connection is outside any transaction; None when that cannot be asked.
    pub(crate) async fn ended(connection: &mut SqliteConnection) -> Option<bool> {
        let mut handle = connection.lock_handle().await.ok()?;
        // SAFETY: the handle is locked, so the connection's worker is not using it meanwhile.
        let autocommit =
            unsafe { libsqlite3_sys::sqlite3_get_autocommit(handle.as_raw_handle().as_ptr()) };
        Some(autocommit != 0)
    }
}

/// What SQLite says of a statement it has prepared but not run.
struct Inspected {
    /// Nothing but whitespace follows it: not a script.
    alone: bool,
    readonly: bool,
    returns_rows: bool,
    /// The connection is outside any transaction.
    is_outside: bool,
}

impl Writer {
    pub(crate) fn open(&mut self, id: &str) -> Result<&mut SqliteConnection> {
        self.connection
            .as_mut()
            .ok_or_else(|| Error::Closed(id.to_owned()))
    }
}

/// The read-only connections, lent to one statement at a time each.
struct Readers {
    count: u32,
    idle: std::sync::Mutex<Vec<SqliteConnection>>,
    permits: Semaphore,
}

impl Readers {
    fn new(connections: Vec<SqliteConnection>) -> Self {
        Self {
            count: u32::try_from(connections.len()).expect("the config counts readers in a u32"),
            permits: Semaphore::new(connections.len()),
            idle: std::sync::Mutex::new(connections),
        }
    }

    async fn acquire(&self, id: &str) -> Result<Reader<'_>> {
        let permit = self
            .permits
            .acquire()
            .await
            .map_err(|_| Error::Closed(id.to_owned()))?;
        let connection = self
            .idle
            .lock()
            .expect("no reader is returned while panicking")
            .pop()
            // A close between the permit and here has taken the connections.
            .ok_or_else(|| Error::Closed(id.to_owned()))?;

        Ok(Reader {
            readers: self,
            connection: Some(connection),
            _permit: permit,
        })
    }

    /// Waits a moment for the readers still out; one out longer is dropped when it comes back.
    async fn close(&self) {
        let _all = timeout(CLOSING_READS_WAIT, self.permits.acquire_many(self.count)).await;
        self.permits.close();
        let idle: Vec<SqliteConnection> = self
            .idle
            .lock()
            .expect("no reader is returned while panicking")
            .drain(..)
            .collect();
        for connection in idle {
            let _ = connection.close().await;
        }
    }
}

pub(crate) struct Reader<'a> {
    readers: &'a Readers,
    connection: Option<SqliteConnection>,
    _permit: SemaphorePermit<'a>,
}

impl Drop for Reader<'_> {
    fn drop(&mut self) {
        if self.readers.permits.is_closed() {
            return;
        }
        if let (Some(mut connection), Ok(mut idle)) =
            (self.connection.take(), self.readers.idle.lock())
        {
            // Sent without waiting: whatever the connection is asked next comes after it.
            SqliteTransactionManager::start_rollback(&mut connection);
            idle.push(connection);
        }
    }
}

impl Deref for Reader<'_> {
    type Target = SqliteConnection;

    fn deref(&self) -> &SqliteConnection {
        self.connection
            .as_ref()
            .expect("a reader holds its connection until it drops")
    }
}

impl DerefMut for Reader<'_> {
    fn deref_mut(&mut self) -> &mut SqliteConnection {
        self.connection
            .as_mut()
            .expect("a reader holds its connection until it drops")
    }
}

/// Exclusive use of the writer connection; every write and transaction waits until it drops. What
/// it wrote is one step of the history, and a transaction it leaves open is rolled back.
pub struct WriterGuard(HeldWriter);

impl Deref for WriterGuard {
    type Target = SqliteConnection;

    fn deref(&self) -> &SqliteConnection {
        self.0
            .connection()
            .expect("a guard is only made for an open connection")
    }
}

impl DerefMut for WriterGuard {
    fn deref_mut(&mut self) -> &mut SqliteConnection {
        self.0
            .connection_mut()
            .expect("a guard is only made for an open connection")
    }
}
