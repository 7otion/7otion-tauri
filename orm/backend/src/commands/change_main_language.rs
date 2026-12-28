use tauri::State;

use crate::databases::{Databases, HandleId};
use crate::error::Failure;
use crate::history::Moved;

#[tauri::command]
pub(crate) async fn change_main_language(
    databases: State<'_, Databases>,
    handle: HandleId,
    language: String,
) -> Result<Moved, Failure> {
    Ok(databases
        .handle(handle)
        .await?
        .change_main_language(handle, &language)
        .await?)
}
