use crate::history::{Kind, NOT_MOVING, differs};
use crate::migrate::quote;

use super::languages::LANGUAGES;
use super::shown::Shown;
use super::translated::Translated;
use super::trigger::Trigger;
use super::{LANGUAGE, PREFIX};

/// The triggers on the languages, for one translated table.
pub(super) struct LanguageTriggers<'t> {
    translated: &'t Translated<'t>,
    shown: Option<&'t Shown<'t>>,
}

impl<'t> LanguageTriggers<'t> {
    pub(super) fn new(translated: &'t Translated<'t>, shown: Option<&'t Shown<'t>>) -> Self {
        Self { translated, shown }
    }

    pub(super) fn all(&self) -> Vec<Trigger> {
        let created = self.shown.map(|shown| self.created(shown));
        let updated = match self.shown {
            Some(shown) => self.updated_with(shown),
            None => self.updated(),
        };
        created
            .into_iter()
            .chain([updated, self.deleted()])
            .collect()
    }

    fn created(&self, shown: &Shown) -> Trigger {
        Trigger {
            condition: Some("NEW.\"is_main\" = 0".to_owned()),
            statements: vec![self.fill_sql(shown)],
            ..self.trigger(Kind::Created)
        }
    }

    /// Where there are no shown texts, only another code matters.
    fn updated(&self) -> Trigger {
        Trigger {
            columns: vec!["code".to_owned()],
            condition: Some(differs("code")),
            statements: self.follow_code().collect(),
            ..self.trigger(Kind::Updated)
        }
    }

    fn updated_with(&self, shown: &Shown) -> Trigger {
        let is_another = differs("code");
        let mut statements = vec![empty_sql(shown)];
        statements.extend(
            self.follow_code()
                .map(|follow| format!("{follow} AND {is_another}")),
        );
        statements.push(format!(
            "{} WHERE NEW.\"is_main\" = 0",
            self.fill_sql(shown)
        ));
        Trigger {
            columns: vec!["code".to_owned(), "is_main".to_owned()],
            condition: Some(format!("{is_another} OR {}", differs("is_main"))),
            statements,
            ..self.trigger(Kind::Updated)
        }
    }

    fn deleted(&self) -> Trigger {
        let texts = self.translated.texts.iter().map(|texts| {
            format!(
                "DELETE FROM {} WHERE {} = OLD.\"code\" AND {NOT_MOVING}",
                quote(&texts.name()),
                quote(LANGUAGE)
            )
        });
        Trigger {
            statements: self.shown.map(empty_sql).into_iter().chain(texts).collect(),
            ..self.trigger(Kind::Deleted)
        }
    }

    /// Gives each column's texts the code their language has now.
    fn follow_code(&self) -> impl Iterator<Item = String> {
        self.translated.texts.iter().map(|texts| {
            let language = quote(LANGUAGE);
            format!(
                "UPDATE {} SET {language} = NEW.\"code\" WHERE {language} = OLD.\"code\"",
                quote(&texts.name())
            )
        })
    }

    /// Adds the shown texts of every row in the language written.
    fn fill_sql(&self, shown: &Shown) -> String {
        let rows = format!("{} AS b", quote(&self.translated.table.name));
        shown.insert_sql(&rows, "b", "NEW.\"code\"")
    }

    fn trigger(&self, kind: Kind) -> Trigger {
        let table = &self.translated.table.name;
        Trigger {
            name: format!("{PREFIX}language_{}_{table}", kind.name()),
            kind,
            table: LANGUAGES.to_owned(),
            columns: Vec::new(),
            condition: None,
            statements: Vec::new(),
        }
    }
}

/// Deletes the shown texts of the language as it was.
fn empty_sql(shown: &Shown) -> String {
    format!(
        "DELETE FROM {} WHERE {} = OLD.\"code\"",
        quote(&shown.name()),
        quote(LANGUAGE)
    )
}
