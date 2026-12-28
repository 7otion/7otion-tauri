/// What the names of the history's own tables and triggers begin with.
pub(crate) const PREFIX: &str = "_history_";

/// The condition of a statement, in a trigger, that deletes what hangs on a deleted row.
pub(crate) const NOT_MOVING: &str = "(SELECT \"is_moving\" FROM \"_history_state\") = 0";

/// The history's tables. Step 0 is the file before its first step. `redo_id` is the step a redo
/// goes on to, `floor_id` the one no undo goes past, and `open_id` the step of whoever holds
/// the writer, given before it changed anything or made as it does. While `is_moving`, the history
/// itself deletes what hangs on a row that goes, and triggers that would do so stand still.
pub(crate) const TABLES: &[&str] = &[
    "CREATE TABLE \"_history_steps\" (
    \"id\" INTEGER NOT NULL,
    \"parent_id\" INTEGER,
    \"redo_id\" INTEGER,
    PRIMARY KEY (\"id\")
) STRICT",
    "CREATE TABLE \"_history_rows\" (
    \"id\" INTEGER NOT NULL,
    \"step_id\" INTEGER NOT NULL,
    \"table_name\" TEXT NOT NULL,
    \"kind\" TEXT NOT NULL,
    PRIMARY KEY (\"id\")
) STRICT",
    "CREATE INDEX \"_history_rows_step\" ON \"_history_rows\" (\"step_id\")",
    "CREATE TABLE \"_history_values\" (
    \"row_id\" INTEGER NOT NULL,
    \"column_name\" TEXT NOT NULL,
    \"before\" ANY,
    \"after\" ANY,
    PRIMARY KEY (\"row_id\", \"column_name\")
) STRICT, WITHOUT ROWID",
    "CREATE TABLE \"_history_state\" (
    \"id\" INTEGER NOT NULL CHECK (\"id\" = 1),
    \"current_id\" INTEGER NOT NULL,
    \"next_id\" INTEGER NOT NULL,
    \"floor_id\" INTEGER NOT NULL,
    \"open_id\" INTEGER,
    \"is_paused\" INTEGER NOT NULL DEFAULT 0,
    \"is_moving\" INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (\"id\")
) STRICT",
    "INSERT INTO \"_history_steps\" (\"id\") VALUES (0)",
    "INSERT INTO \"_history_state\" (\"id\", \"current_id\", \"next_id\", \"floor_id\") VALUES (1, 0, 1, 0)",
];
