use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use tauri_7otion_bindings::Event;

use crate::player::Track;

/// How a job ended.
#[derive(Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum JobOutcome {
    Done { seconds: f64 },
    Failed { reason: String },
    /// Stopped by the user.
    Cancelled,
}

#[derive(Serialize, Deserialize, Clone, Copy)]
#[serde(rename_all = "snake_case")]
pub enum Pace {
    Slow,
    Normal,
    Fast,
}

#[derive(Serialize)]
pub struct JobProgress {
    pub job_id: u64,
    /// From 0 to 1.
    pub fraction: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    pub tracks: Vec<Track>,
    pub extra: HashMap<String, serde_json::Value>,
    pub meta: Option<serde_json::Value>,
}

pub const JOB_PROGRESS: Event<JobProgress> = Event::new("job-progress");
pub const JOBS_CLEARED: Event<()> = Event::new("jobs-cleared");

#[tauri::command(rename_all = "snake_case")]
pub async fn cancel_job(job_id: u64) -> Result<bool, String> {
    todo!()
}

#[tauri::command]
pub fn set_jobs_pace(app: tauri::AppHandle, pace: Pace) {}

/// Runs a list of jobs in one go, with a long signature that does not fit on one line.
#[tauri::command(rename_all = "snake_case")]
pub fn run_jobs(
    job_ids: Vec<u64>,
    names_by_id: HashMap<String, Vec<String>>,
    pace: Option<Pace>,
    default: bool,
) -> Result<Vec<Option<JobOutcome>>, String> {
    todo!()
}
