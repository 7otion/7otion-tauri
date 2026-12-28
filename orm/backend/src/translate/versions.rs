use crate::migrate::{Column, View, quote};

use super::languages::LANGUAGES;
use super::texts::Texts;
use super::translated::Translated;
use super::{FROM, LANGUAGE, PREFIX, STATUS, TEXT};

/// The view of a table's rows in each language but the main one: every column with the text to
/// show, then of each translated one the translation, what it was made from and its status.
pub(super) struct Versions<'t>(pub(super) &'t Translated<'t>);

impl Versions<'_> {
    /// The view of the rows of `table`.
    pub(super) fn name_of(table: &str) -> String {
        format!("{PREFIX}versions_{table}")
    }

    /// The view's column that holds `own` of the translated `column`.
    pub(super) fn column_of(column: &str, own: &str) -> String {
        format!("{column}{own}")
    }

    pub(super) fn view(&self) -> View {
        View {
            name: Self::name_of(&self.0.table.name),
            select: format!(
                "SELECT\n    {}\nFROM {}",
                self.columns().join(",\n    "),
                self.sources().join("\n")
            ),
        }
    }

    fn columns(&self) -> Vec<String> {
        let mut columns = vec![format!("l.\"code\" AS {}", quote(LANGUAGE))];
        columns.extend(self.0.table.columns.iter().map(|column| {
            let name = quote(&column.name);
            format!("{} AS {name}", self.value(column))
        }));
        for texts in &self.0.texts {
            let (alias, column) = (&texts.alias, &texts.column.name);
            for own in [TEXT, FROM] {
                let name = quote(&Self::column_of(column, own));
                columns.push(format!("{alias}.{} AS {name}", quote(own)));
            }
            let name = quote(&Self::column_of(column, STATUS));
            columns.push(format!("{} AS {name}", status(texts)));
        }
        columns
    }

    fn value(&self, column: &Column) -> String {
        let name = quote(&column.name);
        if self
            .0
            .shown()
            .is_some_and(|shown| shown.holds(&column.name))
        {
            return format!("s.{name}");
        }
        let texts = self
            .0
            .texts
            .iter()
            .find(|texts| texts.column.name == column.name);
        match texts {
            None => format!("b.{name}"),
            // `coalesce` has no collation of its own.
            Some(texts) if column.nocase => format!("{} COLLATE NOCASE", texts.shown_sql("b")),
            Some(texts) => texts.shown_sql("b"),
        }
    }

    fn sources(&self) -> Vec<String> {
        let key = self.0.key;
        let mut sources = vec![
            format!("{} AS b", quote(&self.0.table.name)),
            format!("JOIN {} AS l ON l.\"is_main\" = 0", quote(LANGUAGES)),
        ];
        if let Some(shown) = self.0.shown() {
            sources.push(format!(
                "JOIN {} AS s ON {} AND s.{} = l.\"code\"",
                quote(&shown.name()),
                key.joins("s", "b"),
                quote(LANGUAGE)
            ));
        }
        let texts = self.0.texts.iter();
        sources.extend(texts.map(|texts| texts.join_sql(key, "b", "l.\"code\"")));
        sources
    }
}

/// An empty base text needs no translation.
fn status(texts: &Texts) -> String {
    let base = format!("b.{}", quote(&texts.column.name));
    let text = format!("{}.{}", texts.alias, quote(TEXT));
    let from = format!("{}.{}", texts.alias, quote(FROM));
    format!(
        "CASE
        WHEN {text} IS NOT NULL AND {from} IS {base} COLLATE BINARY THEN 'current'
        WHEN {text} IS NOT NULL THEN 'outdated'
        WHEN {base} IS NULL OR {base} = '' THEN 'current'
        ELSE 'missing'
    END"
    )
}
