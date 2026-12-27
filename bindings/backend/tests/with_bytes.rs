#![cfg(feature = "bytes")]

use serde::Deserialize;
use tauri::WebviewWindowBuilder;
use tauri::ipc::{CallbackFn, InvokeBody};
use tauri::test::{INVOKE_KEY, get_ipc_response, mock_builder, mock_context, noop_assets};
use tauri::webview::InvokeRequest;
use tauri_7otion_bindings::WithBytes;

#[derive(Deserialize)]
struct Scan {
    name: String,
}

#[tauri::command]
async fn save_scan(scan: WithBytes<Scan>) -> String {
    format!("{} {:?}", scan.value.name, scan.bytes)
}

/// What the command answers to `body`, with `argument` as the header the generated function sets.
fn answer(argument: Option<&str>, body: InvokeBody) -> Result<String, String> {
    let app = mock_builder()
        .invoke_handler(tauri::generate_handler![save_scan])
        .build(mock_context(noop_assets()))
        .unwrap();
    let webview = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let mut request = InvokeRequest {
        cmd: "save_scan".into(),
        callback: CallbackFn(0),
        error: CallbackFn(1),
        url: "http://tauri.localhost".parse().unwrap(),
        body,
        headers: Default::default(),
        invoke_key: INVOKE_KEY.to_string(),
    };
    if let Some(argument) = argument {
        let argument = argument.parse().unwrap();
        request.headers.insert("argument", argument);
    }
    get_ipc_response(&webview, request)
        .map(|body| body.deserialize().unwrap())
        .map_err(|error| error.as_str().unwrap().to_owned())
}

/// `encodeURIComponent(JSON.stringify({ name: "言の葉 50%.png" }))`.
const NAMED: &str = "%7B%22name%22%3A%22%E8%A8%80%E3%81%AE%E8%91%89%2050%25.png%22%7D";

#[test]
fn the_value_and_the_bytes_arrive() {
    let body = InvokeBody::Raw(vec![0, 137, 255]);
    assert_eq!(
        answer(Some(NAMED), body).unwrap(),
        "言の葉 50%.png [0, 137, 255]"
    );
}

#[test]
fn bytes_sent_as_a_list_arrive_too() {
    let body = InvokeBody::Json(vec![0, 137, 255].into());
    assert_eq!(
        answer(Some(NAMED), body).unwrap(),
        "言の葉 50%.png [0, 137, 255]"
    );
}

#[test]
fn a_call_by_hand_is_told_what_is_missing() {
    let error = answer(None, InvokeBody::Raw(Vec::new())).unwrap_err();
    assert!(error.starts_with("invalid args `scan` for command `save_scan`: nothing came beside"));
    let error = answer(Some("%7B%7D"), InvokeBody::Raw(Vec::new())).unwrap_err();
    assert!(error.contains("missing field `name`"));
}
