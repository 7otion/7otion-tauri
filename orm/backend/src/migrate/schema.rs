use std::collections::BTreeSet;

use super::blueprint::{Blueprint, Step};
use super::column::{Column, DefaultValue, Type};
use super::select::kept_select;
use super::statement::Statement;
use super::table::{Declared, Index, Table, Tables, View, Views};
use super::{Layout, Planned, quote};
use crate::history::{ConvertRow, PREFIX, Recorder, Rewrite, TABLES, WRITTEN_PREFIX, literal};
use crate::translate;

const REBUILD_PREFIX: &str = "_rebuild_";

/// What a migration's `up` is given: the schema as the migrations before it left it.
/// A declaration that cannot hold panics, naming the migration, when the set is built.
pub struct Schema {
    migration: &'static str,
    pub(super) tables: Tables,
    pub(super) views: Views,
    views_before: Views,
    reshaped: bool,
    has_history_tables: bool,
    statements: Vec<Statement>,
    converted: BTreeSet<String>,
    retyped: BTreeSet<String>,
}

impl Schema {
    pub(super) fn new(migration: &'static str, layout: Layout) -> Self {
        Self {
            migration,
            tables: layout.tables,
            views_before: layout.views.clone(),
            views: layout.views,
            reshaped: false,
            has_history_tables: layout.has_history_tables,
            statements: Vec::new(),
            converted: BTreeSet::new(),
            retyped: BTreeSet::new(),
        }
    }

    pub(super) fn finish(mut self) -> (Layout, Planned) {
        self.make_versions();
        let mut statements = self.statements;
        if self.reshaped || self.views != self.views_before {
            let drops = self.views_before.iter().map(View::drop_sql);
            let creates = self.views.iter().map(View::create_sql);
            statements = drops
                .map(Statement::Sql)
                .chain(statements)
                .chain(creates.map(Statement::Sql))
                .collect();
        }
        let layout = Layout {
            tables: self.tables,
            views: self.views,
            has_history_tables: self.has_history_tables,
        };
        let planned = Planned {
            name: self.migration,
            statements,
            converted: self.converted,
            retyped: self.retyped,
        };
        (layout, planned)
    }

    pub fn view(&mut self, name: &str, select: &str) {
        // A file is checked against the text SQLite keeps.
        let Some(select) = kept_select(select) else {
            self.fail(format!("view {name} was given more than its SELECT"));
        };
        self.assert_name(name);
        if self.table_like(name).is_some() {
            self.fail(format!("{name} names a table, so it cannot name a view"));
        }
        if let Some(held) = self.view_like(name).filter(|held| held.name != name) {
            self.fail(format!("view {} already exists", held.name));
        }
        if select.trim().is_empty() {
            self.fail(format!("view {name} was given no SELECT"));
        }
        let view = View {
            name: name.to_owned(),
            select: select.to_owned(),
        };
        match self.views.iter_mut().find(|held| held.name == name) {
            Some(held) => *held = view,
            None => self.views.push(view),
        }
    }

    pub fn drop_view(&mut self, name: &str) {
        self.refuse_own(name);
        let before = self.views.len();
        self.views.retain(|view| view.name != name);
        if self.views.len() == before {
            self.fail(format!("view {name} does not exist"));
        }
    }

    pub fn create(&mut self, table: &str, define: impl FnOnce(&mut Blueprint)) {
        self.assert_name(table);
        if let Some(held) = self.table_like(table) {
            self.fail(format!("table {held} already exists"));
        }
        if self.view_like(table).is_some() {
            self.fail(format!("{table} names a view, so it cannot name a table"));
        }

        let mut blueprint = Blueprint::new();
        define(&mut blueprint);

        let mut created = Table {
            name: table.to_owned(),
            columns: Vec::new(),
            primary: blueprint.primary.clone().unwrap_or_default(),
            indexes: Vec::new(),
            is_recorded: false,
            has_rowid: true,
        };
        for step in &blueprint.steps {
            match step {
                Step::Add(at) => {
                    let column = blueprint.columns[*at].clone();
                    if created.column_like(&column.name).is_some() {
                        self.fail(format!("table {table} declares column {} twice", column.name));
                    }
                    created.columns.push(column);
                }
                Step::Index(columns, unique) => self.declare(&mut created, columns, *unique),
                _ => self.fail(format!(
                    "table {table} is being created: rename, drop, change and drop_index are for alter"
                )),
            }
        }

        if created.primary.is_empty() {
            self.fail(format!(
                "table {table} has no primary key: call id() or primary()"
            ));
        }
        for key in &created.primary {
            match created.column(key) {
                None => self.fail(format!("the primary key of {table} names no column {key}")),
                Some(column) if column.nullable => self.fail(format!(
                    "column {key} is in the primary key of {table} and nullable"
                )),
                Some(column) if column.generated.is_some() => self.fail(format!(
                    "column {key} is in the primary key of {table} and generated"
                )),
                Some(_) => {}
            }
        }
        for column in &created.columns {
            self.check_column(&created, column);
            if column.never_reused
                && !(created.primary == [column.name.clone()] && column.kind == Type::Integer)
            {
                self.refuse_never_reused(table, column);
            }
        }
        if let Some(fault) = translate::fault(&created) {
            self.fail(fault);
        }

        if blueprint.is_recorded {
            self.make_history_tables();
            created.record();
        }

        self.make(created);
        self.translate(table);
    }

    /// Alters the table in place where SQLite can, and rebuilds it where it cannot.
    pub fn alter(&mut self, table: &str, change: impl FnOnce(&mut Blueprint)) {
        self.refuse_own(table);
        let mut blueprint = Blueprint::new();
        change(&mut blueprint);
        self.alter_table(table, &blueprint);
    }

    pub(super) fn alter_table(&mut self, table: &str, blueprint: &Blueprint) {
        let Some(before) = self.tables.get(table).cloned() else {
            self.fail(format!("table {table} does not exist"));
        };
        self.reshaped = true;

        if blueprint.primary.is_some() {
            self.fail(format!(
                "the primary key of {table} is set when it is created"
            ));
        }

        // What the file holds as the steps run, and what the table becomes.
        let mut physical = before.clone();
        let mut target = before.clone();
        let mut held: Vec<Index> = before.indexes();

        if blueprint.is_recorded && !before.is_recorded {
            self.make_history_tables();
            target.record();
        }
        // SQLite refuses to drop a column a trigger names; they are made again at the end.
        if before.is_recorded {
            self.stop_recording(table);
        }
        self.stop_translating(&before);

        for step in &blueprint.steps {
            if meets_deferred(step, blueprint, &physical, &target) {
                self.rebuild(&physical, &target);
                physical = target.clone();
                held = target.indexes();
            }
            match step {
                Step::Add(at) => {
                    let column = blueprint.columns[*at].clone();
                    if let Some(held) = target.column_like(&column.name) {
                        self.fail(format!("table {table} already has column {}", held.name));
                    }
                    if column.never_reused {
                        self.refuse_never_reused(table, &column);
                    }
                    if !column.nullable && column.default.is_none() && column.generated.is_none() {
                        self.fail(format!(
                            "column {} is required and has no default, so rows already in {table} \
                             would have no value: add it nullable, fill it with execute, then \
                             change it to required",
                            column.name
                        ));
                    }
                    self.check_column(&target, &column);

                    if adds_in_place(&column) {
                        let sql = column.sql(target.referenced_key(&column, &self.tables));
                        self.push(format!("ALTER TABLE {} ADD COLUMN {sql}", quote(table)));
                        physical.columns.push(column.clone());
                    }
                    target.columns.push(column);
                }
                Step::Rename(from, to) => {
                    if target.column(from).is_none() {
                        self.fail(format!("table {table} has no column {from}"));
                    }
                    if let Some(held) = target.column_like(to)
                        && (&held.name != from || from == to)
                    {
                        self.fail(format!("table {table} already has column {}", held.name));
                    }
                    rename_column(&mut target, from, to);
                    if before.is_recorded {
                        self.push(Rewrite::rename_column(table, from, to));
                    }
                    if physical.column(from).is_some() {
                        self.push(format!(
                            "ALTER TABLE {} RENAME COLUMN {} TO {}",
                            quote(table),
                            quote(from),
                            quote(to)
                        ));
                        rename_column(&mut physical, from, to);
                        for index in &mut held {
                            for column in &mut index.columns {
                                if column == from {
                                    *column = to.clone();
                                }
                            }
                        }
                    }
                }
                Step::Drop(name) => {
                    if target.column(name).is_none() {
                        self.fail(format!("table {table} has no column {name}"));
                    }
                    if target.primary.contains(name) {
                        self.fail(format!("column {name} is in the primary key of {table}"));
                    }
                    if let Some(declared) = target
                        .indexes
                        .iter()
                        .find(|declared| declared.columns.contains(name))
                    {
                        self.fail(format!(
                            "column {name} is in the index on {table} ({}): drop that index first",
                            declared.columns.join(", ")
                        ));
                    }
                    target.columns.retain(|column| &column.name != name);
                    if before.is_recorded {
                        for sql in Rewrite::drop_column(table, name) {
                            self.push(sql);
                        }
                    }

                    // SQLite drops a column in place once no index holds it, unless it is a
                    // foreign key.
                    let in_place = physical
                        .column(name)
                        .is_some_and(|column| column.references.is_none());
                    if in_place {
                        for index in held.iter().filter(|index| index.columns.contains(name)) {
                            self.push(index.drop_sql());
                        }
                        held.retain(|index| !index.columns.contains(name));
                        self.push(format!(
                            "ALTER TABLE {} DROP COLUMN {}",
                            quote(table),
                            quote(name)
                        ));
                        physical.columns.retain(|column| &column.name != name);
                    }
                }
                Step::Change(name, at) => {
                    let Some(column) = target.column_mut(name) else {
                        self.fail(format!("table {table} has no column {name}"));
                    };
                    let held = column.clone();
                    blueprint.changes[*at].apply(column);
                    let column = column.clone();
                    // The history keeps no value of a generated column.
                    let gains_values = held.generated.is_some() && column.generated.is_none();
                    if before.is_recorded && (column.kind.may_refuse(held.kind) || gains_values) {
                        self.retyped.insert(table.to_owned());
                    }
                    if target.primary.contains(name)
                        && (column.nullable || column.generated.is_some())
                    {
                        self.fail(format!("column {name} is in the primary key of {table}"));
                    }
                    if column.never_reused && column.kind.sql() != Type::Integer.sql() {
                        self.refuse_never_reused(table, &column);
                    }
                    self.check_column(&target, &column);
                    if target.primary == [name.clone()] {
                        self.check_referrers(&target, &column);
                    }
                }
                Step::Index(columns, unique) => self.declare(&mut target, columns, *unique),
                Step::DropIndex(columns, unique) => {
                    let before = target.indexes.len();
                    target.indexes.retain(|declared| {
                        !(&declared.columns == columns && declared.unique == *unique)
                    });
                    if target.indexes.len() == before {
                        self.fail(format!(
                            "table {table} declares no {} on ({})",
                            if *unique { "unique index" } else { "index" },
                            columns.join(", ")
                        ));
                    }
                }
            }
        }

        if let Some(fault) = translate::fault(&target) {
            self.fail(fault);
        }

        let rebuild = physical.columns.len() != target.columns.len()
            || physical
                .columns
                .iter()
                .zip(&target.columns)
                .any(|(held, wanted)| !held.same_definition(wanted));

        if rebuild {
            self.rebuild(&physical, &target);
        } else {
            let wanted = target.indexes();
            for index in held.iter().filter(|index| !wanted.contains(index)) {
                self.push(index.drop_sql());
            }
            for index in wanted.iter().filter(|index| !held.contains(index)) {
                self.push(index.create_sql(table));
            }
        }
        self.record(&target);
        self.tables.insert(table.to_owned(), target);
        self.follow_texts(table, &blueprint.steps);
        self.translate(table);
        self.show_texts(table);
    }

    pub fn rename(&mut self, from: &str, to: &str) {
        self.refuse_own(from);
        self.assert_name(to);
        self.rename_table(from, to);
    }

    pub(super) fn rename_table(&mut self, from: &str, to: &str) {
        let Some(mut table) = self.tables.get(from).cloned() else {
            self.fail(format!("table {from} does not exist"));
        };
        if let Some(held) = self.table_like(to)
            && (held != from || from == to)
        {
            self.fail(format!("table {held} already exists"));
        }
        if self.view_like(to).is_some() {
            self.fail(format!("{to} names a view, so it cannot name a table"));
        }
        self.reshaped = true;

        self.stop_translating(&table);
        if table.is_recorded {
            self.stop_recording(from);
            self.push(Rewrite::rename_table(from, to));
            for tables in [&mut self.converted, &mut self.retyped] {
                if tables.remove(from) {
                    tables.insert(to.to_owned());
                }
            }
        }
        if from.eq_ignore_ascii_case(to) {
            // SQLite takes the new name for the table's own, which is in use.
            let between = temporary(to);
            self.push(rename_sql(from, &between));
            self.push(rename_sql(&between, to));
        } else {
            self.push(rename_sql(from, to));
        }
        let held = table.indexes();
        table.name = to.to_owned();
        for column in &mut table.columns {
            if column.references.as_deref() == Some(from) {
                column.references = Some(to.to_owned());
            }
        }
        if let Some(fault) = translate::fault(&table) {
            self.fail(fault);
        }
        // SQLite renames the table under its indexes, but not the indexes, which carry its name.
        let wanted = table.indexes();
        for index in held.iter().filter(|index| !wanted.contains(index)) {
            self.push(index.drop_sql());
        }
        for index in wanted.iter().filter(|index| !held.contains(index)) {
            self.push(index.create_sql(to));
        }
        self.record(&table);

        self.tables.remove(from);
        for other in self.tables.values_mut() {
            for column in &mut other.columns {
                if column.references.as_deref() == Some(from) {
                    column.references = Some(to.to_owned());
                }
            }
        }
        self.tables.insert(to.to_owned(), table);
        self.rename_texts(from, to);
        self.translate(to);
        self.show_texts(to);
    }

    pub fn drop(&mut self, table: &str) {
        self.refuse_own(table);
        self.drop_table(table);
    }

    pub(super) fn drop_table(&mut self, table: &str) {
        let Some(held) = self.tables.get(table).cloned() else {
            self.fail(format!("table {table} does not exist"));
        };
        if let Some((other, column)) = self
            .referrers(table)
            .into_iter()
            .find(|(other, _)| other != table)
        {
            self.fail(format!("table {table} is referenced by {other}.{column}"));
        }
        self.reshaped = true;
        self.stop_translating(&held);
        if held.is_recorded {
            for sql in Rewrite::drop_table(table) {
                self.push(sql);
            }
        }
        self.push(format!("DROP TABLE {}", quote(table)));
        self.tables.remove(table);
        self.drop_translations(&held);
    }

    /// Gives the rows the history keeps of a recorded table the shape this migration gives the
    /// table's own, so undo goes on past it. `convert` meets each row a step changed, as it was
    /// before and after. Without it, undo stops at a migration whose `execute` changed them.
    pub fn convert_history(&mut self, table: &str, convert: ConvertRow) {
        self.refuse_own(table);
        if !self
            .tables
            .get(table)
            .is_some_and(|table| table.is_recorded)
        {
            self.fail(format!(
                "table {table} is not recorded, so it has no history to convert"
            ));
        }
        self.converted.insert(table.to_owned());
        self.statements.push(Statement::Convert {
            table: table.to_owned(),
            convert,
        });
    }

    /// SQL run as written, for changes to data: filling a column, moving values.
    pub fn execute(&mut self, sql: &str) {
        if sql.trim().is_empty() {
            self.fail("execute was given no SQL".to_owned());
        }
        self.push(sql.to_owned());
    }

    /// Makes the table as it is given, with its indexes and what records it.
    pub(super) fn make(&mut self, table: Table) {
        self.push(table.create_sql(&table.name, &self.tables));
        for index in table.indexes() {
            self.push(index.create_sql(&table.name));
        }
        self.record(&table);
        self.tables.insert(table.name.clone(), table);
    }

    /// The SQLite table rebuild: a new table beside the old, the rows copied, the old dropped.
    fn rebuild(&mut self, physical: &Table, target: &Table) {
        let name = &target.name;
        let temporary = temporary(name);
        let kept: Vec<String> = target
            .columns
            .iter()
            .filter(|column| column.generated.is_none() && physical.column(&column.name).is_some())
            .map(|column| quote(&column.name))
            .collect();
        let kept = kept.join(", ");

        self.push(target.create_sql(&temporary, &self.tables));
        self.push(format!(
            "INSERT INTO {} ({kept}) SELECT {kept} FROM {}",
            quote(&temporary),
            quote(name)
        ));
        if physical.never_reuses_keys() {
            // The copied rows count up to the highest of them alone.
            self.push(format!(
                "DELETE FROM sqlite_sequence WHERE name = {}",
                literal(&temporary)
            ));
            self.push(format!(
                "INSERT INTO sqlite_sequence (name, seq) SELECT {}, seq FROM sqlite_sequence WHERE name = {}",
                literal(&temporary),
                literal(name)
            ));
        }
        self.push(format!("DROP TABLE {}", quote(name)));
        self.push(rename_sql(&temporary, name));
        for index in target.indexes() {
            self.push(index.create_sql(name));
        }
    }

    fn declare(&self, table: &mut Table, columns: &[String], unique: bool) {
        if columns.is_empty() {
            self.fail(format!("an index on {} names no column", table.name));
        }
        if let Some(missing) = columns.iter().find(|column| table.column(column).is_none()) {
            self.fail(format!(
                "table {} has no column {missing} to index",
                table.name
            ));
        }
        if table
            .indexes
            .iter()
            .any(|declared| declared.columns == columns && declared.unique == unique)
        {
            self.fail(format!(
                "table {} already declares that index on ({})",
                table.name,
                columns.join(", ")
            ));
        }
        table.indexes.push(Declared {
            columns: columns.to_vec(),
            unique,
        });
    }

    fn check_column(&self, table: &Table, column: &Column) {
        if let Some(fault) = column.fault() {
            self.fail(format!("table {}: {fault}", table.name));
        }
        let Some(target) = column.references.as_deref() else {
            return;
        };
        let referenced = if target == table.name {
            Some(table)
        } else {
            self.tables.get(target)
        };
        let Some(referenced) = referenced else {
            self.fail(format!(
                "column {}.{} references table {target}, which does not exist",
                table.name, column.name
            ));
        };
        let Some(key) = referenced.key() else {
            self.fail(format!(
                "column {}.{} references {target}, whose primary key is not one column",
                table.name, column.name
            ));
        };
        if key.kind.sql() != column.kind.sql() {
            self.fail(format!(
                "column {}.{} is {} and references {target}.{}, which is {}",
                table.name,
                column.name,
                column.kind.sql(),
                key.name,
                key.kind.sql()
            ));
        }
    }

    /// A key column retyped must still suit the foreign keys that point at it.
    fn check_referrers(&self, table: &Table, key: &Column) {
        for (other, column) in self.referrers(&table.name) {
            let kind = self.tables[&other]
                .column(&column)
                .map(|column| column.kind.sql());
            if other != table.name && kind != Some(key.kind.sql()) {
                self.fail(format!(
                    "{other}.{column} references {}.{}, which would become {}",
                    table.name,
                    key.name,
                    key.kind.sql()
                ));
            }
        }
    }

    /// Every column of every table that references `table`, as `(table, column)`.
    fn referrers(&self, table: &str) -> Vec<(String, String)> {
        self.tables
            .values()
            .flat_map(|other| {
                other
                    .columns
                    .iter()
                    .filter(|column| column.references.as_deref() == Some(table))
                    .map(|column| (other.name.clone(), column.name.clone()))
            })
            .collect()
    }

    /// The table SQLite takes `name` for, whatever the case of A-Z in either.
    fn table_like(&self, name: &str) -> Option<&String> {
        self.tables
            .keys()
            .find(|table| table.eq_ignore_ascii_case(name))
    }

    fn view_like(&self, name: &str) -> Option<&View> {
        self.views
            .iter()
            .find(|view| view.name.eq_ignore_ascii_case(name))
    }

    fn assert_name(&self, table: &str) {
        let lowercase = table.to_ascii_lowercase();
        let reserved = table.is_empty()
            || lowercase == "migrations"
            || lowercase.starts_with("sqlite_")
            || translate::is_own(table)
            || table.starts_with(REBUILD_PREFIX)
            || table.starts_with(PREFIX)
            || table.starts_with(WRITTEN_PREFIX);
        if reserved {
            self.fail(format!("{table:?} cannot name a table"));
        }
    }

    /// The history's own tables, made with the first table recorded or translated.
    pub(super) fn make_history_tables(&mut self) {
        if self.has_history_tables {
            return;
        }
        self.has_history_tables = true;
        for sql in TABLES {
            self.push((*sql).to_owned());
        }
    }

    pub(super) fn record(&mut self, table: &Table) {
        for (_, sql) in table.triggers() {
            self.push(sql);
        }
    }

    pub(super) fn stop_recording(&mut self, table: &str) {
        for sql in Recorder::drop_sql(table) {
            self.push(sql);
        }
    }

    fn refuse_never_reused(&self, table: &str, column: &Column) -> ! {
        self.fail(format!(
            "column {} of {table} is never reused, which only an integer primary key can be",
            column.name
        ));
    }

    pub(super) fn push(&mut self, sql: String) {
        self.statements.push(Statement::Sql(sql));
    }

    pub(super) fn fail(&self, message: String) -> ! {
        panic!("migration {}: {message}", self.migration);
    }
}

/// SQLite adds a column in place unless its default is an expression, or it is a foreign key
/// whose default is not null.
fn adds_in_place(column: &Column) -> bool {
    column.default != Some(DefaultValue::Now)
        && !(column.references.is_some() && column.default.is_some())
        && !column
            .generated
            .as_ref()
            .is_some_and(|generated| generated.stored)
}

/// Whether `step`, run on the file as it is, would meet what an earlier step left to the rebuild:
/// a column still there, one not there yet, or an expression not yet replaced.
fn meets_deferred(step: &Step, blueprint: &Blueprint, physical: &Table, target: &Table) -> bool {
    match step {
        Step::Add(at) => {
            let column = &blueprint.columns[*at];
            let computed_from = |name: &str| {
                column
                    .generated
                    .as_ref()
                    .is_some_and(|generated| generated.expression.contains(name))
            };
            physical.column_like(&column.name).is_some()
                || adds_in_place(column)
                    && target.columns.iter().any(|wanted| {
                        physical.column(&wanted.name).is_none() && computed_from(&wanted.name)
                    })
        }
        Step::Rename(from, to) => physical
            .column_like(to)
            .is_some_and(|held| &held.name != from),
        Step::Drop(_) => physical.columns.iter().any(|held| {
            held.generated.is_some()
                && target
                    .column(&held.name)
                    .is_some_and(|wanted| !wanted.same_definition(held))
        }),
        Step::Change(..) | Step::Index(..) | Step::DropIndex(..) => false,
    }
}

/// The name a table has while another holds its own.
fn temporary(table: &str) -> String {
    format!("{REBUILD_PREFIX}{table}")
}

fn rename_sql(from: &str, to: &str) -> String {
    format!("ALTER TABLE {} RENAME TO {}", quote(from), quote(to))
}

fn rename_column(table: &mut Table, from: &str, to: &str) {
    if let Some(column) = table.column_mut(from) {
        column.name = to.to_owned();
    }
    for key in &mut table.primary {
        if key == from {
            *key = to.to_owned();
        }
    }
    for declared in &mut table.indexes {
        for column in &mut declared.columns {
            if column == from {
                *column = to.to_owned();
            }
        }
    }
}
