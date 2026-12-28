use sqlx::sqlite::SqliteConnection;
use sqlx::{Executor, raw_sql};

use crate::database::Database;
use crate::error::{Code, Error, Result};
use crate::history::Steps;
use crate::hold::Hold;

use super::layout::Layout;
use super::texts::Texts;

const HAS_MAIN: &str =
    "SELECT EXISTS (SELECT 1 FROM \"_translation_languages\" WHERE \"is_main\" = 1)";

const ADD_MAIN: &str = "INSERT INTO \"_translation_languages\" (\"code\", \"is_main\") \
    SELECT ?, 1 WHERE NOT EXISTS (SELECT 1 FROM \"_translation_languages\" WHERE \"is_main\" = 1)";

const READ_LANGUAGES: &str = "SELECT \"code\", \"is_main\" FROM \"_translation_languages\" \
    ORDER BY \"is_main\" DESC, \"id\"";

impl Database {
    /// Makes `code` the main language of a file that translates and has none. It is no step, so
    /// undo leaves it.
    pub(crate) async fn give_main_language(&self, code: &str) -> Result<()> {
        if !self.translates() || self.has_main_language().await? {
            return Ok(());
        }
        let mut writer = self.hold_writer().await?;
        let connection = writer
            .connection_mut()
            .ok_or_else(|| Error::Closed(self.id().to_owned()))?;
        let added = add_main(connection, code).await;
        // One that failed is rolled back as the writer is let go.
        writer.let_go().await;
        added.map_err(|error| match error.code() {
            Code::Unique => Error::MainLanguageTranslated {
                database: self.id().to_owned(),
                language: code.to_owned(),
            },
            _ => error,
        })
    }

    /// What the file translates, and its languages as they are now; none for one that translates
    /// nothing.
    pub(crate) async fn translations(&self) -> Result<Option<Layout>> {
        if !self.translates() {
            return Ok(None);
        }
        let mut reader = self.reader().await?;
        let languages = sqlx::query_as(READ_LANGUAGES)
            .fetch_all(&mut *reader)
            .await?;
        Ok(Some(Layout::of(&self.teller().shapes, languages)))
    }

    fn translates(&self) -> bool {
        let mut shapes = self.teller().shapes.all();
        shapes.any(|shape| Texts::place_of(&shape.name).is_some())
    }

    async fn has_main_language(&self) -> Result<bool> {
        let mut reader = self.reader().await?;
        Ok(sqlx::query_scalar(HAS_MAIN).fetch_one(&mut *reader).await?)
    }
}

async fn add_main(connection: &mut SqliteConnection, code: &str) -> Result<()> {
    (&mut *connection)
        .execute(raw_sql(Hold::Write.begin()))
        .await?;
    Steps(connection).pause(true).await?;
    sqlx::query(ADD_MAIN)
        .bind(code)
        .execute(&mut *connection)
        .await?;
    Steps(connection).pause(false).await?;
    (&mut *connection)
        .execute(raw_sql(Hold::Write.keep()))
        .await?;
    Ok(())
}
