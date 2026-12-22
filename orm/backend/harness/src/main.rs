use harness::sqlite::migrate::{Migration, Schema};
use harness::sqlite::{Builder, migrations};

/// The one set a test may open a file under, as `notes`.
struct CreateNotes;

impl Migration for CreateNotes {
    const NAME: &'static str = "create_notes";

    fn up(schema: &mut Schema) {
        schema.create("notes", |table| {
            table.id();
            table.text("body");
        });
    }
}

fn main() {
    harness::run(
        Builder::new().migrations("notes", migrations![CreateNotes]),
        |app| app,
    );
}
