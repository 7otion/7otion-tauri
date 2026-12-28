use std::path::Path;
use std::time::Duration;

use serde::Deserialize;
use sqlx::sqlite::{SqliteConnectOptions, SqliteConnection};
use sqlx::{ConnectOptions, Executor};

use crate::error::{Error, Result};
use crate::key::Key;

const DEFAULT_PRAGMAS: &[(&str, &str)] = &[
    ("busy_timeout", "5000"),
    ("journal_mode", "WAL"),
    ("foreign_keys", "ON"),
    ("synchronous", "NORMAL"),
    ("temp_store", "MEMORY"),
    // In KiB where it is negative: 64 MB.
    ("cache_size", "-65536"),
];

/// Pragmas that change the file, which a read-only connection cannot.
const WRITER_ONLY_PRAGMAS: &[&str] = &[
    "journal_mode",
    "auto_vacuum",
    "user_version",
    "application_id",
];

const DEFAULT_WRITER_WAIT: Duration = Duration::from_secs(10);
const DEFAULT_READERS: u32 = 4;

/// How a database is opened. Loading an open database with a different config is refused.
#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct DatabaseConfig {
    /// Needs the `encryption` feature.
    pub key: Option<Key>,
    /// Run in order after the defaults; one naming a default replaces it.
    pub pragmas: Vec<(String, String)>,
    /// How long a write waits for the writer connection. Defaults to 10000.
    pub writer_wait_ms: Option<u64>,
    /// Read-only connections kept for reads outside a transaction. Defaults to 4.
    pub readers: Option<u32>,
}

impl DatabaseConfig {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn key(mut self, key: impl Into<Key>) -> Self {
        self.key = Some(key.into());
        self
    }

    pub fn pragma(mut self, name: impl Into<String>, value: impl Into<String>) -> Self {
        self.pragmas.push((name.into(), value.into()));
        self
    }

    pub fn writer_wait(mut self, wait: Duration) -> Self {
        self.writer_wait_ms = Some(wait.as_millis() as u64);
        self
    }

    pub fn readers(mut self, readers: u32) -> Self {
        self.readers = Some(readers);
        self
    }

    pub(crate) fn writer_wait_duration(&self) -> Duration {
        self.writer_wait_ms
            .map_or(DEFAULT_WRITER_WAIT, Duration::from_millis)
    }

    /// Never fewer than one.
    pub(crate) fn reader_count(&self) -> usize {
        self.readers.unwrap_or(DEFAULT_READERS).max(1) as usize
    }

    /// Whether the two open a database the same way, defaults filled in.
    pub(crate) fn opens_like(&self, other: &Self) -> bool {
        self.key == other.key
            && self.writer_wait_duration() == other.writer_wait_duration()
            && self.reader_count() == other.reader_count()
            && self.effective_pragmas() == other.effective_pragmas()
    }

    /// The defaults with the given pragmas applied over them, names compared without case.
    fn effective_pragmas(&self) -> Vec<(String, String)> {
        let mut effective: Vec<(String, String)> = Vec::new();
        let defaults = DEFAULT_PRAGMAS
            .iter()
            .map(|(name, value)| ((*name).to_owned(), (*value).to_owned()));
        for (name, value) in defaults.chain(self.pragmas.iter().cloned()) {
            let name = name.to_ascii_lowercase();
            match effective.iter_mut().find(|(held, _)| *held == name) {
                Some(slot) => slot.1 = value,
                None => effective.push((name, value)),
            }
        }
        effective
    }

    /// A connection to `path`, given the key, if there is one, and then the pragmas.
    pub(crate) async fn connect(&self, path: &Path, read_only: bool) -> Result<SqliteConnection> {
        let pragmas = self.pragma_script(read_only)?;
        let mut options = SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(!read_only)
            .read_only(read_only)
            // sqlx has it wait five seconds for another process until `busy_timeout` is set.
            // sqlx keeps a cached statement's columns from its first preparation; after a schema
            // change SQLite re-prepares it with other columns, and sqlx panics reading its rows.
            .statement_cache_capacity(0);
        if self.key.is_some() {
            options = options.disable_statement_logging();
        }

        let mut connection = options.connect().await?;
        if let Some(key) = &self.key {
            Self::give_key(key, &mut connection).await?;
        }
        (&mut connection).execute(sqlx::raw_sql(&pragmas)).await?;
        Ok(connection)
    }

    /// The statements that set the pragmas, those the file's form depends on first.
    fn pragma_script(&self, read_only: bool) -> Result<String> {
        let mut pragmas = self.effective_pragmas();
        pragmas.sort_by_key(|(name, _)| !Self::shapes_file(name));

        let mut script = String::new();
        for (name, value) in pragmas {
            Self::validate_pragma(&name)?;
            if !(read_only && WRITER_ONLY_PRAGMAS.contains(&name.as_str())) {
                script.push_str(&format!("PRAGMA {name} = {value}; "));
            }
        }
        Ok(script)
    }

    /// Whether the pragma `name` counts only before anything is read or `journal_mode` is set.
    fn shapes_file(name: &str) -> bool {
        name.starts_with("cipher_")
            || matches!(
                name,
                "kdf_iter" | "page_size" | "locking_mode" | "auto_vacuum"
            )
    }

    fn validate_pragma(name: &str) -> Result<()> {
        let mut chars = name.chars();
        let valid = chars
            .next()
            .is_some_and(|first| first.is_ascii_alphabetic() || first == '_')
            && chars.all(|c| c.is_ascii_alphanumeric() || c == '_');

        if !valid {
            return Err(Error::InvalidPragma(name.to_owned()));
        }
        if name.eq_ignore_ascii_case("key") || name.eq_ignore_ascii_case("rekey") {
            return Err(Error::KeyAsPragma(name.to_owned()));
        }
        Ok(())
    }

    #[cfg(feature = "encryption")]
    async fn give_key(key: &Key, connection: &mut SqliteConnection) -> Result<()> {
        key.give_to(connection).await
    }

    #[cfg(not(feature = "encryption"))]
    async fn give_key(_key: &Key, _connection: &mut SqliteConnection) -> Result<()> {
        Err(Error::EncryptionDisabled)
    }
}
