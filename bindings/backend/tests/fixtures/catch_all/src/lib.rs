use serde::{Deserialize, Serialize};

/// Why a run stopped: a known kind, or what a plugin said.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FailureKind {
    Error,
    TimedOut,
    #[serde(rename = "refused_by_host")]
    Refused,
    #[serde(untagged)]
    Other(String),
}

#[derive(Serialize)]
pub struct Detail {
    pub code: u16,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Reply {
    Done,
    Failed { reason: FailureKind },
    #[serde(untagged)]
    Code(u16),
    #[serde(untagged)]
    Raw(Detail),
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Codec {
    Hevc,
    Av1,
    #[serde(other)]
    Unknown,
}

#[tauri::command]
pub fn run_fail(kind: FailureKind, codec: Codec) -> FailureKind {
    todo!()
}

#[tauri::command]
pub fn run_reply() -> Reply {
    todo!()
}
