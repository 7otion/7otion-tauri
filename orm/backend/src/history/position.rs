use serde::Serialize;

/// Where a file's history stands, as an open page shows it.
#[derive(Clone, Copy, Debug, Serialize)]
pub(crate) struct Position {
    /// Rises with every one taken of a database, so of two the later is known.
    pub(crate) order: u64,
    pub(crate) current: i64,
    pub(crate) undoable: bool,
    pub(crate) redoable: bool,
}
