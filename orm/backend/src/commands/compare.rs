use tauri::State;

use crate::databases::{Databases, HandleId};
use crate::error::Failure;
use crate::history::Difference;

#[tauri::command]
pub(crate) async fn compare(
    databases: State<'_, Databases>,
    handle: HandleId,
    from: i64,
    to: i64,
) -> Result<Vec<Difference>, Failure> {
    Ok(databases.handle(handle).await?.compare(from, to).await?)
}
