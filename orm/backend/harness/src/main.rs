mod cookbook;
mod notebooks;
mod story;

use harness::MockRuntime;
use harness::sqlite::migrate::{Migration, Schema};
use harness::sqlite::model::Executor;
use harness::sqlite::{Builder, SqliteExt, migrations};
use harness::tauri::ipc::{InvokeBody, Request, Response};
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

/// Answers the bytes it was given behind the header `mark`, both raw.
#[command]
fn mark_bytes(request: Request<'_>) -> Result<Response, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("the bytes came as JSON".to_owned());
    };
    let mark = request.headers().get("mark").ok_or("no header came")?;
    Ok(Response::new([mark.as_bytes(), bytes].concat()))
}

/// Bytes among other arguments, which Tauri takes as a list of numbers.
#[command]
fn sum_bytes(bytes: Vec<u8>, more: u32) -> u32 {
    bytes.into_iter().map(u32::from).sum::<u32>() + more
}

fn main() {
    harness::run(
        Builder::new()
            .migrations("notes", migrations![CreateNotes])
            .migrations("cookbook", cookbook::cookbook())
            .migrations("notebooks", notebooks::notebooks())
            .migrations("story", story::story())
            .migrations("leaky-story", story::leaky_story()),
        |app| app.invoke_handler(generate_handler![write_from_rust, mark_bytes, sum_bytes]),
    );
}
