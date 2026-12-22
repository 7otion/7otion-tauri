use serde::{Deserialize, Serialize};

type Place = [i32; 4];

#[derive(Serialize, Deserialize)]
pub struct Corner([f64; 2]);

#[derive(Serialize, Deserialize)]
pub struct Window {
    pub place: Place,
    pub corners: Vec<Corner>,
    pub key: [u8; 32],
}

#[tauri::command]
pub fn window_place(place: Place, corner: Option<[f64; 2]>, key: [u8; 32]) -> Place {
    todo!()
}

#[tauri::command]
pub fn window_save(window: Window) -> Window {
    todo!()
}
