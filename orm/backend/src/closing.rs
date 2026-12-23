use std::sync::Arc;

use tokio::sync::watch;

use crate::database::Database;
use crate::error::Result;

/// A database no longer in the registry, whose file is not opened again until this drops.
pub(crate) struct Closing {
    database: Arc<Database>,
    /// Nothing is sent: those who wait for the file hear it drop.
    _closed: watch::Sender<()>,
}

impl Closing {
    /// With what tells when the file is closed, by its sender being gone.
    pub(crate) fn new(database: Arc<Database>) -> (Self, watch::Receiver<()>) {
        let (sender, closed) = watch::channel(());
        let closing = Self {
            database,
            _closed: sender,
        };
        (closing, closed)
    }

    pub(crate) async fn close(self) -> Result<()> {
        self.database.close().await?;
        tracing::info!(database = %self.database.id(), "closed");
        Ok(())
    }
}
