use serde_json::json;

use super::super::{Direction, TempDirectory, reasons, run};
use super::{Text, Translated};

#[test]
fn a_translation_is_undone_and_redone_with_what_is_shown() {
    let directory = TempDirectory::new("translate");
    run(async {
        let translated = Translated::open_filled(&directory).await;
        let title = Text::title(1, "fr");
        assert_eq!(
            translated.version(&title).await,
            json!(["Photo", null, null, "missing"])
        );
        translated.translate(&title, "Image").await;
        translated.translate(&title, "Cliché").await;
        let after = translated.all().await;
        assert_eq!(
            translated.version(&title).await,
            json!(["Cliché", "Cliché", "Photo", "current"])
        );

        let told = translated.undo().await;
        assert_eq!(
            told,
            json!([{
                "table": "_translation_texts_projects$title", "kind": "updated",
                "key": { "id": 1, "$language": "fr" }, "columns": ["$text"],
            }])
        );
        assert_eq!(
            translated.version(&title).await,
            json!(["Image", "Image", "Photo", "current"])
        );
        translated.undo().await;
        assert_eq!(
            translated.version(&title).await,
            json!(["Photo", null, null, "missing"])
        );
        translated.redo().await;
        translated.redo().await;
        assert_eq!(translated.all().await, after);
        translated.close().await;
    });
}

#[test]
fn a_translation_is_outdated_until_its_base_text_is_back() {
    let directory = TempDirectory::new("outdated");
    run(async {
        let translated = Translated::open_filled(&directory).await;
        let title = Text::title(1, "fr");
        translated.translate(&title, "Image").await;
        // Only the case differs, which is another text.
        translated
            .write("UPDATE projects SET title = 'photo' WHERE id = 1")
            .await;
        assert_eq!(
            translated.version(&title).await,
            json!(["Image", "Image", "Photo", "outdated"])
        );
        assert_eq!(
            translated.version(&Text::title(1, "ar")).await,
            json!(["photo", null, null, "missing"])
        );
        translated.undo().await;
        assert_eq!(
            translated.version(&title).await,
            json!(["Image", "Image", "Photo", "current"])
        );
        translated.redo().await;
        assert_eq!(
            translated.version(&title).await,
            json!(["Image", "Image", "Photo", "outdated"])
        );
        translated.close().await;
    });
}

#[test]
fn a_translation_taken_back_shows_the_base_text_as_it_is_now() {
    let directory = TempDirectory::new("translation-back");
    run(async {
        let translated = Translated::open_filled(&directory).await;
        let title = Text::title(1, "fr");
        let step = translated.translate(&title, "Image").await;
        translated
            .write("UPDATE projects SET title = 'Picture' WHERE id = 1")
            .await;
        let before = translated.all().await;

        translated.take_back(step).await;
        assert_eq!(
            translated.version(&title).await,
            json!(["Picture", null, null, "missing"])
        );
        translated.undo().await;
        assert_eq!(translated.all().await, before);
        translated.close().await;
    });
}

#[test]
fn a_base_text_taken_back_keeps_the_translation_made_from_it() {
    let directory = TempDirectory::new("base-back");
    run(async {
        let translated = Translated::open_filled(&directory).await;
        let title = Text::title(1, "fr");
        let step = translated
            .write_step("UPDATE projects SET title = 'Picture' WHERE id = 1")
            .await;
        translated.translate(&title, "Image").await;
        let before = translated.all().await;

        translated.take_back(step).await;
        assert_eq!(
            translated.version(&title).await,
            json!(["Image", "Image", "Picture", "outdated"])
        );
        assert_eq!(
            translated.version(&Text::title(1, "ar")).await,
            json!(["Photo", null, null, "missing"])
        );
        let after = translated.all().await;
        translated.undo().await;
        assert_eq!(translated.all().await, before);
        translated.redo().await;
        assert_eq!(translated.all().await, after);

        // The texts still go with their row once the history is done.
        translated
            .transact(&[
                "DELETE FROM lines WHERE project_id = 1",
                "DELETE FROM projects WHERE id = 1",
            ])
            .await;
        translated.close().await;
    });
}

#[test]
fn a_translation_brought_back_meets_a_row_that_has_its_title_now() {
    let directory = TempDirectory::new("translation-taken");
    run(async {
        let translated = Translated::open_filled(&directory).await;
        let first = translated.translate(&Text::title(1, "fr"), "Image").await;
        let with_first = translated.all().await;
        translated.undo().await;
        let second = translated.translate(&Text::title(2, "fr"), "Image").await;
        let with_second = translated.all().await;

        // Going to a step passes through the ones between, so only one of the two is there.
        translated.go_to(first).await;
        assert_eq!(translated.all().await, with_first);
        translated.go_to(second).await;
        assert_eq!(translated.all().await, with_second);

        let moved = translated.repeat(first, Direction::BringBack, None).await;
        assert_eq!(
            reasons(&moved),
            [(
                "taken".into(),
                "_translation_texts_projects$title".into(),
                None
            )]
        );
        assert_eq!(
            moved["clashes"][0]["others"],
            json!([{ "table": "_translation_texts_projects$title", "key": { "id": 2, "$language": "fr" } }])
        );
        assert_eq!(translated.all().await, with_second, "nothing was written");
        translated.close().await;
    });
}

#[test]
fn a_text_without_an_index_is_translated_undone_and_taken_back() {
    let directory = TempDirectory::new("without-index");
    run(async {
        let translated = Translated::open_filled(&directory).await;
        for (text, base) in [
            (Text::about(1, "fr"), "Of a photo"),
            (Text::line(1, "fr"), "Hello"),
        ] {
            let step = translated.translate(&text, "Bonjour").await;
            assert_eq!(
                translated.version(&text).await,
                json!(["Bonjour", "Bonjour", base, "current"])
            );
            translated.undo().await;
            assert_eq!(
                translated.version(&text).await,
                json!([base, null, null, "missing"])
            );
            translated.redo().await;

            let (table, column) = (text.table, text.column);
            translated
                .write(&format!("UPDATE {table} SET {column} = 'Hi' WHERE id = 1"))
                .await;
            assert_eq!(
                translated.version(&text).await,
                json!(["Bonjour", "Bonjour", base, "outdated"])
            );
            translated.take_back(step).await;
            assert_eq!(
                translated.version(&text).await,
                json!(["Hi", null, null, "missing"])
            );
        }
        // An empty base text needs no translation.
        assert_eq!(
            translated.version(&Text::about(2, "fr")).await,
            json!(["", null, null, "current"])
        );
        translated.close().await;
    });
}

#[test]
fn a_translation_taken_back_leaves_the_row_s_others() {
    let directory = TempDirectory::new("other-column");
    run(async {
        let translated = Translated::open_filled(&directory).await;
        let step = translated.translate(&Text::title(1, "fr"), "Image").await;
        translated
            .translate(&Text::about(1, "fr"), "D’une image")
            .await;
        translated.take_back(step).await;
        assert_eq!(
            translated.version(&Text::title(1, "fr")).await,
            json!(["Photo", null, null, "missing"])
        );
        assert_eq!(
            translated.version(&Text::about(1, "fr")).await,
            json!(["D’une image", "D’une image", "Of a photo", "current"])
        );
        translated.close().await;
    });
}

#[test]
fn a_translation_cleared_is_missing_until_that_is_undone() {
    let directory = TempDirectory::new("cleared");
    run(async {
        let translated = Translated::open_filled(&directory).await;
        for (text, base) in [
            (Text::title(1, "fr"), "Photo"),
            (Text::about(1, "fr"), "Of a photo"),
        ] {
            let untranslated = translated.all().await;
            translated.translate(&text, "Image").await;
            let before = translated.all().await;
            let cleared = translated.clear(&text).await;
            assert_eq!(
                translated.version(&text).await,
                json!([base, null, null, "missing"])
            );
            assert_eq!(translated.all().await, untranslated);

            translated.undo().await;
            assert_eq!(translated.all().await, before);
            translated.redo().await;
            assert_eq!(translated.all().await, untranslated);
            translated.take_back(cleared).await;
            assert_eq!(translated.all().await, before);
        }
        translated.close().await;
    });
}

#[test]
fn a_translation_that_is_refused_leaves_nothing() {
    let directory = TempDirectory::new("refused");
    run(async {
        let translated = Translated::open_filled(&directory).await;
        translated.translate(&Text::title(1, "fr"), "Image").await;
        let before = translated.all().await;
        // The first row it writes is taken, the second is refused.
        let twice = r#"INSERT INTO "_translation_texts_projects$title" ("id", "$language", "$text", "$from")
            SELECT "id", 'ar', 'صورة', "title" FROM "projects""#;

        let (database, handle) = (&translated.story.database, translated.story.handle);
        let tx = database.begin(handle).await.unwrap();
        database
            .run(
                handle,
                &Text::title(2, "fr").save_sql("Cuisine"),
                vec![],
                Some(tx),
            )
            .await
            .unwrap();
        let refused = database.run(handle, twice, vec![], Some(tx)).await;
        assert!(refused.unwrap_err().error.to_string().contains("UNIQUE"));
        database.rollback(handle, tx).await.unwrap();
        translated.check().await;
        assert_eq!(translated.all().await, before);

        let refused = database.run(handle, twice, vec![], None).await;
        assert!(refused.is_err());
        translated.check().await;
        assert_eq!(translated.all().await, before);
        translated.close().await;
    });
}
