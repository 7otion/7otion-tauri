use crate::history::{Kind, NOT_MOVING, differs};
use crate::migrate::quote;

use super::PREFIX;
use super::languages::LANGUAGES;
use super::shown::Shown;
use super::translated::Translated;
use super::trigger::Trigger;

/// The triggers on the app's own table: one of each kind, since the order of the statements in
/// it counts.
pub(super) struct RowTriggers<'t> {
    translated: &'t Translated<'t>,
    shown: Option<&'t Shown<'t>>,
}

impl<'t> RowTriggers<'t> {
    pub(super) fn new(translated: &'t Translated<'t>, shown: Option<&'t Shown<'t>>) -> Self {
        Self { translated, shown }
    }

    pub(super) fn all(&self) -> Vec<Trigger> {
        let created = self.shown.map(|shown| self.created(shown));
        created
            .into_iter()
            .chain([self.updated(), self.deleted()])
            .collect()
    }

    fn created(&self, shown: &Shown) -> Trigger {
        let languages = format!("{} AS l", quote(LANGUAGES));
        let insert = shown.insert_sql(&languages, "NEW", "l.\"code\"");
        Trigger {
            statements: vec![format!("{insert} WHERE l.\"is_main\" = 0")],
            ..self.trigger(Kind::Created)
        }
    }

    fn updated(&self) -> Trigger {
        let mut columns = self.translated.key.0.to_vec();
        if let Some(shown) = self.shown {
            columns.extend(shown.texts.iter().map(|texts| texts.column.name.clone()));
            columns.extend(shown.copied.iter().map(|column| column.name.clone()));
        }
        let changed: Vec<String> = columns.iter().map(|column| differs(column)).collect();

        let mut statements = Vec::new();
        if let Some(shown) = self.shown {
            statements.push(self.follow_sql(&shown.name()));
        }
        for texts in &self.translated.texts {
            statements.push(self.follow_sql(&texts.name()));
        }
        // They are read from the texts under the key these have by then.
        statements.extend(self.shown.map(Shown::update_sql));
        // No update sets a generated column, so none is one of it.
        if let Some(shown) = self.shown
            && shown.copied.iter().any(|column| column.generated.is_some())
        {
            columns.clear();
        }
        Trigger {
            columns,
            condition: Some(changed.join(" OR ")),
            statements,
            ..self.trigger(Kind::Updated)
        }
    }

    fn deleted(&self) -> Trigger {
        let is_row = self.translated.key.is("OLD");
        // The shown texts go first: the texts' own trigger would look for the row that is gone.
        let shown = self
            .shown
            .map(|shown| format!("DELETE FROM {} WHERE {is_row}", quote(&shown.name())));
        let texts = self.translated.texts.iter().map(|texts| {
            let name = quote(&texts.name());
            format!("DELETE FROM {name} WHERE {is_row} AND {NOT_MOVING}")
        });
        Trigger {
            statements: shown.into_iter().chain(texts).collect(),
            ..self.trigger(Kind::Deleted)
        }
    }

    /// Gives the rows of a hidden table the key the row has now.
    fn follow_sql(&self, hidden: &str) -> String {
        let key = self.translated.key;
        let mut sql = format!(
            "UPDATE {} SET {} WHERE {}",
            quote(hidden),
            key.follows(),
            key.is("OLD")
        );
        // Without shown texts the trigger fires for another key alone.
        if self.shown.is_some() {
            sql.push_str(&format!(" AND ({})", key.differs()));
        }
        sql
    }

    fn trigger(&self, kind: Kind) -> Trigger {
        let table = &self.translated.table.name;
        Trigger {
            name: format!("{PREFIX}{}_{table}", kind.name()),
            kind,
            table: table.clone(),
            columns: Vec::new(),
            condition: None,
            statements: Vec::new(),
        }
    }
}
