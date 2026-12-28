use crate::migrate::{Column, Declared, Index, Table, Type, quote};

use super::key::Key;
use super::{FROM, LANGUAGE, TEXT};

const TEXTS_PREFIX: &str = "_translation_texts_";

/// The translations of one column, in a table of their own.
pub(crate) struct Texts<'t> {
    pub(super) column: &'t Column,
    /// `table$column`, which only one translated column is: neither name holds a `$`.
    pub(super) place: String,
    /// The table's name in a statement that reads several.
    pub(super) alias: String,
    /// No two rows have the same base text.
    pub(super) is_unique: bool,
    /// An index holds the column, so the text to show is kept in the shown table.
    pub(super) is_shown: bool,
    /// A unique rule holds the column with others, so the translation is kept there too.
    pub(super) is_ruled: bool,
}

impl<'t> Texts<'t> {
    pub(super) fn new(table: &Table, column: &'t Column, number: usize) -> Self {
        let indexes = table.indexes();
        let held: Vec<&Index> = indexes
            .iter()
            .filter(|index| index.columns.contains(&column.name))
            .collect();
        let rules = held.iter().filter(|index| index.unique);
        let (alone, with_others): (Vec<&Index>, Vec<&Index>) =
            rules.partition(|index| index.columns.len() == 1);
        Self {
            column,
            place: format!("{}${}", table.name, column.name),
            alias: format!("t{number}"),
            is_shown: !held.is_empty(),
            is_unique: !alone.is_empty(),
            is_ruled: !with_others.is_empty(),
        }
    }

    /// The app's table and its column whose texts are in the table `name`; none when it holds no
    /// texts.
    pub(super) fn place_of(name: &str) -> Option<(&str, &str)> {
        name.strip_prefix(TEXTS_PREFIX)?.split_once('$')
    }

    /// The table that holds the texts of `column` of `table`.
    pub(crate) fn name_of(table: &str, column: &str) -> String {
        format!("{TEXTS_PREFIX}{table}${column}")
    }

    pub(super) fn name(&self) -> String {
        format!("{TEXTS_PREFIX}{}", self.place)
    }

    pub(super) fn table(&self, table: &Table) -> Table {
        let mut text = Column::new(TEXT, Type::Text);
        text.nocase = self.column.nocase;
        text.refuses_empty = true;
        let mut from = Column::new(FROM, Type::Text);
        from.nullable();

        let mut columns = key_columns(table);
        columns.extend([text, from]);
        let unique = Declared {
            columns: vec![LANGUAGE.to_owned(), TEXT.to_owned()],
            unique: true,
        };
        Table {
            name: self.name(),
            columns,
            primary: key_names(table),
            indexes: self.is_unique.then_some(unique).into_iter().collect(),
            is_recorded: table.is_recorded,
            has_rowid: false,
        }
    }

    /// The join that finds the translation of `row` in `language`.
    pub(super) fn join_sql(&self, key: Key, row: &str, language: &str) -> String {
        let alias = &self.alias;
        format!(
            "LEFT JOIN {} AS {alias} ON {} AND {alias}.{} = {language}",
            quote(&self.name()),
            key.joins(alias, row),
            quote(LANGUAGE)
        )
    }

    /// The text to show for `row`, once joined.
    pub(super) fn shown_sql(&self, row: &str) -> String {
        format!(
            "coalesce({}, {row}.{})",
            self.text_sql(),
            quote(&self.column.name)
        )
    }

    /// The translation, once joined.
    pub(super) fn text_sql(&self) -> String {
        format!("{}.{}", self.alias, quote(TEXT))
    }

    /// The column of the shown table that holds the translation itself.
    pub(super) fn ruled_name(&self) -> String {
        format!("{}{TEXT}", self.column.name)
    }
}

/// The columns a hidden table of `table` begins with: its key, and the language.
pub(super) fn key_columns(table: &Table) -> Vec<Column> {
    let mut columns: Vec<Column> = table
        .primary
        .iter()
        .filter_map(|key| table.column(key))
        .map(|key| {
            let mut column = Column::new(&key.name, key.kind);
            column.nocase = key.nocase;
            column
        })
        .collect();
    columns.push(Column::new(LANGUAGE, Type::Text));
    columns
}

pub(super) fn key_names(table: &Table) -> Vec<String> {
    let language = std::iter::once(LANGUAGE.to_owned());
    table.primary.iter().cloned().chain(language).collect()
}
