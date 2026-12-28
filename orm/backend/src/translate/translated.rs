use crate::migrate::{Table, View};

use super::key::Key;
use super::language_triggers::LanguageTriggers;
use super::row_triggers::RowTriggers;
use super::shown::Shown;
use super::text_triggers::TextTriggers;
use super::texts::Texts;
use super::versions::Versions;

/// A table with translated columns, and what the file holds for them.
pub(crate) struct Translated<'t> {
    pub(super) table: &'t Table,
    pub(super) key: Key<'t>,
    /// One per translated column, in the table's order.
    pub(super) texts: Vec<Texts<'t>>,
}

impl<'t> Translated<'t> {
    /// None for a table that translates nothing.
    pub(crate) fn of(table: &'t Table) -> Option<Self> {
        let texts: Vec<Texts> = table
            .columns
            .iter()
            .filter(|column| column.translated)
            .zip(1..)
            .map(|(column, number)| Texts::new(table, column, number))
            .collect();
        (!texts.is_empty()).then_some(Self {
            table,
            key: Key(&table.primary),
            texts,
        })
    }

    /// The table of each translated column's texts.
    pub(crate) fn texts_tables(&self) -> Vec<Table> {
        let texts = self.texts.iter();
        texts.map(|texts| texts.table(self.table)).collect()
    }

    /// The table of its shown texts, if it has any.
    pub(crate) fn shown_table(&self) -> Option<Table> {
        self.shown().map(|shown| shown.table())
    }

    /// Fills an empty table of shown texts.
    pub(crate) fn show_sql(&self) -> Option<String> {
        self.shown().map(|shown| shown.show_sql())
    }

    /// The name and SQL of the triggers that keep its hidden tables right.
    pub(crate) fn triggers(&self) -> Vec<(String, String)> {
        let shown = self.shown();
        let mut triggers = RowTriggers::new(self, shown.as_ref()).all();
        if let Some(shown) = &shown {
            triggers.extend(TextTriggers(shown).all());
        }
        triggers.extend(LanguageTriggers::new(self, shown.as_ref()).all());
        triggers
            .into_iter()
            .map(|trigger| {
                let sql = trigger.create_sql();
                (trigger.name, sql)
            })
            .collect()
    }

    /// The view of its rows in each language but the main one.
    pub(crate) fn versions(&self) -> View {
        Versions(self).view()
    }

    /// None when no index holds a translated column.
    pub(super) fn shown(&self) -> Option<Shown<'_>> {
        let texts: Vec<&Texts> = self.texts.iter().filter(|texts| texts.is_shown).collect();
        (!texts.is_empty()).then_some(Shown {
            table: self.table,
            key: self.key,
            texts,
        })
    }
}
