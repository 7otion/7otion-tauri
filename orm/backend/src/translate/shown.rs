use crate::migrate::{Column, Declared, Index, Table, Type, quote};

use super::key::Key;
use super::languages::LANGUAGES;
use super::texts::{Texts, key_columns, key_names};
use super::{LANGUAGE, TEXT};

/// What the names of the tables of shown texts begin with.
pub(crate) const SHOWN_PREFIX: &str = "_translation_shown_";

/// What the indexes that hold a translated column hold, for every row in every language but the
/// main one: what sorting and searching in a language find by its index, and what a unique rule
/// over several columns goes by. Only triggers write it.
pub(super) struct Shown<'t> {
    pub(super) table: &'t Table,
    pub(super) key: Key<'t>,
    pub(super) texts: Vec<&'t Texts<'t>>,
    /// The columns beside a translated one in an index, as the row has them.
    pub(super) copied: Vec<&'t Column>,
    /// The table's own indexes that hold a translated column.
    indexes: Vec<Index>,
}

impl<'t> Shown<'t> {
    /// None when no index holds a translated column.
    pub(super) fn of(table: &'t Table, key: Key<'t>, texts: &'t [Texts<'t>]) -> Option<Self> {
        let texts: Vec<&Texts> = texts.iter().filter(|texts| texts.is_shown).collect();
        if texts.is_empty() {
            return None;
        }
        let is_translated = |name: &String| texts.iter().any(|texts| texts.column.name == *name);
        let mut indexes = table.indexes();
        indexes.retain(|index| index.columns.iter().any(is_translated));
        let is_beside = |column: &&Column| {
            !is_translated(&column.name)
                && !table.primary.contains(&column.name)
                && indexes
                    .iter()
                    .any(|index| index.columns.contains(&column.name))
        };
        Some(Self {
            table,
            key,
            copied: table.columns.iter().filter(is_beside).collect(),
            texts,
            indexes,
        })
    }

    pub(super) fn name(&self) -> String {
        format!("{SHOWN_PREFIX}{}", self.table.name)
    }

    pub(super) fn holds(&self, column: &str) -> bool {
        let mut texts = self.texts.iter().map(|texts| texts.column);
        texts.any(|held| held.name == column) || self.copied.iter().any(|held| held.name == column)
    }

    pub(super) fn table(&self) -> Table {
        let mut columns = key_columns(self.table);
        columns.extend(self.texts.iter().map(|texts| copy(texts.column)));
        columns.extend(self.ruled().map(|texts| {
            let mut column = Column::new(&texts.ruled_name(), Type::Text);
            column.nocase = texts.column.nocase;
            column.nullable();
            column
        }));
        columns.extend(self.copied.iter().map(|column| copy(column)));
        Table {
            name: self.name(),
            columns,
            primary: key_names(self.table),
            indexes: self.indexes(),
            is_recorded: false,
            has_rowid: false,
        }
    }

    /// Each of the table's indexes within a language, and beside one that is unique over several
    /// columns the rule itself, over the translations.
    fn indexes(&self) -> Vec<Declared> {
        let mut declared = Vec::new();
        for index in &self.indexes {
            declared.push(Declared {
                columns: in_language(index.columns.iter().cloned()),
                unique: false,
            });
            if index.unique && index.columns.len() > 1 {
                let columns = index.columns.iter().map(|name| {
                    let texts = self.texts.iter().find(|texts| texts.column.name == *name);
                    texts.map_or_else(|| name.clone(), |texts| texts.ruled_name())
                });
                declared.push(Declared {
                    columns: in_language(columns),
                    unique: true,
                });
            }
        }
        declared
    }

    /// Adds what is shown of the rows `source` gives as `row`, in `language`.
    pub(super) fn insert_sql(&self, source: &str, row: &str, language: &str) -> String {
        let texts = self.texts.iter();
        let mut columns: Vec<String> = texts.map(|texts| quote(&texts.column.name)).collect();
        let mut values: Vec<String> = self
            .texts
            .iter()
            .map(|texts| texts.shown_sql(row))
            .collect();
        for texts in self.ruled() {
            columns.push(quote(&texts.ruled_name()));
            values.push(texts.text_sql());
        }
        for column in &self.copied {
            columns.push(quote(&column.name));
            values.push(format!("{row}.{}", quote(&column.name)));
        }
        let joins: Vec<String> = self
            .texts
            .iter()
            .map(|texts| texts.join_sql(self.key, row, language))
            .collect();
        format!(
            "INSERT INTO {} ({}, {}, {}) SELECT {}, {language}, {} FROM {source} {}",
            quote(&self.name()),
            self.key.names(),
            quote(LANGUAGE),
            columns.join(", "),
            self.key.of(row),
            values.join(", "),
            joins.join(" ")
        )
    }

    /// Adds what is shown of every row in every language but the main one.
    pub(super) fn show_sql(&self) -> String {
        let rows = format!(
            "{} AS b JOIN {} AS l ON l.\"is_main\" = 0",
            quote(&self.table.name),
            quote(LANGUAGES)
        );
        self.insert_sql(&rows, "b", "l.\"code\"")
    }

    /// Works out what is shown of an updated row again. Its translations are as they were.
    pub(super) fn update_sql(&self) -> String {
        let name = quote(&self.name());
        let texts = self.texts.iter().map(|texts| {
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
        let copied = self.copied.iter().map(|column| {
            let column = quote(&column.name);
            format!("{column} = NEW.{column}")
        });
        let set: Vec<String> = texts.chain(copied).collect();
        format!(
            "UPDATE {name} SET {} WHERE {}",
            set.join(", "),
            self.key.is("NEW")
        )
    }

    fn ruled(&self) -> impl Iterator<Item = &'t Texts<'t>> {
        self.texts.iter().copied().filter(|texts| texts.is_ruled)
    }
}

/// The app's column a unique rule names with `column` of the table `shown`; none for the language,
/// which every rule there holds.
pub(crate) fn ruled_column<'c>(shown: &str, column: &'c str) -> Option<&'c str> {
    if !shown.starts_with(SHOWN_PREFIX) {
        return Some(column);
    }
    (column != LANGUAGE).then(|| column.strip_suffix(TEXT).unwrap_or(column))
}

fn copy(own: &Column) -> Column {
    let mut column = Column::new(&own.name, own.kind);
    column.nocase = own.nocase;
    column.nullable = own.nullable;
    column
}

fn in_language(columns: impl Iterator<Item = String>) -> Vec<String> {
    std::iter::once(LANGUAGE.to_owned())
        .chain(columns)
        .collect()
}
