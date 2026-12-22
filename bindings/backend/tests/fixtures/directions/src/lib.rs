use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    #[serde(default)]
    pub volume_level: u8,
    pub inner: Inner,
}

#[derive(Serialize, Deserialize)]
pub struct Inner {
    pub on: bool,
}

#[derive(Deserialize)]
#[serde(try_from = "String")]
pub struct Checked(String);

#[tauri::command]
pub fn save_settings(settings: Settings, checked: Checked) {}

#[tauri::command]
pub fn load_settings() -> Settings {
    todo!()
}
