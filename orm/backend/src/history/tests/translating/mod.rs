//! That the storage of translated texts keeps its promises through the history.

mod collation;
mod keys;
mod languages;
mod main_language;
mod migrating;
mod opening;
mod rows;
mod ruled;
mod storage;
mod texts;
mod unrecorded;
mod walking;

use serde_json::{Value as JsonValue, json};

use super::{Direction, Story, TempDirectory, clean};
use crate::database::TxId;
use crate::migrations;
use storage::{CreateTranslated, TABLES, relations};

/// A shown row that is not as the base texts and the translations have it, or that is not there.
const WRONG_SHOWN: &str = r#"WITH wanted AS (
    SELECT b."id", l."code", coalesce(t."$text", b."title") AS "title"
    FROM "projects" AS b
    JOIN "_translation_languages" AS l ON l."is_main" = 0
    LEFT JOIN "_translation_texts_projects$title" AS t ON t."id" = b."id" AND t."$language" = l."code"
), wanted_exactly AS (SELECT "id", "code", "title" COLLATE BINARY FROM wanted),
held_exactly AS (SELECT "id", "$language", "title" COLLATE BINARY FROM "_translation_shown_projects")
SELECT 'wanted', * FROM (SELECT * FROM wanted_exactly EXCEPT SELECT * FROM held_exactly)
UNION ALL
SELECT 'held', * FROM (SELECT * FROM held_exactly EXCEPT SELECT * FROM wanted_exactly)"#;

/// A text whose row or language is gone, or that is in the main language.
const STRAY_TEXTS: &str = r#"WITH texts AS (
    SELECT 'title' AS "column", "id", "$language", "id" IN (SELECT "id" FROM "projects") AS "has_row"
    FROM "_translation_texts_projects$title"
    UNION ALL
    SELECT 'about', "id", "$language", "id" IN (SELECT "id" FROM "projects")
    FROM "_translation_texts_projects$about"
    UNION ALL
    SELECT 'text', "id", "$language", "id" IN (SELECT "id" FROM "lines")
    FROM "_translation_texts_lines$text"
)
SELECT * FROM texts
WHERE NOT "has_row"
    OR "$language" NOT IN (SELECT "code" FROM "_translation_languages" WHERE "is_main" = 0)"#;

/// A story of translated projects, whose storage is checked after everything done to it.
struct Translated {
    story: Story,
}

impl Translated {
    /// English is the main language, beside French and Arabic.
    async fn open(directory: &TempDirectory) -> Self {
        let story = Story::open_as(directory, migrations![CreateTranslated], TABLES, relations)
            .await
            .unwrap();
        let translated = Self { story };
        translated
            .write(
                "INSERT INTO _translation_languages (code, is_main) VALUES ('en', 1), ('fr', 0), ('ar', 0)",
            )
            .await;
        translated
    }

    /// `open`, with two projects, the first of which has two lines.
    async fn open_filled(directory: &TempDirectory) -> Self {
        let translated = Self::open(directory).await;
        translated
            .transact(&[
                "INSERT INTO projects (title, about, path) VALUES ('Photo', 'Of a photo', 'a'), ('Cooking', '', 'b')",
                "INSERT INTO lines (project_id, text) VALUES (1, 'Hello'), (1, 'Goodbye')",
            ])
            .await;
        translated
    }

    async fn close(self) {
        self.story.close().await;
    }

    async fn write(&self, sql: &str) {
        self.story.write(sql).await;
        self.check().await;
    }

    async fn write_step(&self, sql: &str) -> i64 {
        self.write(sql).await;
        self.story.current().await
    }

    /// Several statements in one step, after each of which the shown texts are right.
    async fn transact(&self, statements: &[&str]) -> i64 {
        let (database, handle) = (&self.story.database, self.story.handle);
        let tx = database.begin(handle).await.unwrap();
        for sql in statements {
            database
                .run(handle, sql, vec![], Some(tx))
                .await
                .unwrap_or_else(|failure| panic!("{sql}: {}", failure.error));
            assert_eq!(self.found(WRONG_SHOWN, Some(tx)).await, json!([]), "{sql}");
        }
        database.commit(handle, tx).await.unwrap();
        self.check().await;
        self.story.current().await
    }

    /// Saves a translation of the base text as it is now. The step it made.
    async fn translate(&self, text: &Text<'_>, translation: &str) -> i64 {
        self.write_step(&text.save_sql(translation)).await
    }

    async fn clear(&self, text: &Text<'_>) -> i64 {
        self.write_step(&text.clear_sql()).await
    }

    async fn undo(&self) -> JsonValue {
        let rows = self.story.undo().await;
        self.check().await;
        rows
    }

    async fn redo(&self) -> JsonValue {
        let rows = self.story.redo().await;
        self.check().await;
        rows
    }

    async fn go_to(&self, step: i64) {
        self.story.go_to(step).await;
        self.check().await;
    }

    async fn repeat(&self, step: i64, direction: Direction, choose: Option<&str>) -> JsonValue {
        let moved = self.story.repeat(step, direction, choose).await.unwrap();
        self.check().await;
        moved
    }

    /// Takes back a step that meets no clash.
    async fn take_back(&self, step: i64) {
        clean(self.repeat(step, Direction::TakeBack, None).await);
    }

    async fn all(&self) -> JsonValue {
        self.story.all().await
    }

    /// What is shown for a text, its translation, the base text that was made from, its status.
    async fn version(&self, text: &Text<'_>) -> JsonValue {
        let Text {
            table,
            column,
            id,
            language,
        } = text;
        let rows = self
            .story
            .rows(&format!(
                r#"SELECT "{column}", "{column}$text", "{column}$from", "{column}$status"
                   FROM "_translation_versions_{table}" WHERE "id" = {id} AND "$language" = '{language}'"#
            ))
            .await;
        rows[0].clone()
    }

    async fn check(&self) {
        assert_eq!(self.found(WRONG_SHOWN, None).await, json!([]));
        assert_eq!(self.found(STRAY_TEXTS, None).await, json!([]));
    }

    async fn found(&self, sql: &str, tx: Option<TxId>) -> JsonValue {
        let answer = self
            .story
            .database
            .run(self.story.handle, sql, vec![], tx)
            .await
            .unwrap_or_else(|failure| panic!("{sql}: {}", failure.error));
        json!(answer.rows)
    }
}

/// A translated column of one row, in one language.
struct Text<'t> {
    table: &'t str,
    column: &'t str,
    id: i64,
    language: &'t str,
}

impl<'t> Text<'t> {
    fn title(id: i64, language: &'t str) -> Self {
        Self {
            table: "projects",
            column: "title",
            id,
            language,
        }
    }

    fn about(id: i64, language: &'t str) -> Self {
        Self {
            column: "about",
            ..Self::title(id, language)
        }
    }

    fn line(id: i64, language: &'t str) -> Self {
        Self {
            table: "lines",
            column: "text",
            id,
            language,
        }
    }

    fn save_sql(&self, translation: &str) -> String {
        let Self {
            table,
            column,
            id,
            language,
        } = self;
        format!(
            r#"INSERT INTO "_translation_texts_{table}${column}" ("id", "$language", "$text", "$from")
               SELECT b."id", l."code", '{translation}', b."{column}" FROM "{table}" AS b
               JOIN "_translation_languages" AS l ON l."code" = '{language}' AND l."is_main" = 0
               WHERE b."id" = {id}
               ON CONFLICT ("id", "$language") DO UPDATE SET
                   "$text" = excluded."$text", "$from" = excluded."$from""#
        )
    }

    fn clear_sql(&self) -> String {
        let Self {
            table,
            column,
            id,
            language,
        } = self;
        format!(
            r#"DELETE FROM "_translation_texts_{table}${column}"
               WHERE "id" = {id} AND "$language" = '{language}'"#
        )
    }
}
