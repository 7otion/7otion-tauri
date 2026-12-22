use serde::{Deserialize, Serialize};

#[derive(Serialize)]
#[serde(tag = "kind", content = "detail")]
pub enum Found {
    Missing,
    Located(String),
    Broken { path: String, reason: String },
}

#[derive(Serialize)]
pub enum Install {
    Started,
    Progress(u8, u8),
    Finished { code: i32 },
}

#[derive(Serialize, Deserialize)]
pub struct Empty {}

#[tauri::command]
pub fn find_tool(name: String, empty: Empty) -> (Found, Install) {
    todo!()
}
