use std::collections::BTreeMap;

use super::column::{Column, Type};
use super::quote;
use crate::history::Recorder;

/// Every table the migrations so far have made, by name.
pub(crate) type Tables = BTreeMap<String, Table>;

pub(crate) type Views = Vec<View>;

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct View {
    pub(crate) name: String,
    pub(crate) select: String,
}

impl View {
    pub(crate) fn create_sql(&self) -> String {
        format!("CREATE VIEW {} AS {}", quote(&self.name), self.select)
    }

    pub(crate) fn drop_sql(&self) -> String {
        format!("DROP VIEW {}", quote(&self.name))
    }
}

/// A table as the migrations so far have shaped it.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Table {
    pub(crate) name: String,
    pub(crate) columns: Vec<Column>,
    pub(crate) primary: Vec<String>,
    /// Declared with `index` and `unique`; a unique column and a foreign key add their own.
    pub(crate) indexes: Vec<Declared>,
    /// Its changes are kept in the file's history.
    pub(crate) is_recorded: bool,
    /// Not so for a hidden table of texts, which is read by its key alone.
    pub(crate) has_rowid: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Declared {
    pub(crate) columns: Vec<String>,
    pub(crate) unique: bool,
}

/// An index as the file holds it.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct Index {
    pub(crate) name: String,
    pub(crate) columns: Vec<String>,
    pub(crate) unique: bool,
}

impl Index {
    pub(crate) fn new(table: &str, columns: Vec<String>, unique: bool) -> Self {
        let kind = if unique { "unique" } else { "index" };
        Self {
            name: format!("{table}_{}_{kind}", columns.join("_")),
            columns,
            unique,
        }
    }

    pub(crate) fn create_sql(&self, table: &str) -> String {
        let columns: Vec<String> = self.columns.iter().map(|column| quote(column)).collect();
        format!(
            "CREATE {}INDEX {} ON {} ({})",
            if self.unique { "UNIQUE " } else { "" },
            quote(&self.name),
            quote(table),
            columns.join(", ")
        )
    }

    pub(crate) fn drop_sql(&self) -> String {
        format!("DROP INDEX {}", quote(&self.name))
    }
}

impl Table {
    pub(crate) fn column(&self, name: &str) -> Option<&Column> {
        self.columns.iter().find(|column| column.name == name)
    }

    /// The column SQLite takes `name` for, whatever the case of A-Z in either.
    pub(crate) fn column_like(&self, name: &str) -> Option<&Column> {
        self.columns
            .iter()
            .find(|column| column.name.eq_ignore_ascii_case(name))
    }

    pub(crate) fn column_mut(&mut self, name: &str) -> Option<&mut Column> {
        self.columns.iter_mut().find(|column| column.name == name)
    }

    /// The single key column another table's foreign key points at.
    pub(crate) fn key(&self) -> Option<&Column> {
        match self.primary.as_slice() {
            [key] => self.column(key),
            _ => None,
        }
    }

    /// Every index the file holds for this table: declared ones, then one per unique column,
    /// then one per foreign key column that no other index leads with.
    pub(crate) fn indexes(&self) -> Vec<Index> {
        let mut indexes: Vec<Index> = Vec::new();
        let add = |indexes: &mut Vec<Index>, columns: Vec<String>, unique: bool| {
            if !indexes
                .iter()
                .any(|index| index.columns == columns && index.unique == unique)
            {
                indexes.push(Index::new(&self.name, columns, unique));
            }
        };

        for declared in &self.indexes {
            add(&mut indexes, declared.columns.clone(), declared.unique);
        }
        for column in self.columns.iter().filter(|column| column.unique) {
            add(&mut indexes, vec![column.name.clone()], true);
        }
        for column in self
            .columns
            .iter()
            .filter(|column| column.references.is_some())
        {
            let led = self.primary.first() == Some(&column.name)
                || indexes.iter().any(|index| index.columns[0] == column.name);
            if !led {
                add(&mut indexes, vec![column.name.clone()], false);
            }
        }
        indexes
    }

    /// Keeps the table's changes. A key SQLite would give out again is no longer: history names
    /// rows by key after they are gone. One that points at another table is never given out.
    pub(crate) fn record(&mut self) {
        self.is_recorded = true;
        if let [key] = self.primary.as_slice() {
            let key = key.clone();
            if let Some(column) = self.column_mut(&key)
                && column.kind == Type::Integer
                && column.references.is_none()
            {
                column.never_reused = true;
            }
        }
    }

    /// The name and SQL of the triggers that record the table; none when nothing does.
    pub(crate) fn triggers(&self) -> Vec<(String, String)> {
        if !self.is_recorded {
            return Vec::new();
        }
        Recorder {
            table: &self.name,
            columns: self
                .columns
                .iter()
                .filter(|column| column.generated.is_none())
                .map(|column| column.name.clone())
                .collect(),
            primary: &self.primary,
        }
        .triggers()
    }

    pub(crate) fn never_reuses_keys(&self) -> bool {
        self.columns.iter().any(|column| column.never_reused)
    }

    /// `CREATE TABLE`, under `name` so a rebuild can make the new table beside the old.
    pub(crate) fn create_sql(&self, name: &str, tables: &Tables) -> String {
        let mut lines: Vec<String> = self
            .columns
            .iter()
            .map(|column| column.sql(self.referenced_key(column, tables)))
            .collect();
        // SQLite takes AUTOINCREMENT on the column alone, which is then the key already.
        if !self.never_reuses_keys() {
            let primary: Vec<String> = self.primary.iter().map(|column| quote(column)).collect();
            lines.push(format!("PRIMARY KEY ({})", primary.join(", ")));
        }
        format!(
            "CREATE TABLE {} (\n    {}\n) STRICT{}",
            quote(name),
            lines.join(",\n    "),
            if self.has_rowid {
                ""
            } else {
                ", WITHOUT ROWID"
            }
        )
    }

    pub(crate) fn referenced_key<'t>(
        &'t self,
        column: &Column,
        tables: &'t Tables,
    ) -> Option<&'t str> {
        let target = column.references.as_deref()?;
        let table = if target == self.name {
            Some(self)
        } else {
            tables.get(target)
        };
        table.and_then(Table::key).map(|key| key.name.as_str())
    }
}
