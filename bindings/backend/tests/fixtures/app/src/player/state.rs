use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerState {
    pub position: f64,
    pub paused: bool,
    pub tracks: Vec<Track>,
    pub size: (u32, u32),
}

#[derive(Serialize)]
pub struct Track {
    pub id: u32,
    #[serde(rename = "type")]
    pub kind: TrackKind,
    pub title: Option<String>,
    #[serde(rename = "16x9")]
    pub wide: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TrackKind {
    Video,
    Audio,
    Sub,
}
