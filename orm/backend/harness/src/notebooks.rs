use harness::sqlite::migrate::{Migration, Migrations, Schema};
use harness::sqlite::migrations;

/// Recorded tables whose keys are UUIDs.
pub fn notebooks() -> Migrations {
    migrations![CreateNotebooks]
}

struct CreateNotebooks;

impl Migration for CreateNotebooks {
    const NAME: &'static str = "create_notebooks";

    fn up(schema: &mut Schema) {
        schema.create("notebooks", |table| {
            table.uuid_id();
            table.text("title").unique();
            table.recorded();
        });
        schema.create("pages", |table| {
            table.uuid_id();
            table.uuid("notebook_id").references("notebooks");
            table.text("text");
            table.recorded();
        });
    }
}
