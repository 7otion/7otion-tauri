use std::fs;
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager, Runtime};

use crate::error::Result;

pub(crate) fn languages_folder<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf> {
    let folder = app.path().app_data_dir()?.join("languages");
    fs::create_dir_all(&folder)?;
    Ok(folder)
}

pub(crate) fn has_extension(path: &Path, extension: &str) -> bool {
    path.extension()
        .is_some_and(|own| own.eq_ignore_ascii_case(extension))
}
