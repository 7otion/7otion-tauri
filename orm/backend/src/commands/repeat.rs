use std::collections::HashMap;

use tauri::State;

use crate::databases::{Databases, HandleId};
use crate::error::Failure;
use crate::history::{Direction, Keep, Moved, Relations};

#[tauri::command]
pub(crate) async fn repeat(
    databases: State<'_, Databases>,
    handle: HandleId,
    step: i64,
    direction: Direction,
    relations: Relations,
    choices: HashMap<String, Keep>,
) -> Result<Moved, Failure> {
    Ok(databases
        .handle(handle)
        .await?
        .repeat(handle, step, direction, &relations, choices)
        .await?)
}
