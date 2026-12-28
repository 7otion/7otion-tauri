use serde::Serialize;
use tauri::ipc::Request;
use tauri::{Runtime, State, Webview};

use crate::CLIENT_HEADER;

use crate::config::DatabaseConfig;
use crate::database::Database;
use crate::databases::{Databases, HandleId};
use crate::error::{Failure, Result};
use crate::history::Position;
use crate::translate::Layout;

#[derive(Serialize)]
pub(crate) struct Loaded {
    handle: HandleId,
    path: String,
    /// The app's tables the file keeps the changes of.
    recorded: Vec<String>,
    position: Option<Position>,
    /// None for a file that translates nothing.
    translations: Option<Layout>,
}

impl Loaded {
    async fn of(
        handle: HandleId,
        database: &Database,
        main_language: Option<&str>,
    ) -> Result<Self> {
        if let Some(code) = main_language {
            database.give_main_language(code).await?;
        }
        Ok(Self {
            handle,
            path: database.id().to_owned(),
            recorded: database.recorded(),
            position: database.position().await?,
            translations: database.translations().await?,
        })
    }
}

#[tauri::command]
pub(crate) async fn load<R: Runtime>(
    webview: Webview<R>,
    request: Request<'_>,
    databases: State<'_, Databases>,
    path: String,
    migrations: Option<String>,
    main_language: Option<String>,
    config: Option<DatabaseConfig>,
) -> std::result::Result<Loaded, Failure> {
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

    let loaded = Loaded::of(handle, &database, main_language.as_deref()).await;
    if loaded.is_err() {
        // The page never learns the handle, so it cannot release it.
        let _ = databases.release_handle(handle).await;
    }
    Ok(loaded?)
}
