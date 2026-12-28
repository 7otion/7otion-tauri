use std::collections::BTreeMap;
use std::ffi::{CStr, CString};

use sqlx::sqlite::SqliteConnection;

use crate::error::Result;
use crate::model::SqlValue;
use crate::translate::SHOWN_PREFIX;

use super::comparison::{Affinity, Comparison};
use super::rows::{StoredRow, values_in};

/// A table as the open file holds it.
#[derive(Debug)]
pub(crate) struct Shape {
    pub(crate) name: String,
    /// Without the generated ones.
    pub(crate) columns: Vec<String>,
    pub(crate) primary: Vec<String>,
    /// The columns of each unique index over whole columns, the primary key's included.
    pub(crate) unique: Vec<Vec<String>>,
    pub(crate) is_recorded: bool,
    /// By column, the generated ones included.
    comparisons: BTreeMap<String, Comparison>,
    references: Vec<Reference>,
}

/// A foreign key: the table's columns, and the table they point at.
#[derive(Debug)]
struct Reference {
    columns: Vec<String>,
    parent: String,
}

/// The file's tables but SQLite's, the history's and the shown texts, which only triggers write,
/// and virtual ones, which take no trigger.
#[derive(Debug, Default)]
pub(crate) struct Shapes(BTreeMap<String, Shape>);

impl Shapes {
    pub(crate) async fn read(connection: &mut SqliteConnection) -> Result<Self> {
        let tables: Vec<(String, bool)> = sqlx::query_as(
            "SELECT name, EXISTS (
                 SELECT 1 FROM sqlite_schema AS t
                 WHERE t.type = 'trigger' AND t.name = '_history_created_' || m.name
             ) FROM pragma_table_list AS m
             WHERE schema = 'main' AND type = 'table' AND name <> 'migrations'
               AND substr(name, 1, 7) <> 'sqlite_' AND substr(name, 1, 9) <> '_history_'
               AND substr(name, 1, length(?1)) <> ?1",
        )
        .bind(SHOWN_PREFIX)
        .fetch_all(&mut *connection)
        .await?;

        let mut shapes = BTreeMap::new();
        for (name, is_recorded) in tables {
            let shape = Shape::read(connection, &name, is_recorded).await?;
            shapes.insert(name, shape);
        }
        Ok(Self(shapes))
    }

    /// The table of that name, whatever its case.
    pub(crate) fn get(&self, table: &str) -> Option<&Shape> {
        self.0.get(table).or_else(|| {
            self.0
                .values()
                .find(|shape| shape.name.eq_ignore_ascii_case(table))
        })
    }

    pub(crate) fn all(&self) -> impl Iterator<Item = &Shape> {
        self.0.values()
    }
}

impl Shape {
    pub(crate) fn comparison(&self, column: &str) -> Comparison {
        self.comparisons.get(column).copied().unwrap_or(Comparison {
            affinity: Affinity::None,
            is_nocase: false,
        })
    }

    /// `values` of `columns`, the same for all that are equal in them.
    pub(crate) fn folded(&self, columns: &[String], values: &[SqlValue]) -> Vec<SqlValue> {
        columns
            .iter()
            .zip(values)
            .map(|(column, value)| self.comparison(column).folded(value))
            .collect()
    }

    /// The values `row` holds in `columns`, folded; None when it has none in one of them.
    pub(crate) fn folded_in(&self, row: &StoredRow, columns: &[String]) -> Option<Vec<SqlValue>> {
        values_in(row, columns).map(|values| self.folded(columns, &values))
    }

    /// Whether two rows, either of which may be none, hold the same in `columns`.
    pub(crate) fn agree(
        &self,
        columns: &[String],
        one: Option<&StoredRow>,
        other: Option<&StoredRow>,
    ) -> bool {
        let held = |row: Option<&StoredRow>| self.folded_in(row?, columns);
        held(one) == held(other)
    }

    /// Whether a unique index holds what SQLite computes, which no write says.
    pub(crate) fn has_computed_unique(&self) -> bool {
        self.unique.iter().any(|columns| self.computes(columns))
    }

    /// Whether one of `columns` is generated.
    pub(crate) fn computes(&self, columns: &[String]) -> bool {
        columns.iter().any(|column| !self.columns.contains(column))
    }

    /// Whether SQLite itself holds `columns` to rows of `parent`.
    pub(crate) fn has_reference(&self, columns: &[String], parent: &str) -> bool {
        self.references.iter().any(|reference| {
            reference.columns == columns && reference.parent.eq_ignore_ascii_case(parent)
        })
    }

    async fn read(
        connection: &mut SqliteConnection,
        name: &str,
        is_recorded: bool,
    ) -> Result<Self> {
        let held: Vec<(String, i64)> = sqlx::query_as(
            "SELECT name, pk FROM pragma_table_xinfo(?) WHERE hidden = 0 ORDER BY cid",
        )
        .bind(name)
        .fetch_all(&mut *connection)
        .await?;
        let mut keys: Vec<&(String, i64)> = held.iter().filter(|(_, at)| *at > 0).collect();
        keys.sort_by_key(|(_, at)| *at);
        let primary: Vec<String> = keys.into_iter().map(|(name, _)| name.clone()).collect();

        let indexes: Vec<String> = sqlx::query_scalar(
            "SELECT name FROM pragma_index_list(?) WHERE \"unique\" = 1 AND partial = 0",
        )
        .bind(name)
        .fetch_all(&mut *connection)
        .await?;
        let mut unique = vec![primary.clone()];
        for index in indexes {
            // An expression has no name, and neither does an index over one here.
            let columns: Vec<Option<String>> =
                sqlx::query_scalar("SELECT name FROM pragma_index_info(?) ORDER BY seqno")
                    .bind(&index)
                    .fetch_all(&mut *connection)
                    .await?;
            if let Some(columns) = columns.into_iter().collect::<Option<Vec<_>>>()
                && !unique.contains(&columns)
            {
                unique.push(columns);
            }
        }

        Ok(Self {
            name: name.to_owned(),
            columns: held.into_iter().map(|(name, _)| name).collect(),
            primary,
            unique,
            is_recorded,
            comparisons: Self::read_comparisons(connection, name).await?,
            references: Self::read_references(connection, name).await?,
        })
    }

    async fn read_comparisons(
        connection: &mut SqliteConnection,
        name: &str,
    ) -> Result<BTreeMap<String, Comparison>> {
        let declared: Vec<(String, String)> =
            sqlx::query_as("SELECT name, type FROM pragma_table_xinfo(?)")
                .bind(name)
                .fetch_all(&mut *connection)
                .await?;
        let mut comparisons = BTreeMap::new();
        for (column, declared) in declared {
            let comparison = Comparison {
                affinity: Affinity::of(&declared),
                is_nocase: is_nocase(connection, name, &column).await?,
            };
            comparisons.insert(column, comparison);
        }
        Ok(comparisons)
    }

    async fn read_references(
        connection: &mut SqliteConnection,
        name: &str,
    ) -> Result<Vec<Reference>> {
        let held: Vec<(i64, String, String)> = sqlx::query_as(
            "SELECT id, \"table\", \"from\" FROM pragma_foreign_key_list(?) ORDER BY id, seq",
        )
        .bind(name)
        .fetch_all(&mut *connection)
        .await?;
        let mut references: BTreeMap<i64, Reference> = BTreeMap::new();
        for (id, parent, column) in held {
            references
                .entry(id)
                .or_insert_with(|| Reference {
                    columns: Vec::new(),
                    parent,
                })
                .columns
                .push(column);
        }
        Ok(references.into_values().collect())
    }
}

/// No pragma tells the collation of a column.
async fn is_nocase(connection: &mut SqliteConnection, table: &str, column: &str) -> Result<bool> {
    let (Ok(table), Ok(column)) = (CString::new(table), CString::new(column)) else {
        return Ok(false);
    };
    let mut handle = connection.lock_handle().await?;
    let mut collation = std::ptr::null();
    // SAFETY: the handle is locked, so the connection's worker is not using it meanwhile, and
    // the name SQLite points at is read before it is let go.
    unsafe {
        let code = libsqlite3_sys::sqlite3_table_column_metadata(
            handle.as_raw_handle().as_ptr(),
            c"main".as_ptr(),
            table.as_ptr(),
            column.as_ptr(),
            std::ptr::null_mut(),
            &mut collation,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        );
        Ok(code == libsqlite3_sys::SQLITE_OK
            && !collation.is_null()
            && CStr::from_ptr(collation)
                .to_bytes()
                .eq_ignore_ascii_case(b"NOCASE"))
    }
}
