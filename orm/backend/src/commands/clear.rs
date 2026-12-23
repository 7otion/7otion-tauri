use tauri::State;

use crate::database::TxId;
use crate::databases::{Databases, HandleId};
use crate::error::Failure;
use crate::history::Position;

#[tauri::command]
pub(crate) async fn clear(
    databases: State<'_, Databases>,
    handle: HandleId,
    tx: Option<TxId>,
) -> Result<Option<Position>, Failure> {
    Ok(databases.handle(handle).await?.clear(handle, tx).await?)
}
