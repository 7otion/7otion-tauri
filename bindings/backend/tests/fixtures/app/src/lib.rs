mod jobs;
mod player;
mod tools;

use serde::Serialize;
use tauri_7otion_bindings::Event;

/// Something went wrong in Rust.
#[derive(Serialize)]
pub struct BackendPanic {
    pub message: String,
    pub place: Option<String>,
}

pub const BACKEND_PANIC: Event<BackendPanic> = Event::new("backend-panic");

/// Says hello.
#[tauri::command]
fn greet() -> String {
    todo!()
}
