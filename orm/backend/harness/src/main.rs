mod notebooks;
mod story;

use harness::MockRuntime;
use harness::sqlite::migrate::{Migration, Schema};
use harness::sqlite::model::Executor;
use harness::sqlite::{Builder, SqliteExt, migrations};
use harness::tauri::{AppHandle, command, generate_handler};

/// What a test opens a file under as `notes`.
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

/// Rust code writing to a file a page has open, as an app's own command does.
#[command]
async fn write_from_rust(
    app: AppHandle<MockRuntime>,
    path: String,
    statements: Vec<String>,
) -> Result<(), String> {
    let write = async {
        let database = app.sqlite().load(path, None, None).await?;
        let tx = database.transaction().await?;
        for sql in &statements {
            tx.execute(sql, Vec::new()).await?;
        }
        tx.commit().await?;
        app.sqlite().release(database.id()).await
    };
    write
        .await
        .map_err(|error: harness::sqlite::Error| error.to_string())
}

fn main() {
    harness::run(
        Builder::new()
            .migrations("notes", migrations![CreateNotes])
            .migrations("notebooks", notebooks::notebooks())
            .migrations("story", story::story())
            .migrations("leaky-story", story::leaky_story()),
        |app| app.invoke_handler(generate_handler![write_from_rust]),
    );
}
