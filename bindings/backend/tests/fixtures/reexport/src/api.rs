use std::collections::*;

use crate::{Entry, Label};

#[tauri::command]
pub fn entries() -> Vec<Entry> {
    todo!()
}

#[tauri::command]
pub fn labels() -> HashMap<String, Label> {
    todo!()
}
