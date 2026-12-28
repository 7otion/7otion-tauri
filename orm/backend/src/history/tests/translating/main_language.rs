use serde_json::{Value as JsonValue, json};

use super::super::{Relations, Story, TempDirectory, clean, run, wire};
use super::unrecorded::CreateNotes;
use super::{Text, Translated};
use crate::{Error, Result, migrations};

impl Translated {
    /// Makes `code` the main language. The rows it wrote.
    async fn change_main(&self, code: &str) -> Result<JsonValue> {
        let moved = self
            .story
            .database
            .change_main_language(self.story.handle, code)
            .await?;
        self.check().await;
        Ok(clean(wire(moved)))
    }
}

#[test]
fn the_main_language_changes_and_changes_back_with_undo() {
    let directory = TempDirectory::new("main-language");
    run(async {
        let translated = Translated::open_filled(&directory).await;
        translated.translate(&Text::title(2, "ar"), "طعام").await;
        translated
            .write("UPDATE projects SET title = 'Image' WHERE id = 2")
            .await;
        // Two projects whose titles are each other's.
        for (text, translation) in [
            (Text::title(1, "fr"), "Image"),
            (Text::title(2, "fr"), "Photo"),
            (Text::about(1, "fr"), "D’une image"),
            (Text::line(1, "fr"), "Bonjour"),
            (Text::title(1, "ar"), "صورة"),
            (Text::line(1, "ar"), "مرحبا"),
        ] {
            translated.translate(&text, translation).await;
        }
        let before = translated.all().await;
        let refused = translated.change_main("fr").await.unwrap_err();
        assert_eq!(
            refused.to_string(),
            "\"fr\" cannot be made the main language while a text has no translation in it; \
             1 have none: lines 2 text. Translate them first"
        );
        for language in ["en", "de"] {
            assert!(matches!(
                translated.change_main(language).await,
                Err(Error::NotTranslatedTo { .. })
            ));
        }
        assert_eq!(translated.all().await, before);
        translated
            .translate(&Text::line(2, "fr"), "Au revoir")
            .await;

        let before = translated.all().await;
        translated.story.notices.lock().unwrap().clear();
        let rows = translated.change_main("fr").await.unwrap();
        let step = translated.story.current().await;
        let written = |table: &str| {
            let rows = rows.as_array().unwrap().iter();
            rows.filter(|row| row["table"] == table).count()
        };
        assert_eq!(written("projects"), 2);
        assert_eq!(written("lines"), 2);
        assert_eq!(written("_translation_languages"), 2);
        {
            let notices = translated.story.notices.lock().unwrap();
            let [notice] = notices.as_slice() else {
                panic!("the other pages are told once: {notices:?}");
            };
            assert_eq!(notice["by"], json!(translated.story.handle));
            assert_eq!(notice["rows"], rows);
        }
        let after = translated.all().await;
        assert_eq!(
            after["projects"],
            json!([[1, "Image", "D’une image", "a"], [2, "Photo", "", "b"]])
        );
        assert_eq!(
            after["lines"],
            json!([[1, 1, "Bonjour"], [2, 1, "Au revoir"]])
        );
        assert_eq!(
            after["_translation_languages"],
            json!([[1, "en", 0], [2, "fr", 1], [3, "ar", 0]])
        );
        for (text, version) in [
            (
                Text::title(1, "en"),
                json!(["Photo", "Photo", "Image", "current"]),
            ),
            (
                Text::title(2, "en"),
                json!(["Image", "Image", "Photo", "current"]),
            ),
            (Text::about(2, "en"), json!(["", null, null, "current"])),
            (
                Text::line(1, "en"),
                json!(["Hello", "Hello", "Bonjour", "current"]),
            ),
            (
                Text::title(1, "ar"),
                json!(["صورة", "صورة", "Image", "current"]),
            ),
            (
                Text::title(2, "ar"),
                json!(["طعام", "طعام", "Cooking", "outdated"]),
            ),
            (
                Text::line(1, "ar"),
                json!(["مرحبا", "مرحبا", "Bonjour", "current"]),
            ),
            (
                Text::line(2, "ar"),
                json!(["Au revoir", null, null, "missing"]),
            ),
        ] {
            assert_eq!(translated.version(&text).await, version);
        }

        translated.undo().await;
        assert_eq!(translated.all().await, before);
        translated.redo().await;
        assert_eq!(translated.all().await, after);
        translated.take_back(step).await;
        assert_eq!(translated.all().await, before);
        translated.undo().await;
        assert_eq!(translated.all().await, after);
        translated.close().await;
    });
}

#[test]
fn the_main_language_of_a_table_that_is_not_recorded_changes_too() {
    let directory = TempDirectory::new("main-language-unrecorded");
    run(async {
        let story = Story::open_as(
            &directory,
            migrations![CreateNotes],
            &["notes"],
            Relations::default,
        )
        .await
        .unwrap();
        for sql in [
            "INSERT INTO _translation_languages (code, is_main) VALUES ('en', 1), ('fr', 0)",
            "INSERT INTO notes (body) VALUES ('Seen'), ('Heard')",
        ] {
            story.write(sql).await;
        }
        let refused = story
            .database
            .change_main_language(story.handle, "fr")
            .await
            .unwrap_err();
        assert!(refused.to_string().contains("notes 1 body, notes 2 body."));

        story
            .write(
                r#"INSERT INTO "_translation_texts_notes$body"
                   VALUES (1, 'fr', 'Heard', 'Seen'), (2, 'fr', 'Seen', 'Heard')"#,
            )
            .await;
        story
            .database
            .change_main_language(story.handle, "fr")
            .await
            .unwrap();
        assert_eq!(
            story
                .rows(
                    r#"SELECT "$language", "id", "body", "body$from", "body$status"
                       FROM "_translation_versions_notes" ORDER BY "id""#
                )
                .await,
            json!([
                ["en", 1, "Seen", "Heard", "current"],
                ["en", 2, "Heard", "Seen", "current"]
            ])
        );
        assert_eq!(
            story.rows("SELECT body FROM notes ORDER BY id").await,
            json!([["Heard"], ["Seen"]])
        );
        story.close().await;
    });
}
