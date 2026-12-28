use crate::history::{Kind, differs};
use crate::migrate::quote;

use super::shown::Shown;
use super::texts::Texts;
use super::trigger::Trigger;
use super::{LANGUAGE, PREFIX, TEXT};

/// The triggers on each texts table whose column has shown texts.
pub(super) struct TextTriggers<'t>(pub(super) &'t Shown<'t>);

impl TextTriggers<'_> {
    pub(super) fn all(&self) -> Vec<Trigger> {
        self.0
            .texts
            .iter()
            .flat_map(|texts| {
                Kind::ALL.map(|kind| Trigger {
                    name: format!("{PREFIX}text_{}_{}", kind.name(), texts.place),
                    kind,
                    table: texts.name(),
                    columns: self.columns(kind),
                    condition: None,
                    statements: self.statements(kind, texts),
                })
            })
            .collect()
    }

    fn columns(&self, kind: Kind) -> Vec<String> {
        if kind != Kind::Updated {
            return Vec::new();
        }
        let own = [LANGUAGE, TEXT].map(str::to_owned);
        self.0.key.0.iter().cloned().chain(own).collect()
    }

    fn statements(&self, kind: Kind, texts: &Texts) -> Vec<String> {
        match kind {
            Kind::Created => vec![self.show_text(texts)],
            Kind::Deleted => vec![self.show_base(texts)],
            Kind::Updated => {
                let is_elsewhere = format!("{} OR {}", self.0.key.differs(), differs(LANGUAGE));
                vec![
                    format!("{} AND ({is_elsewhere})", self.show_base(texts)),
                    self.show_text(texts),
                ]
            }
        }
    }

    fn show_text(&self, texts: &Texts) -> String {
        let text = format!("NEW.{}", quote(TEXT));
        self.show_sql(texts, &text, &text, "NEW")
    }

    /// Shows the base text where a translation was.
    fn show_base(&self, texts: &Texts) -> String {
        let base = format!(
            "(SELECT b.{} FROM {} AS b WHERE {})",
            quote(&texts.column.name),
            quote(&self.0.table.name),
            self.0.key.joins("b", "OLD")
        );
        self.show_sql(texts, &base, "NULL", "OLD")
    }

    /// Shows `text`, of which `translation` is the translation, in the place of `row`, of the texts
    /// table.
    fn show_sql(&self, texts: &Texts, text: &str, translation: &str, row: &str) -> String {
        let language = quote(LANGUAGE);
        let ruled = if texts.is_ruled {
            format!(", {} = {translation}", quote(&texts.ruled_name()))
        } else {
            String::new()
        };
        format!(
            "UPDATE {} SET {} = {text}{ruled} WHERE {} AND {language} = {row}.{language}",
            quote(&self.0.name()),
            quote(&texts.column.name),
            self.0.key.is(row)
        )
    }
}
