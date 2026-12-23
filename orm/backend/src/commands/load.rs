use serde::Serialize;
use tauri::ipc::Request;
use tauri::{Runtime, State, Webview};

use crate::CLIENT_HEADER;

use crate::config::DatabaseConfig;
use crate::databases::{Databases, HandleId};
use crate::error::Failure;
use crate::history::Position;

#[derive(Serialize)]
pub(crate) struct Loaded {
    handle: HandleId,
    path: String,
    /// The tables the file keeps the changes of.
    recorded: Vec<String>,
    position: Option<Position>,
}

#[tauri::command]
pub(crate) async fn load<R: Runtime>(
    webview: Webview<R>,
    request: Request<'_>,
    databases: State<'_, Databases>,
    path: String,
    migrations: Option<String>,
    config: Option<DatabaseConfig>,
) -> Result<Loaded, Failure> {
    if config.as_ref().is_some_and(|config| config.key.is_some()) {
        tracing::warn!(
            path,
            "an encryption key was passed from JavaScript: it crosses IPC and stays in webview memory;              supply it from Rust with app.sqlite().load() instead"
        );
    }

    let owner = request
        .headers()
        .get(CLIENT_HEADER)
        .and_then(|client| client.to_str().ok())
        .unwrap_or(webview.label());
    let (handle, database) = databases
        .load_handle(&path, migrations.as_deref(), config, owner)
        .await?;

    Ok(Loaded {
        handle,
        path: database.id().to_owned(),
        recorded: database.recorded(),
        position: database.position().await?,
    })
}
