use std::sync::Arc;

use sqlx::sqlite::SqliteConnection;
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
    pub(crate) fn new(
        writer: OwnedMutexGuard<Writer>,
        teller: Arc<Teller>,
        is_heard: bool,
    ) -> Self {
        Self {
            writer: Some(writer),
            teller,
            is_heard,
        }
    }

    /// None when the database closed meanwhile.
    pub(crate) fn connection(&self) -> Option<&SqliteConnection> {
        self.writer.as_ref()?.connection.as_ref()
    }

    pub(crate) fn connection_mut(&mut self) -> Option<&mut SqliteConnection> {
        self.writer.as_mut()?.connection.as_mut()
    }

    pub(crate) async fn let_go(mut self) {
        if let Some(writer) = self.writer.take() {
            Self::end(writer, &self.teller, self.is_heard).await;
        }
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
        let Some(writer) = self.writer.take() else {
            return;
        };
        let teller = self.teller.clone();
        let is_heard = self.is_heard;
        tauri::async_runtime::spawn(async move {
            Self::end(writer, &teller, is_heard).await;
        });
    }
}
