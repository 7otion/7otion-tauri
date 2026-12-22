mod jobs;

use tauri_7otion_bindings::Event;

/// The pace of the job queue changed.
pub const JOB_PACE: Event<jobs::Pace> = Event::new("job-pace");

pub const LIMIT: u32 = 4;
