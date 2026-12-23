use std::sync::Arc;

use crate::closing::Closing;
use crate::database::Database;
use crate::databases::HandleId;
use crate::error::Result;

/// A handle no longer in the registry, with what it leaves to do.
pub(crate) struct Released {
    pub(crate) handle: HandleId,
    pub(crate) database: Arc<Database>,
    /// When nothing else held the database.
    pub(crate) closing: Option<Closing>,
}

impl Released {
    /// Ends the transactions the handle left open.
    pub(crate) async fn roll_back(&self) {
        let left_open = self.database.release_handle(self.handle).await;
        if left_open > 0 {
            tracing::warn!(database = %self.database.id(), handle = self.handle, left_open, "rolled back transactions their handle left open");
        }
    }

    pub(crate) async fn close(self) -> Result<()> {
        match self.closing {
            Some(closing) => closing.close().await,
            None => Ok(()),
        }
    }
}
