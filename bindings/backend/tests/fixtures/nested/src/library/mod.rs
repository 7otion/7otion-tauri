pub mod shelf;

pub type Size = u64;

#[derive(serde::Serialize, serde::Deserialize)]
pub enum Kind {
    Video,
    Audio,
}

#[tauri::command]
pub fn shelve(kind: Kind) -> self::shelf::Shelf {
    todo!()
}
