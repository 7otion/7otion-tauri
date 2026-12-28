use std::collections::BTreeMap;

use serde::Serialize;

use crate::history::Shapes;

use super::languages::LANGUAGES;
use super::texts::Texts;
use super::versions::Versions;
use super::{FROM, LANGUAGE, SHOWN, STATUS, TEXT};

/// What an open file translates, as `load` tells it to the page: every name the page reads and
/// writes by, and the languages.
#[derive(Debug, Serialize)]
pub(crate) struct Layout {
    languages: LanguagesLayout,
    columns: OwnColumns,
    /// By the name of the app's table.
    tables: BTreeMap<String, TableLayout>,
}

/// The table of the languages, its columns, and what it holds.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct LanguagesLayout {
    table: &'static str,
    /// Rises in the order the languages were added.
    id: &'static str,
    code: &'static str,
    is_main: &'static str,
    main: Option<String>,
    /// The main one, then the others as they were added.
    all: Vec<String>,
}

/// The columns the crate adds to the key in a texts table; the view has `language` too.
#[derive(Debug, Serialize)]
struct OwnColumns {
    language: &'static str,
    text: &'static str,
    from: &'static str,
}

#[derive(Debug, Serialize)]
struct TableLayout {
    /// The view of its rows in each language but the main one.
    versions: String,
    /// By the name of the translated column.
    columns: BTreeMap<String, ColumnLayout>,
}

/// The table of a column's texts, and its own columns in the view.
#[derive(Debug, Serialize)]
struct ColumnLayout {
    texts: String,
    /// What the page holds the text to show under, which the view has under the column's name.
    shown: String,
    text: String,
    from: String,
    status: String,
}

impl Layout {
    /// `languages` are the codes in order, each with whether it is the main one.
    pub(super) fn of(shapes: &Shapes, languages: Vec<(String, bool)>) -> Self {
        let mut tables: BTreeMap<String, TableLayout> = BTreeMap::new();
        for texts in shapes.all() {
            let Some((table, column)) = Texts::place_of(&texts.name) else {
                continue;
            };
            tables
                .entry(table.to_owned())
                .or_insert_with(|| TableLayout::of(table))
                .columns
                .insert(column.to_owned(), ColumnLayout::of(&texts.name, column));
        }
        Self {
            languages: LanguagesLayout::of(languages),
            columns: OwnColumns {
                language: LANGUAGE,
                text: TEXT,
                from: FROM,
            },
            tables,
        }
    }
}

impl LanguagesLayout {
    fn of(languages: Vec<(String, bool)>) -> Self {
        let main = languages.iter().find(|(_, is_main)| *is_main);
        Self {
            table: LANGUAGES,
            id: "id",
            code: "code",
            is_main: "is_main",
            main: main.map(|(code, _)| code.clone()),
            all: languages.into_iter().map(|(code, _)| code).collect(),
        }
    }
}

impl TableLayout {
    fn of(table: &str) -> Self {
        Self {
            versions: Versions::name_of(table),
            columns: BTreeMap::new(),
        }
    }
}

impl ColumnLayout {
    fn of(texts: &str, column: &str) -> Self {
        Self {
            texts: texts.to_owned(),
            shown: Versions::column_of(column, SHOWN),
            text: Versions::column_of(column, TEXT),
            from: Versions::column_of(column, FROM),
            status: Versions::column_of(column, STATUS),
        }
    }
}
