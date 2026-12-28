use std::collections::HashMap;

use base64::engine::general_purpose::STANDARD;
use base64::{DecodeError, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tauri::http::{HeaderMap, HeaderName, HeaderValue};
use tauri::ipc::{CallbackFn, InvokeBody, InvokeResponse, InvokeResponseBody};
use tauri::webview::InvokeRequest;
use tauri::{AppHandle, EventTarget, Manager, Runtime, Url};

use crate::CLIENT_HEADER;
use tokio::sync::mpsc::UnboundedSender;

#[derive(Deserialize)]
pub struct Call {
    pub id: u64,
    pub cmd: String,
    #[serde(default = "Call::no_args")]
    pub args: Value,
    /// Bytes in place of `args`, in base64.
    #[serde(default)]
    pub raw: Option<String>,
    #[serde(default)]
    pub headers: HashMap<String, String>,
}

#[derive(Deserialize)]
#[serde(untagged)]
pub enum Incoming {
    Subscribe {
        subscribe: String,
        #[serde(default = "any_target")]
        target: EventTarget,
    },
    Unsubscribe {
        unsubscribe: String,
        #[serde(default = "any_target")]
        target: EventTarget,
    },
    Call(Call),
}

fn any_target() -> EventTarget {
    EventTarget::Any
}

#[derive(Serialize)]
pub struct Event {
    pub event: String,
    pub target: EventTarget,
    pub id: u32,
    pub payload: Value,
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum Answer {
    Hello { hello: Hello },
    Ok { id: u64, ok: Value },
    Raw { id: u64, raw: String },
    Err { id: Option<u64>, err: Value },
    Event { event: Event },
}

#[derive(Serialize)]
pub struct Hello {
    label: String,
    path: PathSeparators,
}

#[derive(Serialize)]
pub struct PathSeparators {
    sep: char,
    delimiter: char,
}

pub fn dispatch<R: Runtime>(
    app: &AppHandle<R>,
    window: &str,
    origin: &str,
    client: &str,
    mut call: Call,
    tx: UnboundedSender<Answer>,
) {
    let id = call.id;
    let body = match call.body() {
        Ok(body) => body,
        Err(error) => {
            let _ = tx.send(Answer::Err {
                id: Some(id),
                err: Value::String(format!(
                    "[7otion-ipc] the raw bytes are not base64: {error}"
                )),
            });
            return;
        }
    };
    let Some(webview) = app.get_webview_window(window) else {
        let _ = tx.send(Answer::Err {
            id: Some(id),
            err: Value::String(format!("[7otion-ipc] the app has no window {window:?}")),
        });
        return;
    };
    let url: Url = origin.parse().expect("an origin is a URL");

    let mut headers = HeaderMap::new();
    for (name, value) in call.headers {
        if let (Ok(name), Ok(value)) = (
            HeaderName::from_bytes(name.as_bytes()),
            HeaderValue::from_str(&value),
        ) {
            headers.insert(name, value);
        }
    }
    headers.insert(
        CLIENT_HEADER,
        HeaderValue::from_str(client).expect("a client name is a valid header value"),
    );

    webview.as_ref().clone().on_message(
        InvokeRequest {
            cmd: call.cmd,
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url,
            body,
            headers,
            invoke_key: app.invoke_key().to_owned(),
        },
        Box::new(move |_webview, _cmd, response, _callback, _error| {
            let answer = match response {
                InvokeResponse::Ok(InvokeResponseBody::Json(json)) => Answer::Ok {
                    id,
                    ok: serde_json::from_str(&json).unwrap_or(Value::Null),
                },
                InvokeResponse::Ok(InvokeResponseBody::Raw(bytes)) => Answer::Raw {
                    id,
                    raw: STANDARD.encode(bytes),
                },
                InvokeResponse::Err(error) => Answer::Err {
                    id: Some(id),
                    err: error.0,
                },
            };
            let _ = tx.send(answer);
        }),
    );
}

impl Call {
    fn no_args() -> Value {
        Value::Object(Map::new())
    }

    fn body(&mut self) -> Result<InvokeBody, DecodeError> {
        match self.raw.take() {
            Some(raw) => STANDARD.decode(raw).map(InvokeBody::Raw),
            None => Ok(InvokeBody::Json(self.args.take())),
        }
    }
}

impl Answer {
    pub fn hello(label: &str) -> Self {
        Self::Hello {
            hello: Hello {
                label: label.to_owned(),
                path: PathSeparators {
                    sep: std::path::MAIN_SEPARATOR,
                    delimiter: if cfg!(windows) { ';' } else { ':' },
                },
            },
        }
    }

    pub fn protocol(message: String) -> Self {
        Self::Err {
            id: None,
            err: Value::String(format!("[7otion-ipc] {message}")),
        }
    }

    pub fn to_json(&self) -> String {
        serde_json::to_string(self).expect("an answer serialises")
    }
}
