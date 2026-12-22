mod error;
mod ids;

use error::Result;
use serde_json::Value as Json;

#[tauri::command]
fn ids(all: ids::Ids, extra: Json) -> Result<ids::Ids> {
    todo!()
}
