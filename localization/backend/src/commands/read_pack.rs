use std::path::PathBuf;

use crate::blocking;
use crate::error::Result;
use crate::pack::LanguagePack;

#[tauri::command(rename_all = "snake_case")]
pub async fn read_pack(path: PathBuf) -> Result<serde_json::Value> {
    blocking::run(move || Ok(LanguagePack::read(&path)?.table)).await
}
