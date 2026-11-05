use std::path::PathBuf;

use tauri::{AppHandle, Runtime};

use crate::blocking;
use crate::error::Result;
use crate::pack;
use crate::paths::languages_folder;

#[tauri::command(rename_all = "snake_case")]
pub async fn install_pack<R: Runtime>(app: AppHandle<R>, path: PathBuf) -> Result<()> {
    blocking::run(move || pack::install(&path, &languages_folder(&app)?)).await
}
