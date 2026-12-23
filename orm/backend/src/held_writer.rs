use std::sync::Arc;

use sqlx::sqlite::SqliteConnection;
use tauri::async_runtime::JoinHandle;
use tokio::sync::OwnedMutexGuard;

use crate::database::{Database, Writer};
use crate::history::Teller;

/// The writer while Rust code holds it. Once it lets go, a transaction left open is rolled back
/// and the open pages are told which rows were written.
pub(crate) struct HeldWriter {
    /// None once let go.
    writer: Option<OwnedMutexGuard<Writer>>,
    teller: Arc<Teller>,
    is_heard: bool,
}

impl HeldWriter {
    pub(crate) fn new(writer: OwnedMutexGuard<Writer>, teller: Arc<Teller>) -> Self {
        Self {
            writer: Some(writer),
            teller,
            is_heard: false,
        }
    }

    /// From here on what is written is told to the open pages.
    pub(crate) async fn listen(&mut self) {
        // Heard before it listens: a call dropped meanwhile stops the listening as it lets go.
        self.is_heard = true;
        let teller = self.teller.clone();
        self.is_heard = match self.connection_mut() {
            Some(connection) => teller.listen(connection).await,
            None => false,
        };
    }

    /// None when the database closed meanwhile.
    pub(crate) fn connection(&self) -> Option<&SqliteConnection> {
        self.writer.as_ref()?.connection.as_ref()
    }

    pub(crate) fn connection_mut(&mut self) -> Option<&mut SqliteConnection> {
        self.writer.as_mut()?.connection.as_mut()
    }

    pub(crate) async fn let_go(mut self) {
        if let Some(ending) = self.start_ending() {
            let _ = ending.await;
        }
    }

    /// On a task of its own, which comes to its end whatever becomes of the call that waits for
    /// it; None when the writer was let go already.
    fn start_ending(&mut self) -> Option<JoinHandle<()>> {
        let writer = self.writer.take()?;
        let teller = self.teller.clone();
        let is_heard = self.is_heard;
        Some(tauri::async_runtime::spawn(async move {
            Self::end(writer, &teller, is_heard).await;
        }))
    }

    async fn end(mut writer: OwnedMutexGuard<Writer>, teller: &Teller, is_heard: bool) {
        let Some(connection) = writer.connection.as_mut() else {
            return;
        };
        if Database::ended(connection).await == Some(false) {
            let _ = sqlx::query("ROLLBACK").execute(&mut *connection).await;
        }
        if is_heard && let Err(error) = teller.tell(connection).await {
            tracing::error!(%error, "telling the open pages of a write failed");
        }
    }
}

impl Drop for HeldWriter {
    fn drop(&mut self) {
        self.start_ending();
    }
}
