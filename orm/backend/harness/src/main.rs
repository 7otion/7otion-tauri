use std::io::BufRead;

use tauri::WebviewWindowBuilder;
use tauri::test::mock_builder;
use tauri_plugin_7otion_sqlite::migrate::{Migration, Schema};
use tauri_plugin_7otion_sqlite::migrations;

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
    let app = mock_builder()
        .plugin(
            tauri_plugin_7otion_sqlite::Builder::new()
                .migrations("notes", migrations![CreateNotes])
                .build(),
        )
        .plugin(tauri_plugin_7otion_ipc::Builder::new().port(0).build())
        .build(tauri::generate_context!())
        .expect("the mock app builds");

    let _webview = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .expect("the mock webview builds");

    println!("[harness] ready");
    for _ in std::io::stdin().lock().lines() {}
}
