use sqlx::Executor;
use sqlx::sqlite::SqliteConnection;

use crate::error::{Error, Result};
use crate::history::{self, Carried, Rewrite, Steps};
use crate::translate::{self, Translated};

use super::statement::Statement;
use super::table::{Index, Table};
use super::{Migrations, Planned};

const LEDGER: &str = "CREATE TABLE \"migrations\" (
    \"name\" TEXT NOT NULL,
    \"applied_at\" INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY (\"name\")
) STRICT";

/// A column as `PRAGMA table_xinfo` reports it: name, type, not null, default, key position.
type Reported = (String, String, bool, Option<String>, i64, i64);

impl Migrations {
    /// Runs what the file has not run, then checks the file holds the schema they make.
    /// On the writer connection, before any handle can reach the file.
    pub(crate) async fn apply(
        &self,
        connection: &mut SqliteConnection,
        database: &str,
    ) -> Result<()> {
        let applied = Self::applied(connection).await?.unwrap_or_default();
        self.check_applied(&applied, database)?;

        if applied.len() < self.planned.len() {
            if self.layout.has_history_tables {
                Steps(connection).see_replaced().await?;
            }
            // A rebuild drops a table others reference; the keys are checked before commit.
            let enforced: bool = sqlx::query_scalar("PRAGMA foreign_keys")
                .fetch_one(&mut *connection)
                .await?;
            if enforced {
                (&mut *connection)
                    .execute(sqlx::raw_sql("PRAGMA foreign_keys = OFF"))
                    .await?;
            }
            let ran = self.run(connection, database).await;
            if ran.is_err() {
                let _ = (&mut *connection).execute(sqlx::raw_sql("ROLLBACK")).await;
            }
            if enforced {
                (&mut *connection)
                    .execute(sqlx::raw_sql("PRAGMA foreign_keys = ON"))
                    .await?;
            }
            return ran;
        }
        self.matches(connection, database).await
    }

    /// Checks that the file holds what the migrations make, and nothing else.
    async fn matches(&self, connection: &mut SqliteConnection, database: &str) -> Result<()> {
        self.verify(connection, database).await?;
        self.verify_triggers(connection, database).await?;
        self.verify_views(connection, database).await
    }

    /// Without the crate's own triggers as it made them, a recorded table has changes no step
    /// holds, and translations are not what their rows say.
    async fn verify_triggers(
        &self,
        connection: &mut SqliteConnection,
        database: &str,
    ) -> Result<()> {
        let mut held: Vec<(String, String)> = sqlx::query_as(
            "SELECT name, sql FROM sqlite_schema
             WHERE type = 'trigger'
               AND (substr(name, 1, length(?1)) = ?1 OR substr(name, 1, length(?2)) = ?2)",
        )
        .bind(history::PREFIX)
        .bind(translate::PREFIX)
        .fetch_all(&mut *connection)
        .await?;
        let tables = self.layout.tables.values();
        let translated = tables.clone().filter_map(Translated::of);
        let mut wanted: Vec<(String, String)> = tables
            .flat_map(Table::triggers)
            .chain(translated.flat_map(|translated| translated.triggers()))
            .collect();
        held.sort();
        wanted.sort();
        if held == wanted {
            return Ok(());
        }
        let changed = held
            .iter()
            .find(|trigger| !wanted.contains(trigger))
            .or_else(|| wanted.iter().find(|trigger| !held.contains(trigger)));
        let (name, _) = changed.expect("two lists of different triggers differ in one");
        Err(Error::SchemaDrift {
            database: database.to_owned(),
            difference: format!("trigger {name}, one of the crate's own, was changed by hand"),
        })
    }

    /// The migrations the file has run, in order; None for a file that keeps no record of any.
    async fn applied(connection: &mut SqliteConnection) -> Result<Option<Vec<String>>> {
        let recorded: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'migrations')",
        )
        .fetch_one(&mut *connection)
        .await?;
        if !recorded {
            return Ok(None);
        }
        let applied = sqlx::query_scalar("SELECT name FROM migrations ORDER BY rowid")
            .fetch_all(&mut *connection)
            .await?;
        Ok(Some(applied))
    }

    fn check_applied(&self, applied: &[String], database: &str) -> Result<()> {
        for (at, name) in applied.iter().enumerate() {
            match self.planned.iter().position(|planned| planned.name == name) {
                None => {
                    return Err(Error::UnknownMigration {
                        database: database.to_owned(),
                        migration: name.clone(),
                    });
                }
                Some(position) if position != at => {
                    return Err(Error::MigrationOrder {
                        database: database.to_owned(),
                        pending: self.planned[at].name.to_owned(),
                        applied: name.clone(),
                    });
                }
                Some(_) => {}
            }
        }
        Ok(())
    }

    async fn run(&self, connection: &mut SqliteConnection, database: &str) -> Result<()> {
        (&mut *connection)
            .execute(sqlx::raw_sql("BEGIN IMMEDIATE"))
            .await?;
        // Read again under the lock: another process may have migrated the file while this waited.
        let recorded = Self::applied(connection).await?;
        if recorded.is_none() {
            (&mut *connection).execute(sqlx::raw_sql(LEDGER)).await?;
        }
        let applied = recorded.unwrap_or_default();
        self.check_applied(&applied, database)?;

        let mut carried = Carried::default();
        for migration in &self.planned[applied.len()..] {
            carried.begin(connection).await?;
            Self::migrate(connection, migration, database).await?;
            carried
                .past(connection, &migration.converted, &migration.retyped)
                .await?;
            sqlx::query("INSERT INTO migrations (name) VALUES (?)")
                .bind(migration.name)
                .execute(&mut *connection)
                .await?;
            tracing::info!(database, migration = migration.name, "migrated");
        }

        for table in self
            .layout
            .tables
            .values()
            .filter(|table| table.is_recorded)
        {
            for column in table.columns.iter().filter(|column| !column.nullable) {
                carried
                    .require(connection, &table.name, &column.name, column.fills_itself())
                    .await?;
            }
        }
        carried.settle(connection, database).await?;
        self.read_views(connection, database).await?;

        let broken: Option<(String, String)> =
            sqlx::query_as("SELECT \"table\", parent FROM pragma_foreign_key_check LIMIT 1")
                .fetch_optional(&mut *connection)
                .await?;
        if let Some((table, parent)) = broken {
            return Err(Error::ForeignKeyCheck {
                database: database.to_owned(),
                table,
                parent,
            });
        }

        // Before the commit, so a file that is not the app's is left without its tables.
        self.matches(connection, database).await?;
        (&mut *connection).execute(sqlx::raw_sql("COMMIT")).await?;
        Ok(())
    }

    async fn migrate(
        connection: &mut SqliteConnection,
        migration: &Planned,
        database: &str,
    ) -> Result<()> {
        for statement in &migration.statements {
            match statement {
                Statement::Sql(sql) => {
                    (&mut *connection)
                        .execute(sqlx::raw_sql(sql))
                        .await
                        .map_err(|source| Error::Migration {
                            database: database.to_owned(),
                            migration: migration.name.to_owned(),
                            source,
                        })?;
                }
                Statement::Convert { table, convert } => {
                    Rewrite::convert(connection, table, *convert).await?;
                }
            }
        }
        Ok(())
    }

    async fn read_views(&self, connection: &mut SqliteConnection, database: &str) -> Result<()> {
        for view in &self.layout.views {
            let sql = format!("SELECT * FROM {} LIMIT 0", super::quote(&view.name));
            (&mut *connection)
                .execute(sqlx::raw_sql(&sql))
                .await
                .map_err(|source| Error::BrokenView {
                    database: database.to_owned(),
                    view: view.name.clone(),
                    source,
                })?;
        }
        Ok(())
    }

    async fn verify_views(&self, connection: &mut SqliteConnection, database: &str) -> Result<()> {
        let mut held: Vec<(String, String)> =
            sqlx::query_as("SELECT name, sql FROM sqlite_schema WHERE type = 'view'")
                .fetch_all(&mut *connection)
                .await?;
        let mut wanted: Vec<(String, String)> = self
            .layout
            .views
            .iter()
            .map(|view| (view.name.clone(), view.create_sql()))
            .collect();
        held.sort();
        wanted.sort();
        if held != wanted {
            let names = |views: &[(String, String)]| {
                views
                    .iter()
                    .map(|(name, _)| name.as_str())
                    .collect::<Vec<_>>()
                    .join(", ")
            };
            let difference = if names(&held) == names(&wanted) {
                let (name, _) = held
                    .iter()
                    .zip(&wanted)
                    .find(|(held, wanted)| held != wanted)
                    .map(|(held, _)| held)
                    .expect("two lists that differ differ somewhere");
                format!("view {name} was changed by hand")
            } else {
                format!(
                    "the file has views [{}], the migrations [{}]",
                    names(&held),
                    names(&wanted)
                )
            };
            return Err(Error::SchemaDrift {
                database: database.to_owned(),
                difference,
            });
        }
        self.read_views(connection, database).await
    }

    /// The file's tables, columns, indexes and foreign keys, against what the migrations made.
    async fn verify(&self, connection: &mut SqliteConnection, database: &str) -> Result<()> {
        let drift = |difference: String| Error::SchemaDrift {
            database: database.to_owned(),
            difference,
        };

        let held: Vec<(String, bool, bool)> = sqlx::query_as(
            "SELECT name, strict, NOT wr FROM pragma_table_list
             WHERE schema = 'main' AND type = 'table'
               AND substr(name, 1, 7) <> 'sqlite_' AND substr(name, 1, 9) <> '_history_'
               AND name <> 'migrations'",
        )
        .fetch_all(&mut *connection)
        .await?;
        for (name, strict, has_rowid) in &held {
            let Some(table) = self.layout.tables.get(name) else {
                return Err(drift(format!(
                    "table {name} is in the file but no migration made it"
                )));
            };
            if !strict {
                return Err(drift(format!("table {name} is not STRICT")));
            }
            if *has_rowid != table.has_rowid {
                return Err(drift(format!(
                    "table {name} was made again with WITHOUT ROWID added or left out"
                )));
            }
        }
        if let Some(missing) = self
            .layout
            .tables
            .keys()
            .find(|name| !held.iter().any(|(held, ..)| held == *name))
        {
            return Err(drift(format!("table {missing} is missing from the file")));
        }

        for table in self.layout.tables.values() {
            let columns: Vec<Reported> = sqlx::query_as(
                "SELECT name, type, \"notnull\", dflt_value, pk, hidden FROM pragma_table_xinfo(?)
                 WHERE hidden IN (0, 2, 3) ORDER BY cid",
            )
            .bind(&table.name)
            .fetch_all(&mut *connection)
            .await?;
            let expected = Self::columns(table);
            if columns != expected {
                return Err(drift(Self::column_difference(table, &columns, &expected)));
            }

            let listed: Vec<(String, bool)> = sqlx::query_as(
                "SELECT name, \"unique\" FROM pragma_index_list(?) WHERE origin = 'c'",
            )
            .bind(&table.name)
            .fetch_all(&mut *connection)
            .await?;
            let mut indexes = Vec::with_capacity(listed.len());
            for (name, unique) in listed {
                let columns: Vec<String> =
                    sqlx::query_scalar("SELECT name FROM pragma_index_info(?) ORDER BY seqno")
                        .bind(&name)
                        .fetch_all(&mut *connection)
                        .await?;
                indexes.push(Index {
                    name,
                    columns,
                    unique,
                });
            }
            let mut wanted = table.indexes();
            indexes.sort();
            wanted.sort();
            if indexes != wanted {
                return Err(drift(format!(
                    "table {}: the file has indexes {}, the migrations {}",
                    table.name,
                    Self::index_names(&indexes),
                    Self::index_names(&wanted)
                )));
            }

            let mut keys: Vec<(String, String, String)> = sqlx::query_as(
                "SELECT \"from\", \"table\", \"to\" FROM pragma_foreign_key_list(?)",
            )
            .bind(&table.name)
            .fetch_all(&mut *connection)
            .await?;
            let mut wanted: Vec<(String, String, String)> = table
                .columns
                .iter()
                .filter_map(|column| {
                    let key = table.referenced_key(column, &self.layout.tables)?;
                    Some((
                        column.name.clone(),
                        column.references.clone()?,
                        key.to_owned(),
                    ))
                })
                .collect();
            keys.sort();
            wanted.sort();
            if keys != wanted {
                return Err(drift(format!(
                    "table {}: the file's foreign keys are {keys:?}, the migrations' {wanted:?}",
                    table.name
                )));
            }
        }
        Ok(())
    }

    fn columns(table: &Table) -> Vec<Reported> {
        table
            .columns
            .iter()
            .map(|column| {
                let key = table
                    .primary
                    .iter()
                    .position(|key| key == &column.name)
                    .map_or(0, |position| position as i64 + 1);
                (
                    column.name.clone(),
                    column.kind.sql().to_owned(),
                    !column.nullable,
                    column.reported_default(),
                    key,
                    column
                        .generated
                        .as_ref()
                        .map_or(0, |generated| generated.hidden()),
                )
            })
            .collect()
    }

    fn column_difference(table: &Table, held: &[Reported], wanted: &[Reported]) -> String {
        let describe = |column: Option<&Reported>| match column {
            None => "nothing".to_owned(),
            Some((name, kind, required, default, key, hidden)) => {
                let mut text = format!("{name} {kind}");
                if *required {
                    text.push_str(" NOT NULL");
                }
                if let Some(default) = default {
                    text.push_str(&format!(" DEFAULT {default}"));
                }
                if *key > 0 {
                    text.push_str(" PRIMARY KEY");
                }
                match hidden {
                    2 => text.push_str(" GENERATED VIRTUAL"),
                    3 => text.push_str(" GENERATED STORED"),
                    _ => {}
                }
                text
            }
        };
        let at = (0..held.len().max(wanted.len()))
            .find(|at| held.get(*at) != wanted.get(*at))
            .unwrap_or(0);
        format!(
            "table {}, column {}: the file has {}, the migrations {}",
            table.name,
            at + 1,
            describe(held.get(at)),
            describe(wanted.get(at))
        )
    }

    fn index_names(indexes: &[Index]) -> String {
        let names: Vec<&str> = indexes.iter().map(|index| index.name.as_str()).collect();
        format!("[{}]", names.join(", "))
    }
}
