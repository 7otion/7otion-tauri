//! Tables with translated columns, as a migration makes them and a file holds them.

mod altering;
mod drift;
mod migrating;
mod refusals;
mod renaming;
mod reshaped;
mod sql;
mod storing;

use super::*;
use reshaped::{Reshaped, then};

/// One translated column in an index, one in none.
struct CreateProjects;

impl Migration for CreateProjects {
    const NAME: &'static str = "create_projects";

    fn up(schema: &mut Schema) {
        schema.create("projects", |table| {
            table.id();
            table.text("title").nocase().unique().translated();
            table.text("about").translated();
            table.text("path");
        });
    }
}

/// Recorded, where the projects are not.
struct CreateLines;

impl Migration for CreateLines {
    const NAME: &'static str = "create_lines";

    fn up(schema: &mut Schema) {
        schema.create("lines", |table| {
            table.id();
            table.text("text").translated();
            table.recorded();
        });
    }
}

const ADD_LANGUAGES: &str =
    "INSERT INTO _translation_languages (code, is_main) VALUES ('en', 1), ('fr', 0), ('ar', 0)";

/// The names in the file that begin with `prefix`, in order.
async fn named(database: &Database, prefix: &str) -> Vec<String> {
    strings(
        database,
        &format!(
            "SELECT name FROM sqlite_schema \
             WHERE substr(name, 1, length('{prefix}')) = '{prefix}' ORDER BY name"
        ),
    )
    .await
}

/// The tables of the rows the history holds, each once.
async fn recorded(database: &Database) -> Vec<String> {
    strings(
        database,
        "SELECT DISTINCT table_name FROM _history_rows ORDER BY table_name",
    )
    .await
}
