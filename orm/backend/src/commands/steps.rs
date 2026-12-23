use tauri::State;

use crate::databases::{Databases, HandleId};
use crate::error::Failure;
use crate::history::Listed;

#[tauri::command]
pub(crate) async fn steps(
    databases: State<'_, Databases>,
    handle: HandleId,
) -> Result<Vec<Listed>, Failure> {
    Ok(databases.handle(handle).await?.steps().await?)
}
