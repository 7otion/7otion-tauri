use std::collections::BTreeMap;

use sqlx::sqlite::SqliteConnection;

use crate::error::Result;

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
}

/// The file's tables but SQLite's and this crate's own, and virtual ones, which take no trigger.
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
               AND substr(name, 1, 7) <> 'sqlite_' AND substr(name, 1, 9) <> '_history_'",
        )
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

    /// No columns for a table the file does not hold.
    pub(crate) fn primary(&self, table: &str) -> &[String] {
        self.get(table).map_or(&[], |shape| &shape.primary)
    }

    pub(crate) fn all(&self) -> impl Iterator<Item = &Shape> {
        self.0.values()
    }
}

impl Shape {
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
        })
    }
}
