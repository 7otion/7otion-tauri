//! Translated text columns: the hidden tables that hold a table's texts in each language, the
//! triggers that keep them right whoever writes, and the view that reads its rows in one.

mod fault;
mod key;
mod language_triggers;
mod languages;
mod layout;
mod main_language;
mod opening;
mod pointers;
mod row_triggers;
mod rules;
mod shown;
mod text_triggers;
mod texts;
mod translated;
mod trigger;
mod versions;

pub(crate) use fault::fault;
pub(crate) use languages::{LANGUAGES, languages};
pub(crate) use layout::Layout;
pub(crate) use pointers::pointers;
pub(crate) use rules::rules;
pub(crate) use shown::{SHOWN_PREFIX, ruled_column};
pub(crate) use texts::Texts;
pub(crate) use translated::Translated;

/// What the names of the hidden tables, their triggers and the views begin with.
pub(crate) const PREFIX: &str = "_translation_";

/// The hidden tables' column that names the language of a row.
const LANGUAGE: &str = "$language";

/// The column of a texts table that holds the translation.
const TEXT: &str = "$text";

/// The column of a texts table that holds the base text the translation was made from.
const FROM: &str = "$from";

/// Ends the name of the view's column that holds the status of a translation.
const STATUS: &str = "$status";

/// Ends the name a page holds the text to show under.
const SHOWN: &str = "$shown";

/// Whether `name` is one the crate keeps for itself.
pub(crate) fn is_own(name: &str) -> bool {
    name.to_ascii_lowercase().starts_with(PREFIX)
}
