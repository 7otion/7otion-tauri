use serde::Serialize;
use tauri::State;

use crate::database::TxId;
use crate::databases::{Databases, HandleId};
use crate::error::Failure;
use crate::history::Position;

#[derive(Serialize)]
pub(crate) struct Committed {
    position: Option<Position>,
}

#[tauri::command]
pub(crate) async fn commit(
    databases: State<'_, Databases>,
    handle: HandleId,
    tx: TxId,
) -> Result<Committed, Failure> {
    let position = databases.handle(handle).await?.commit(handle, tx).await?;
    Ok(Committed { position })
}
