use tauri::State;

use crate::databases::{Databases, HandleId};
use crate::error::Failure;
use crate::history::Difference;

#[tauri::command]
pub(crate) async fn changes(
    databases: State<'_, Databases>,
    handle: HandleId,
    step: i64,
) -> Result<Vec<Difference>, Failure> {
    Ok(databases.handle(handle).await?.changes(step).await?)
}
