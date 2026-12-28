use crate::history::Rewrite;
use crate::translate::{self, LANGUAGES, Texts, Translated};

use super::blueprint::{Blueprint, Step};
use super::quote;
use super::schema::Schema;
use super::table::Table;

/// What a migration does for the translations of the tables it makes and changes.
impl Schema {
    /// Drops what is made anew after `table` changed: the triggers of its translations, any of
    /// which keeps SQLite from dropping a column, and its shown texts.
    pub(super) fn stop_translating(&mut self, table: &Table) {
        let Some(translated) = Translated::of(table) else {
            return;
        };
        for (trigger, _) in translated.triggers() {
            self.push(format!("DROP TRIGGER {}", quote(&trigger)));
        }
        if let Some(shown) = translated.shown_table() {
            self.drop_table(&shown.name);
        }
    }

    /// Makes what the translations of `table` need and the file does not hold.
    pub(super) fn translate(&mut self, table: &str) {
        let table = self.tables[table].clone();
        let Some(translated) = Translated::of(&table) else {
            return;
        };
        self.make_languages();
        self.record_languages();
        for texts in translated.texts_tables() {
            if !self.tables.contains_key(&texts.name) {
                self.make(texts);
            }
        }
        if let Some(shown) = translated.shown_table() {
            self.make(shown);
        }
        for (_, sql) in translated.triggers() {
            self.push(sql);
        }
    }

    /// Fills the shown texts of a table that may have rows.
    pub(super) fn show_texts(&mut self, table: &str) {
        let translated = Translated::of(&self.tables[table]);
        if let Some(sql) = translated.and_then(|translated| translated.show_sql()) {
            self.push(sql);
        }
    }

    /// Carries the texts of the columns of `table` through the steps that altered it.
    pub(super) fn follow_texts(&mut self, table: &str, steps: &[Step]) {
        for step in steps {
            match step {
                Step::Rename(from, to) => self.move_texts((table, from), (table, to)),
                Step::Drop(column) => self.drop_texts(table, column),
                _ => {}
            }
        }
        let table = self.tables[table].clone();
        for column in table.columns.iter().filter(|column| !column.translated) {
            self.drop_texts(&table.name, &column.name);
        }
        let Some(translated) = Translated::of(&table) else {
            return;
        };
        for wanted in translated.texts_tables() {
            let held = self.tables.get(&wanted.name);
            if let Some(held) = held.filter(|held| **held != wanted) {
                let blueprint = alteration(held, &wanted, steps);
                self.alter_table(&wanted.name, &blueprint);
            }
        }
    }

    /// Gives the texts of the table that was `from` its new name.
    pub(super) fn rename_texts(&mut self, from: &str, to: &str) {
        for column in self.tables[to].columns.clone() {
            self.move_texts((from, &column.name), (to, &column.name));
        }
    }

    /// Drops the translations of a table that is gone.
    pub(super) fn drop_translations(&mut self, table: &Table) {
        for column in &table.columns {
            self.drop_texts(&table.name, &column.name);
        }
    }

    /// The views of the translated tables, read from the tables as the migration leaves them.
    pub(super) fn make_versions(&mut self) {
        self.views.retain(|view| !translate::is_own(&view.name));
        let translated = self.tables.values().filter_map(Translated::of);
        self.views
            .extend(translated.map(|translated| translated.versions()));
    }

    pub(super) fn refuse_own(&self, name: &str) {
        if translate::is_own(name) {
            self.fail(format!(
                "{name} is the crate's own: it follows the table whose texts it holds"
            ));
        }
    }

    /// The file's languages, made with its first translated table.
    fn make_languages(&mut self) {
        if self.tables.contains_key(LANGUAGES) {
            return;
        }
        // The triggers ask the history whether it is moving rows, recorded or not.
        self.make_history_tables();
        self.make(translate::languages());
    }

    /// Records the languages exactly while a recorded table is translated.
    fn record_languages(&mut self) {
        let is_recorded = self
            .tables
            .values()
            .any(|table| table.is_recorded && Translated::of(table).is_some());
        let mut languages = self.tables[LANGUAGES].clone();
        if languages.is_recorded == is_recorded {
            return;
        }
        languages.is_recorded = is_recorded;
        if is_recorded {
            self.record(&languages);
        } else {
            self.stop_recording(LANGUAGES);
            for sql in Rewrite::drop_table(LANGUAGES) {
                self.push(sql);
            }
        }
        self.tables.insert(LANGUAGES.to_owned(), languages);
    }

    /// Gives the texts of one column, if it has any, the names of another, each as
    /// `(table, column)`.
    fn move_texts(&mut self, from: (&str, &str), to: (&str, &str)) {
        let held = Texts::name_of(from.0, from.1);
        if self.tables.contains_key(&held) {
            self.rename_table(&held, &Texts::name_of(to.0, to.1));
        }
    }

    fn drop_texts(&mut self, table: &str, column: &str) {
        let held = Texts::name_of(table, column);
        if self.tables.contains_key(&held) {
            self.drop_table(&held);
            self.record_languages();
        }
    }
}

/// What makes the texts table `held` the `wanted` one, after `steps` altered the app's table.
fn alteration(held: &Table, wanted: &Table, steps: &[Step]) -> Blueprint {
    let mut blueprint = Blueprint::new();
    let mut primary = held.primary.clone();
    for step in steps {
        if let Step::Rename(from, to) = step
            && let Some(key) = primary.iter_mut().find(|key| *key == from)
        {
            blueprint.rename(from, to);
            key.clone_from(to);
        }
    }
    for (column, before) in wanted.columns.iter().zip(&held.columns) {
        if column.kind != before.kind {
            blueprint.change(&column.name).retype(column.kind);
        }
    }
    for index in &held.indexes {
        if !wanted.indexes.contains(index) {
            let step = Step::DropIndex(index.columns.clone(), index.unique);
            blueprint.steps.push(step);
        }
    }
    for index in &wanted.indexes {
        if !held.indexes.contains(index) {
            let step = Step::Index(index.columns.clone(), index.unique);
            blueprint.steps.push(step);
        }
    }
    if wanted.is_recorded {
        blueprint.recorded();
    }
    blueprint
}
