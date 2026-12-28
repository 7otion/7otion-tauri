use serde_json::json;

use super::super::{TempDirectory, run};
use super::{Text, Translated};

#[test]
fn a_nocase_column_is_found_and_sorted_whatever_the_case_in_every_language() {
    let directory = TempDirectory::new("translated-nocase");
    run(async {
        let translated = Translated::open(&directory).await;
        translated
            .write(
                "INSERT INTO projects (title, about, path) \
                 VALUES ('Photo', 'Photo', 'a'), ('banana', 'banana', 'b'), ('Cherry', 'Cherry', 'c')",
            )
            .await;
        // The title is a shown text, the other column is not.
        for text in [Text::title(2, "fr"), Text::about(2, "fr")] {
            translated.translate(&text, "Zebra").await;
        }
        for text in [Text::title(3, "fr"), Text::about(3, "fr")] {
            translated.translate(&text, "apple").await;
        }

        for column in ["title", "about"] {
            let versions =
                r#"SELECT "id" FROM "_translation_versions_projects" WHERE "$language" = 'fr'"#;
            for (text, id) in [("photo", 1), ("ZEBRA", 2), ("Apple", 3)] {
                assert_eq!(
                    translated
                        .story
                        .rows(&format!("{versions} AND {column} = '{text}'"))
                        .await,
                    json!([[id]]),
                    "{column} is {text}"
                );
            }
            assert_eq!(
                translated
                    .story
                    .rows(&format!("{versions} ORDER BY {column}"))
                    .await,
                json!([[3], [1], [2]]),
                "by {column}"
            );
        }
        translated.close().await;
    });
}

#[test]
fn a_nocase_translation_is_outdated_by_a_change_of_case_and_unique_whatever_its_own() {
    let directory = TempDirectory::new("translated-nocase-status");
    run(async {
        let translated = Translated::open_filled(&directory).await;
        for text in [Text::title(1, "fr"), Text::about(1, "fr")] {
            translated.translate(&text, "Image").await;
        }
        translated
            .write("UPDATE projects SET title = 'photo', about = 'of a photo' WHERE id = 1")
            .await;
        assert_eq!(
            translated.version(&Text::title(1, "fr")).await,
            json!(["Image", "Image", "Photo", "outdated"])
        );
        assert_eq!(
            translated.version(&Text::about(1, "fr")).await,
            json!(["Image", "Image", "Of a photo", "outdated"])
        );

        let (database, handle) = (&translated.story.database, translated.story.handle);
        let taken = Text::title(2, "fr").save_sql("IMAGE");
        assert!(database.run(handle, &taken, vec![], None).await.is_err());
        translated.check().await;
        translated.close().await;
    });
}
