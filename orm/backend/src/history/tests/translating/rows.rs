use std::time::Duration;

use serde_json::json;
use sqlx::Executor;

use super::super::{Direction, TempDirectory, reasons, run};
use super::{Text, Translated};

#[test]
fn a_deleted_row_comes_back_with_its_translations() {
    let directory = TempDirectory::new("deleted");
    run(async {
        let translated = Translated::open_filled(&directory).await;
        for (text, translation) in [
            (Text::title(2, "fr"), "Cuisine"),
            (Text::title(2, "ar"), "طبخ"),
            (Text::title(1, "fr"), "Image"),
            (Text::line(1, "fr"), "Bonjour"),
            (Text::line(2, "ar"), "وداعا"),
        ] {
            translated.translate(&text, translation).await;
        }

        for statements in [
            &["DELETE FROM projects WHERE id = 2"][..],
            &[
                "DELETE FROM lines WHERE project_id = 1",
                "DELETE FROM projects WHERE id = 1",
            ],
        ] {
            let before = translated.all().await;
            let step = translated.transact(statements).await;
            let after = translated.all().await;
            translated.undo().await;
            assert_eq!(translated.all().await, before);
            translated.redo().await;
            assert_eq!(translated.all().await, after);
            translated.take_back(step).await;
            assert_eq!(translated.all().await, before);
        }
        translated.close().await;
    });
}

#[test]
fn a_row_translated_since_it_was_made_stays_or_goes_with_its_texts() {
    let directory = TempDirectory::new("made-translated");
    run(async {
        let translated = Translated::open_filled(&directory).await;
        let made = translated
            .write_step("INSERT INTO projects (title, about, path) VALUES ('Travel', '', 'c')")
            .await;
        translated.translate(&Text::title(3, "fr"), "Voyage").await;
        let before = translated.all().await;

        let moved = translated.repeat(made, Direction::TakeBack, None).await;
        assert_eq!(reasons(&moved), [("used".into(), "projects".into(), None)]);
        assert_eq!(
            moved["clashes"][0]["others"],
            json!([{ "table": "_translation_texts_projects$title", "key": { "id": 3, "$language": "fr" } }])
        );
        assert_eq!(translated.all().await, before, "nothing was written");

        let moved = translated
            .repeat(made, Direction::TakeBack, Some("step"))
            .await;
        assert_eq!(moved["rows"].as_array().unwrap().len(), 2);
        assert_eq!(
            translated
                .story
                .rows("SELECT id FROM projects ORDER BY id")
                .await,
            json!([[1], [2]])
        );
        translated.undo().await;
        assert_eq!(translated.all().await, before);
        translated.close().await;
    });
}

#[test]
fn a_row_whose_translations_were_cleared_goes_without_a_clash() {
    let directory = TempDirectory::new("made-cleared");
    run(async {
        let translated = Translated::open_filled(&directory).await;
        let without = translated.all().await;
        let made = translated
            .write_step("INSERT INTO projects (title, about, path) VALUES ('Travel', 'Far', 'c')")
            .await;
        for text in [Text::title(3, "fr"), Text::about(3, "ar")] {
            translated.translate(&text, "Voyage").await;
            translated.clear(&text).await;
        }
        let before = translated.all().await;

        translated.take_back(made).await;
        assert_eq!(translated.all().await, without);
        translated.undo().await;
        assert_eq!(translated.all().await, before);
        translated.close().await;
    });
}

#[test]
fn the_texts_follow_a_row_given_another_key() {
    let directory = TempDirectory::new("translated-key");
    run(async {
        let translated = Translated::open_filled(&directory).await;
        translated.translate(&Text::title(1, "fr"), "Image").await;
        translated.translate(&Text::title(2, "fr"), "Cuisine").await;
        translated.translate(&Text::line(1, "fr"), "Bonjour").await;

        for statements in [
            &["UPDATE projects SET id = 7 WHERE id = 2"][..],
            &["UPDATE projects SET id = 8, title = 'Baking' WHERE id = 7"],
            &["UPDATE lines SET id = 5 WHERE id = 1"],
            // Two rows trade their keys.
            &[
                "PRAGMA defer_foreign_keys = ON",
                "UPDATE projects SET id = 9 WHERE id = 1",
                "UPDATE projects SET id = 1 WHERE id = 8",
                "UPDATE projects SET id = 8 WHERE id = 9",
                "UPDATE lines SET project_id = 8",
            ],
        ] {
            let before = translated.all().await;
            let step = translated.transact(statements).await;
            let after = translated.all().await;
            translated.undo().await;
            assert_eq!(translated.all().await, before);
            translated.redo().await;
            assert_eq!(translated.all().await, after);
            translated.take_back(step).await;
            assert_eq!(translated.all().await, before);
            translated.undo().await;
            assert_eq!(translated.all().await, after);
        }
        assert_eq!(
            translated.version(&Text::title(1, "fr")).await,
            json!(["Cuisine", "Cuisine", "Cooking", "outdated"])
        );
        assert_eq!(
            translated.version(&Text::title(8, "fr")).await,
            json!(["Image", "Image", "Photo", "current"])
        );
        assert_eq!(
            translated.version(&Text::line(5, "fr")).await,
            json!(["Bonjour", "Bonjour", "Hello", "current"])
        );
        translated.close().await;
    });
}

#[test]
fn a_base_text_written_by_rust_is_shown_and_its_row_is_told() {
    let directory = TempDirectory::new("translated-rust");
    run(async {
        let translated = Translated::open_filled(&directory).await;
        let story = &translated.story;
        translated.translate(&Text::title(1, "fr"), "Image").await;
        {
            let mut writer = story.database.lock().await.unwrap();
            (&mut *writer)
                .execute(sqlx::raw_sql(
                    "UPDATE projects SET title = 'By Rust' WHERE id = 1",
                ))
                .await
                .unwrap();
        }
        tokio::time::timeout(Duration::from_secs(5), async {
            while story.notices.lock().unwrap().is_empty() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("the pages are told");
        translated.check().await;

        assert_eq!(
            translated.version(&Text::title(1, "ar")).await,
            json!(["By Rust", null, null, "missing"])
        );
        assert_eq!(
            translated.version(&Text::title(1, "fr")).await,
            json!(["Image", "Image", "Photo", "outdated"])
        );
        let notices = std::mem::take(&mut *story.notices.lock().unwrap());
        assert_eq!(notices.len(), 1);
        assert_eq!(
            notices[0]["rows"],
            json!([{
                "table": "projects", "kind": "updated", "key": { "id": 1 }, "columns": ["title"],
            }])
        );
        translated.close().await;
    });
}
