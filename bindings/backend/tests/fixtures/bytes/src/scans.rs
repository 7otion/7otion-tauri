use serde::Deserialize;
use tauri_7otion_bindings::*;

#[derive(Deserialize)]
pub struct Scan {
    pub folder: String,
    pub page: Option<u32>,
}

/// Saves a scanned page.
#[tauri::command(rename_all = "snake_case")]
pub async fn save_scan(scan: WithBytes<Scan>) -> Result<String, String> {
    todo!()
}

#[tauri::command]
pub fn play_sound(default: WithBytes<Vec<f32>>) {}
