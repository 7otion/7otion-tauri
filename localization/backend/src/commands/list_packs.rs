use tauri::{AppHandle, Runtime};

use crate::blocking;
use crate::error::Result;
use crate::pack;
use crate::paths::languages_folder;

#[tauri::command(rename_all = "snake_case")]
pub async fn list_packs<R: Runtime>(app: AppHandle<R>) -> Result<Vec<serde_json::Value>> {
    blocking::run(move || pack::list(&languages_folder(&app)?)).await
}
