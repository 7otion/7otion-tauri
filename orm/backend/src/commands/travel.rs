use tauri::State;

use crate::databases::{Databases, HandleId};
use crate::error::Failure;
use crate::history::{Destination, Moved, Relations};

#[tauri::command]
pub(crate) async fn travel(
    databases: State<'_, Databases>,
    handle: HandleId,
    to: Destination,
    relations: Relations,
    leaves_out: bool,
) -> Result<Moved, Failure> {
    Ok(databases
        .handle(handle)
        .await?
        .travel(handle, to, &relations, leaves_out)
        .await?)
}
