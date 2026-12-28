//! SQLite for Tauri, as `@7otion-tauri/orm` speaks to it: one writer connection per database
//! file, which a transaction holds from BEGIN to COMMIT, and read-only connections beside it.

mod closing;
mod commands;
mod config;
mod database;
mod databases;
mod error;
mod held_writer;
mod history;
mod hold;
mod key;
pub mod migrate;
pub mod model;
mod placeholders;
mod registry;
mod released;
mod translate;
mod value;

#[doc(hidden)]
pub mod __private {
    pub use serde;
}

#[cfg(test)]
mod tests;

pub use config::DatabaseConfig;
pub use database::{Database, WriterGuard};
pub use databases::Databases;
pub use error::{Code, Error, Failure, Result};
pub use key::Key;

use tauri::plugin::TauriPlugin;
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Emitter, Listener, Manager, RunEvent, Runtime, WindowEvent};

use std::collections::HashMap;
use std::sync::Arc;

use history::Notice;
use migrate::Migrations;

pub(crate) const CLIENT_HEADER: &str = "x-7otion-client";
const CLIENT_CLOSED: &str = "7otion-ipc://client-closed";
/// Tells the open pages which rows were written by anyone but themselves.
const WRITTEN: &str = "7otion-sqlite://written";

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new().build()
}

/// The plugin, with the migration sets a file may name when it opens.
#[derive(Default)]
pub struct Builder {
    migrations: HashMap<String, Migrations>,
}

impl Builder {
    pub fn new() -> Self {
        Self::default()
    }

    /// A set of migrations under `name`. A file opened with that name, from JavaScript or from
    /// Rust, runs the set before any statement reaches it.
    pub fn migrations(mut self, name: &str, migrations: Migrations) -> Self {
        assert!(
            self.migrations
                .insert(name.to_owned(), migrations)
                .is_none(),
            "migrations {name:?} are registered twice"
        );
        self
    }

    pub fn build<R: Runtime>(self) -> TauriPlugin<R> {
        let migrations = self.migrations;
        tauri::plugin::Builder::new("7otion-sqlite")
            .invoke_handler(tauri::generate_handler![
                commands::load::load,
                commands::run::run,
                commands::begin::begin,
                commands::commit::commit,
                commands::rollback::rollback,
                commands::close::close,
                commands::travel::travel,
                commands::repeat::repeat,
                commands::compare::compare,
                commands::changes::changes,
                commands::steps::steps,
                commands::clear::clear,
                commands::change_main_language::change_main_language,
            ])
            .setup(move |app, _api| {
                let teller = app.clone();
                let notify = move |notice: Notice| {
                    if let Err(error) = teller.emit(WRITTEN, notice) {
                        tracing::error!(%error, "telling the open pages of a write failed");
                    }
                };
                app.manage(
                    Databases::new(app.path().app_data_dir().ok(), migrations)
                        .notifying(Arc::new(notify)),
                );
                let handle = app.clone();
                app.listen(CLIENT_CLOSED, move |event| {
                    let Ok(client) = serde_json::from_str::<String>(event.payload()) else {
                        return;
                    };
                    let app = handle.clone();
                    tauri::async_runtime::spawn(async move {
                        if let Err(error) = app.sqlite().release_owner(&client).await {
                            tracing::error!(%error, client, "releasing a closed client's database handles failed");
                        }
                    });
                });
                Ok(())
            })
            .on_page_load(|webview, payload| {
                if !matches!(payload.event(), PageLoadEvent::Started) {
                    return;
                }

                release_page(webview.app_handle(), webview.label());
            })
            .on_event(|app, event| {
                if let RunEvent::WindowEvent {
                    label,
                    event: WindowEvent::Destroyed,
                    ..
                } = event
                {
                    release_page(app, label);
                }
            })
            .build()
    }
}

/// Lets go of what a page that was replaced, or whose window closed, can no longer release.
fn release_page<R: Runtime>(app: &AppHandle<R>, webview: &str) {
    let app = app.clone();
    let webview = webview.to_owned();
    tauri::async_runtime::spawn(async move {
        if let Err(error) = app.sqlite().release_owner(&webview).await {
            tracing::error!(%error, webview, "releasing a gone page's database handles failed");
        }
    });
}

/// `app.sqlite()`, from anything that can reach the app's managed state.
pub trait SqliteExt<R: Runtime> {
    fn sqlite(&self) -> &Databases;
}

impl<R: Runtime, T: Manager<R>> SqliteExt<R> for T {
    fn sqlite(&self) -> &Databases {
        self.state::<Databases>().inner()
    }
}
