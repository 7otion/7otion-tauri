use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use tokio::sync::{Mutex, MutexGuard};

use crate::config::DatabaseConfig;
use crate::database::{Database, TxId};
use crate::error::{Error, Result};
use crate::history::Notify;
use crate::migrate::Migrations;
use crate::registry::{Entry, Registry};

/// Identifies one JavaScript `load` of a database.
pub(crate) type HandleId = u64;

/// Every database the app has open, one set of connections per file, and who holds each.
pub struct Databases {
    data_directory: Option<PathBuf>,
    migrations: HashMap<String, Migrations>,
    notify: Option<Notify>,
    registry: Mutex<Registry>,
}

impl Databases {
    pub(crate) fn new(
        data_directory: Option<PathBuf>,
        migrations: HashMap<String, Migrations>,
    ) -> Self {
        Self {
            data_directory,
            migrations,
            notify: None,
            registry: Mutex::default(),
        }
    }

    /// Has `notify` told of every write a page did not make itself.
    pub(crate) fn notifying(mut self, notify: Notify) -> Self {
        self.notify = Some(notify);
        self
    }

    /// Opens `path`, running the named migrations, or attaches to its open connections, and keeps
    /// it open until [`Self::release`] or [`Self::close`]. With no migrations and no config it
    /// attaches whatever the database was opened with; either given must match that.
    pub async fn load(
        &self,
        path: impl AsRef<Path>,
        migrations: Option<&str>,
        config: Option<DatabaseConfig>,
    ) -> Result<Arc<Database>> {
        let path = self.resolve(path.as_ref())?;
        let (mut registry, id) = self.settled(|| Self::identity(&path)).await?;
        let entry = self
            .entry(&mut registry, &path, id, migrations, config)
            .await?;
        entry.held_by_rust = true;
        Ok(entry.database.clone())
    }

    /// Lets go of Rust's hold: the database closes once no JavaScript handle holds it either.
    pub async fn release(&self, id: &str) -> Result<()> {
        let (mut registry, _) = self.settled(|| Ok(id.to_owned())).await?;
        if let Some(entry) = registry.databases.get_mut(id) {
            entry.held_by_rust = false;
        }
        let closing = registry.take_out_unheld(id);
        drop(registry);

        match closing {
            Some(closing) => closing.close().await,
            None => Ok(()),
        }
    }

    /// Closes the database outright, ending every handle to it; closing one not open does nothing.
    pub async fn close(&self, id: &str) -> Result<()> {
        let (mut registry, _) = self.settled(|| Ok(id.to_owned())).await?;
        let closing = registry.take_out(id);
        drop(registry);

        match closing {
            Some(closing) => closing.close().await,
            None => Ok(()),
        }
    }

    pub(crate) async fn load_handle(
        &self,
        path: &str,
        migrations: Option<&str>,
        config: Option<DatabaseConfig>,
        owner: &str,
    ) -> Result<(HandleId, Arc<Database>)> {
        let handle = self.registry.lock().await.reserve(owner);
        let loaded = self
            .load_for(handle, Path::new(path), migrations, config)
            .await;
        if loaded.is_err() {
            self.registry.lock().await.handles.remove(&handle);
        }
        Ok((handle, loaded?))
    }

    async fn load_for(
        &self,
        handle: HandleId,
        path: &Path,
        migrations: Option<&str>,
        config: Option<DatabaseConfig>,
    ) -> Result<Arc<Database>> {
        let path = self.resolve(path)?;
        let (mut registry, id) = self.settled(|| Self::identity(&path)).await?;
        let Some(held) = registry.handles.get_mut(&handle) else {
            // Its owner went while this waited.
            return Err(Error::UnknownHandle(handle));
        };
        held.database_id = Some(id.clone());
        let entry = self
            .entry(&mut registry, &path, id, migrations, config)
            .await?;
        entry.handles.insert(handle);
        entry.database.attach(handle);
        Ok(entry.database.clone())
    }

    pub(crate) async fn handle(&self, handle: HandleId) -> Result<Arc<Database>> {
        let registry = self.registry.lock().await;

        registry
            .handles
            .get(&handle)
            .and_then(|held| registry.databases.get(held.database_id.as_deref()?))
            .map(|entry| entry.database.clone())
            .ok_or(Error::UnknownHandle(handle))
    }

    /// Begins a transaction for `handle`. The wait for the writer may outlast the handle, and
    /// a transaction whose handle is gone could never be ended.
    pub(crate) async fn begin(&self, handle: HandleId) -> Result<TxId> {
        self.handle(handle).await?.begin(handle).await
    }

    /// Releasing a handle twice does nothing.
    pub(crate) async fn release_handle(&self, handle: HandleId) -> Result<()> {
        let released = self.registry.lock().await.release(handle);
        let Some(released) = released else {
            return Ok(());
        };
        released.roll_back().await;
        released.close().await
    }

    /// For a page that is being replaced, or a client that has gone, whose handles will never be
    /// released.
    pub(crate) async fn release_owner(&self, owner: &str) -> Result<()> {
        let released = self.registry.lock().await.release_owner(owner);
        for released in &released {
            released.roll_back().await;
        }
        for released in released {
            // One database that fails to close does not keep the page's others.
            if let Err(error) = released.close().await {
                tracing::error!(owner, %error, "closing what a gone page held failed");
            }
        }
        Ok(())
    }

    /// The registry and the id `identify` gives, once nothing is closing the file of that id.
    /// Asked under the lock: a file another load has just made is found by its own spelling.
    async fn settled(
        &self,
        identify: impl Fn() -> Result<String>,
    ) -> Result<(MutexGuard<'_, Registry>, String)> {
        loop {
            let mut registry = self.registry.lock().await;
            let id = identify()?;
            let Some(mut closed) = registry.closing(&id) else {
                return Ok((registry, id));
            };
            drop(registry);
            // Nothing is sent, so this answers as the sender drops.
            let _ = closed.changed().await;
        }
    }

    async fn entry<'r>(
        &self,
        registry: &'r mut Registry,
        path: &Path,
        id: String,
        migrations: Option<&str>,
        config: Option<DatabaseConfig>,
    ) -> Result<&'r mut Entry> {
        if let Some(entry) = registry.databases.get(&id) {
            if let Some(config) = config
                && !config.opens_like(entry.database.config())
            {
                return Err(Error::ConfigMismatch(id));
            }
            if let Some(given) = migrations
                && entry.migrations.as_deref() != Some(given)
            {
                return Err(Error::MigrationsMismatch {
                    database: id,
                    open: entry.migrations.clone(),
                    given: given.to_owned(),
                });
            }
        } else {
            let set = match migrations {
                Some(name) => Some(
                    self.migrations
                        .get(name)
                        .ok_or_else(|| Error::UnknownMigrations(name.to_owned()))?,
                ),
                None => None,
            };
            let database = Database::open(
                id.clone(),
                path,
                config.unwrap_or_default(),
                set,
                self.notify.clone(),
            )
            .await?;
            tracing::info!(database = %id, "opened");
            registry.databases.insert(
                id.clone(),
                Entry {
                    database: Arc::new(database),
                    handles: HashSet::new(),
                    migrations: migrations.map(str::to_owned),
                    held_by_rust: false,
                },
            );
        }

        Ok(registry
            .databases
            .get_mut(&id)
            .expect("the entry was found or inserted above"))
    }

    fn resolve(&self, path: &Path) -> Result<PathBuf> {
        let resolved = if path.is_absolute() {
            path.to_path_buf()
        } else {
            let data_directory = self
                .data_directory
                .as_ref()
                .ok_or_else(|| Error::NoDataDirectory(path.display().to_string()))?;
            data_directory.join(path)
        };

        if let Some(parent) = resolved.parent() {
            std::fs::create_dir_all(parent)?;
        }
        Ok(resolved)
    }

    /// The canonical path, so two spellings of one file share their connections.
    fn identity(path: &Path) -> Result<String> {
        let canonical = match path.canonicalize() {
            Ok(canonical) => canonical,
            Err(_) => {
                let name = path
                    .file_name()
                    .ok_or_else(|| Error::NoFileName(path.display().to_string()))?;
                let parent = match path.parent() {
                    Some(parent) if !parent.as_os_str().is_empty() => parent,
                    _ => Path::new("."),
                };
                parent.canonicalize()?.join(name)
            }
        };

        Ok(canonical.to_string_lossy().into_owned())
    }
}
