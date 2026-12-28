use crate::migrate::{Column, Table, Type};

/// The table of the languages a file has, the main one included.
pub(crate) const LANGUAGES: &str = "_translation_languages";

/// Its ids are in the order the languages were added, which one that undo brings back keeps.
pub(crate) fn languages() -> Table {
    let mut id = Column::new("id", Type::Integer);
    id.never_reused();
    let mut code = Column::new("code", Type::Text);
    code.unique();
    code.refuses_empty = true;
    let mut is_main = Column::new("is_main", Type::Boolean);
    is_main.default(false);
    Table {
        name: LANGUAGES.to_owned(),
        primary: vec![id.name.clone()],
        columns: vec![id, code, is_main],
        indexes: Vec::new(),
        is_recorded: false,
        has_rowid: true,
    }
}
