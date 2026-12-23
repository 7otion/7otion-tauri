use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use tokio::sync::watch;

use crate::closing::Closing;
use crate::database::Database;
use crate::databases::HandleId;
use crate::released::Released;

/// Which databases are open and who holds each. Every command looks here first, so whoever closes
/// a database takes it out and lets the registry go before.
#[derive(Default)]
pub(crate) struct Registry {
    pub(crate) databases: HashMap<String, Entry>,
    pub(crate) handles: HashMap<HandleId, Handle>,
    /// The files being closed, each closed once its sender is gone.
    closing: HashMap<String, watch::Receiver<()>>,
    last_handle: HandleId,
}

pub(crate) struct Entry {
    pub(crate) database: Arc<Database>,
    pub(crate) handles: HashSet<HandleId>,
    /// The set the file was opened under; a later open must name the same one, or none.
    pub(crate) migrations: Option<String>,
    /// Loaded from Rust, which keeps it open until Rust releases or closes it.
    pub(crate) held_by_rust: bool,
}

pub(crate) struct Handle {
    /// None until its file is looked for.
    pub(crate) database_id: Option<String>,
    owner: String,
}

impl Registry {
    /// A handle whose file is still to be opened, so that an owner that goes meanwhile takes it
    /// along.
    pub(crate) fn reserve(&mut self, owner: &str) -> HandleId {
        self.last_handle += 1;
        self.handles.insert(
            self.last_handle,
            Handle {
                database_id: None,
                owner: owner.to_owned(),
            },
        );
        self.last_handle
    }

    /// None when there is nothing left to do for it.
    pub(crate) fn release(&mut self, handle: HandleId) -> Option<Released> {
        let id = self.handles.remove(&handle)?.database_id?;
        let entry = self.databases.get_mut(&id)?;
        entry.handles.remove(&handle);
        let database = entry.database.clone();
        Some(Released {
            handle,
            database,
            closing: self.take_out_unheld(&id),
        })
    }

    pub(crate) fn release_owner(&mut self, owner: &str) -> Vec<Released> {
        let owned: Vec<HandleId> = self
            .handles
            .iter()
            .filter(|(_, held)| held.owner == owner)
            .map(|(handle, _)| *handle)
            .collect();
        owned
            .into_iter()
            .filter_map(|handle| self.release(handle))
            .collect()
    }

    /// The database to be closed, if neither Rust nor a handle holds it.
    pub(crate) fn take_out_unheld(&mut self, id: &str) -> Option<Closing> {
        let entry = self.databases.get(id)?;
        if entry.held_by_rust || !entry.handles.is_empty() {
            return None;
        }
        self.take_out(id)
    }

    /// The database to be closed, every handle to it gone; None for one not open.
    pub(crate) fn take_out(&mut self, id: &str) -> Option<Closing> {
        let entry = self.databases.remove(id)?;
        self.handles
            .retain(|_, held| held.database_id.as_deref() != Some(id));
        let (closing, closed) = Closing::new(entry.database);
        self.closing.insert(id.to_owned(), closed);
        Some(closing)
    }

    /// What tells when the file is closed; None when nothing is closing it.
    pub(crate) fn closing(&mut self, id: &str) -> Option<watch::Receiver<()>> {
        let closed = self.closing.get(id)?;
        if closed.has_changed().is_ok() {
            return Some(closed.clone());
        }
        self.closing.remove(id);
        None
    }
}
