use std::fs;
use std::path::PathBuf;

use tauri::State;

use crate::Template;
use crate::blocking;
use crate::error::{Error, Result};

#[tauri::command(rename_all = "snake_case")]
pub async fn export_template(template: State<'_, Template>, destination: PathBuf) -> Result<()> {
    let english = template.0.ok_or(Error::NoTemplate)?;
    blocking::run(move || {
        if destination.exists() {
            trash::delete(&destination)?;
        }
        fs::write(&destination, english)?;
        Ok(())
    })
    .await
}
