//! Migrations: typed changes to a database's schema, which the plugin plans when the app starts
//! and runs when a file they apply to opens.

use std::collections::BTreeSet;

mod blueprint;
mod column;
mod runner;
mod schema;
mod select;
mod statement;
mod table;
mod translating;

#[cfg(test)]
mod tests;

pub use blueprint::Blueprint;
pub use column::{Change, Column, DateStorage, DefaultValue, Type};
pub use schema::Schema;

pub use crate::history::{ConvertRow, RecordedRow};

pub(crate) use table::{Declared, Index, Table, View};

use statement::Statement;
use table::{Tables, Views};

/// One change to a schema, run once per file.
pub trait Migration {
    /// What the file's `migrations` table records; a shipped name never changes.
    const NAME: &'static str;

    fn up(schema: &mut Schema);
}

/// The migrations one kind of file runs, in order; each is planned as it is added.
#[derive(Default)]
pub struct Migrations {
    planned: Vec<Planned>,
    /// The schema the migrations leave, which every file they run on must match.
    layout: Layout,
}

/// The tables and views a file holds.
#[derive(Default)]
struct Layout {
    tables: Tables,
    views: Views,
    /// The history's tables are in the file, whether or not a table is recorded.
    has_history_tables: bool,
}

struct Planned {
    name: &'static str,
    statements: Vec<Statement>,
    /// Recorded tables whose kept rows the migration gives their new shape.
    converted: BTreeSet<String>,
    /// Recorded tables with a column of another type than its kept values.
    retyped: BTreeSet<String>,
}

impl Migrations {
    pub fn new() -> Self {
        Self::default()
    }

    /// Plans `M` against the schema the migrations before it made. A declaration that cannot
    /// hold panics here, naming `M`, so it fails when the app starts rather than on a file.
    pub fn add<M: Migration>(mut self) -> Self {
        assert!(!M::NAME.is_empty(), "a migration's NAME is empty");
        assert!(
            self.planned.iter().all(|planned| planned.name != M::NAME),
            "migration {} is listed twice",
            M::NAME
        );

        let mut schema = Schema::new(M::NAME, std::mem::take(&mut self.layout));
        M::up(&mut schema);
        let (layout, planned) = schema.finish();
        self.layout = layout;
        self.planned.push(planned);
        self
    }

    /// The SQL each migration runs, in order.
    pub fn sql(&self) -> String {
        self.planned
            .iter()
            .map(|planned| {
                let statements: Vec<String> = planned
                    .statements
                    .iter()
                    .map(Statement::to_string)
                    .collect();
                format!("-- {}\n{};", planned.name, statements.join(";\n"))
            })
            .collect::<Vec<_>>()
            .join("\n\n")
    }
}

/// `migrations![CreateUsers, AddEmail]`: a set, in the order listed.
#[macro_export]
macro_rules! migrations {
    ($($migration:ty),* $(,)?) => {
        $crate::migrate::Migrations::new()$(.add::<$migration>())*
    };
}

pub(crate) fn quote(identifier: &str) -> String {
    format!("\"{}\"", identifier.replace('"', "\"\""))
}
