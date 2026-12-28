use crate::migrate::{Column, Declared, Table, Type, quote};

use super::key::Key;
use super::languages::LANGUAGES;
use super::texts::{Texts, key_columns, key_names};
use super::{LANGUAGE, TEXT};

/// What the names of the tables of shown texts begin with.
pub(crate) const SHOWN_PREFIX: &str = "_translation_shown_";

/// The text to show for every row in every language but the main one, for the columns an index
/// holds: what sorting and searching in a language find by its index. Only triggers write it.
pub(super) struct Shown<'t> {
    pub(super) table: &'t Table,
    pub(super) key: Key<'t>,
    pub(super) texts: Vec<&'t Texts<'t>>,
}

impl Shown<'_> {
    pub(super) fn name(&self) -> String {
        format!("{SHOWN_PREFIX}{}", self.table.name)
    }

    pub(super) fn table(&self) -> Table {
        let mut columns = key_columns(self.table);
        columns.extend(self.texts.iter().map(|texts| {
            let mut column = Column::new(&texts.column.name, Type::Text);
            column.nocase = texts.column.nocase;
            column.nullable = texts.column.nullable;
            column
        }));
        let indexes = self.texts.iter().map(|texts| Declared {
            columns: vec![LANGUAGE.to_owned(), texts.column.name.clone()],
            unique: false,
        });
        Table {
            name: self.name(),
            columns,
            primary: key_names(self.table),
            indexes: indexes.collect(),
            is_recorded: false,
            has_rowid: false,
        }
    }

    /// Adds the shown texts of the rows `source` gives as `row`, in `language`.
    pub(super) fn insert_sql(&self, source: &str, row: &str, language: &str) -> String {
        let columns = self.each(|texts| quote(&texts.column.name));
        let shown = self.each(|texts| texts.shown_sql(row));
        let joins: Vec<String> = self
            .texts
            .iter()
            .map(|texts| texts.join_sql(self.key, row, language))
            .collect();
        format!(
            "INSERT INTO {} ({}, {}, {columns}) SELECT {}, {language}, {shown} FROM {source} {}",
            quote(&self.name()),
            self.key.names(),
            quote(LANGUAGE),
            self.key.of(row),
            joins.join(" ")
        )
    }

    /// Adds the shown texts of every row in every language but the main one.
    pub(super) fn show_sql(&self) -> String {
        let rows = format!(
            "{} AS b JOIN {} AS l ON l.\"is_main\" = 0",
            quote(&self.table.name),
            quote(LANGUAGES)
        );
        self.insert_sql(&rows, "b", "l.\"code\"")
    }

    /// Works out the shown texts of an updated row again.
    pub(super) fn update_sql(&self) -> String {
        let name = quote(&self.name());
        let shown = self.each(|texts| {
            let (column, alias) = (quote(&texts.column.name), &texts.alias);
            format!(
                "{column} = coalesce((SELECT {alias}.{} FROM {} AS {alias} \
                 WHERE {} AND {alias}.{language} = {name}.{language}), NEW.{column})",
                quote(TEXT),
                quote(&texts.name()),
                self.key.joins(alias, "NEW"),
                language = quote(LANGUAGE)
            )
        });
        format!("UPDATE {name} SET {shown} WHERE {}", self.key.is("NEW"))
    }

    fn each(&self, sql: impl Fn(&Texts) -> String) -> String {
        let columns: Vec<String> = self.texts.iter().map(|texts| sql(texts)).collect();
        columns.join(", ")
    }
}
