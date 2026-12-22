#![cfg(feature = "event")]

use serde::Serialize;
use tauri::{AppHandle, Runtime, Webview, WebviewWindow, Window};
use tauri_7otion_bindings::Event;

#[derive(Serialize)]
struct Pace {
    per_second: f64,
}

const JOB_PACE: Event<Pace> = Event::new("job-pace");
const CLEARED: Event<()> = Event::new("jobs-cleared");

#[test]
fn an_event_keeps_its_name() {
    assert_eq!(JOB_PACE.name(), "job-pace");
    assert_eq!(CLEARED.name(), "jobs-cleared");
}

#[allow(dead_code)]
fn emits_from_every_target<R: Runtime>(
    app: &AppHandle<R>,
    window: &Window<R>,
    webview_window: &WebviewWindow<R>,
    webview: &Webview<R>,
) -> tauri::Result<()> {
    JOB_PACE.emit(app, Pace { per_second: 1.0 })?;
    JOB_PACE.emit(window, Pace { per_second: 1.0 })?;
    JOB_PACE.emit(webview_window, Pace { per_second: 1.0 })?;
    CLEARED.emit(webview, ())
}
