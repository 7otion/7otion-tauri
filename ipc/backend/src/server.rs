use std::collections::HashMap;
use std::collections::hash_map::Entry;
use std::net::{Ipv4Addr, SocketAddr};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use axum::Router;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, Request, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use serde::Deserialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, EventId, EventTarget, Listener, Manager, Runtime};
use tokio::net::TcpListener;
use tokio::sync::mpsc::{self, UnboundedSender};
use tower::ServiceExt;
use tower_http::cors::CorsLayer;
use tower_http::services::ServeFile;

use crate::CLIENT_CLOSED;
use crate::invoke::{Answer, Event, Incoming, dispatch};

static CLIENTS: AtomicU64 = AtomicU64::new(1);

pub struct Config {
    pub port: u16,
    pub origin: String,
    pub window: String,
}

struct Shared<R: Runtime> {
    app: AppHandle<R>,
    origin: String,
    window: String,
}

#[derive(Deserialize)]
struct Asset {
    path: PathBuf,
}

pub fn serve<R: Runtime>(app: AppHandle<R>, config: Config) {
    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, config.port));
    let allowed: HeaderValue = config
        .origin
        .parse()
        .expect("the dev URL's origin is a valid header value");
    let shared = Shared {
        app,
        origin: config.origin,
        window: config.window,
    };
    let router = Router::new()
        .route("/ipc", get(upgrade::<R>))
        .route("/asset", get(asset::<R>))
        .layer(CorsLayer::new().allow_origin(allowed))
        .with_state(shared.clone());

    tauri::async_runtime::spawn(async move {
        let listener = match TcpListener::bind(address).await {
            Ok(listener) => listener,
            Err(error) => {
                eprintln!("[7otion-ipc] cannot listen on {address}: {error}");
                return;
            }
        };
        let bound = listener.local_addr().unwrap_or(address);
        println!(
            "[7otion-ipc] ws://{bound}/ipc answers pages from {}",
            shared.origin
        );
        if let Err(error) = axum::serve(listener, router).await {
            eprintln!("[7otion-ipc] the server stopped: {error}");
        }
    });
}

impl<R: Runtime> Clone for Shared<R> {
    fn clone(&self) -> Self {
        Self {
            app: self.app.clone(),
            origin: self.origin.clone(),
            window: self.window.clone(),
        }
    }
}

impl<R: Runtime> Shared<R> {
    fn allows(&self, headers: &HeaderMap) -> bool {
        let from = |name: header::HeaderName| {
            headers
                .get(name)
                .and_then(|value| value.to_str().ok())
                .is_some_and(|value| {
                    value == self.origin || value.starts_with(&format!("{}/", self.origin))
                })
        };
        from(header::ORIGIN) || from(header::REFERER)
    }
}

async fn upgrade<R: Runtime>(
    State(shared): State<Shared<R>>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    if !shared.allows(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    // A call may carry a file, which the app's own window sends whatever its size.
    ws.max_message_size(usize::MAX)
        .max_frame_size(usize::MAX)
        .on_upgrade(move |socket| session(socket, shared))
}

async fn asset<R: Runtime>(
    State(shared): State<Shared<R>>,
    Query(asset): Query<Asset>,
    request: Request,
) -> Response {
    if !shared.allows(request.headers()) {
        return StatusCode::FORBIDDEN.into_response();
    }
    match ServeFile::new(asset.path).oneshot(request).await {
        Ok(response) => response.into_response(),
        Err(never) => match never {},
    }
}

async fn session<R: Runtime>(socket: WebSocket, shared: Shared<R>) {
    let client = format!("ipc-{}", CLIENTS.fetch_add(1, Ordering::Relaxed));
    converse(socket, &shared, &client).await;
    let _ = shared.app.emit(CLIENT_CLOSED, &client);
}

async fn converse<R: Runtime>(mut socket: WebSocket, shared: &Shared<R>, client: &str) {
    let (tx, mut rx) = mpsc::unbounded_channel::<Answer>();
    if socket
        .send(Message::Text(
            Answer::hello(&shared.window).to_json().into(),
        ))
        .await
        .is_err()
    {
        return;
    }

    let mut subscriptions: HashMap<(String, EventTarget), EventId> = HashMap::new();
    loop {
        tokio::select! {
            incoming = socket.recv() => match incoming {
                Some(Ok(Message::Text(text))) => match serde_json::from_str::<Incoming>(text.as_str()) {
                    Ok(Incoming::Call(call)) => dispatch(&shared.app, &shared.window, &shared.origin, client, call, tx.clone()),
                    Ok(Incoming::Subscribe { subscribe, target }) => {
                        if let Entry::Vacant(entry) = subscriptions.entry((subscribe, target)) {
                            let (name, target) = entry.key();
                            if let Some(id) = forward(&shared.app, name, target, tx.clone()) {
                                entry.insert(id);
                            }
                        }
                    }
                    Ok(Incoming::Unsubscribe { unsubscribe, target }) => {
                        if let Some(id) = subscriptions.remove(&(unsubscribe, target)) {
                            shared.app.unlisten(id);
                        }
                    }
                    Err(error) => {
                        let _ = tx.send(Answer::protocol(error.to_string()));
                    }
                },
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                Some(Ok(_)) => {}
            },
            outgoing = rx.recv() => {
                let Some(answer) = outgoing else { break };
                if socket.send(Message::Text(answer.to_json().into())).await.is_err() {
                    break;
                }
            }
        }
    }
    for id in subscriptions.into_values() {
        shared.app.unlisten(id);
    }
}

fn forward<R: Runtime>(
    app: &AppHandle<R>,
    name: &str,
    target: &EventTarget,
    tx: UnboundedSender<Answer>,
) -> Option<EventId> {
    let event = name.to_owned();
    let subscribed = target.clone();
    let handler = move |emitted: tauri::Event| {
        let _ = tx.send(Answer::Event {
            event: Event {
                event: event.clone(),
                target: subscribed.clone(),
                id: emitted.id(),
                payload: serde_json::from_str(emitted.payload()).unwrap_or(Value::Null),
            },
        });
    };
    match target {
        EventTarget::App => Some(app.listen(name, handler)),
        EventTarget::WebviewWindow { label } => app
            .get_webview_window(label)
            .map(|webview| webview.listen(name, handler)),
        _ => Some(app.listen_any(name, handler)),
    }
}
