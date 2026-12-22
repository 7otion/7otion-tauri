#[derive(serde::Serialize)]
pub struct Pace {
    pub per_second: f64,
}

pub const DONE: tauri_7otion_bindings::Event<()> = tauri_7otion_bindings::Event::new("job-done");
