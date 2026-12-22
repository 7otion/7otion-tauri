//! An app's harness as `docs/testing.md` describes it: its own migrations and one command of its own.

use harness::sqlite::migrate::{Migration, Schema};
use harness::sqlite::{Builder, migrations};

struct CreateItems;

impl Migration for CreateItems {
    const NAME: &'static str = "create_items";

    fn up(schema: &mut Schema) {
        schema.create("items", |table| {
            table.id();
            table.text("name");
        });
    }
}

#[harness::tauri::command]
fn shout(text: String) -> String {
    text.to_uppercase()
}

fn main() {
    harness::run(
        Builder::new().migrations("shop", migrations![CreateItems]),
        |app| app.invoke_handler(harness::tauri::generate_handler![shout]),
    );
}
