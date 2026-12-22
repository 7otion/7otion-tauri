mod state;

pub use state::{PlayerState, Track};

use serde::Deserialize;

#[derive(Deserialize)]
#[serde(tag = "act", rename_all = "snake_case")]
pub enum PlayerAct {
    Pause { on: bool },
    Seek { seconds: f64, exact: bool },
    Stop,
}

#[derive(Deserialize)]
#[serde(try_from = "String")]
pub struct SafePath(std::path::PathBuf);

#[tauri::command]
pub async fn player_act(state: tauri::State<'_, ()>, act: PlayerAct) -> Result<(), String> {
    todo!()
}

#[tauri::command(rename_all = "snake_case")]
pub fn player_open(path: SafePath, start_at: Option<f64>) -> Result<PlayerState, String> {
    todo!()
}
