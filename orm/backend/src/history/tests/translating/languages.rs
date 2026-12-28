use serde_json::json;

use super::super::{Direction, TempDirectory, reasons, run};
use super::{Text, Translated};

const ADD_GERMAN: &str = "INSERT INTO _translation_languages (code) VALUES ('de')";

#[test]
fn a_language_added_is_undone_and_redone() {
    let directory = TempDirectory::new("language-added");
    run(async {
        let translated = Translated::open_filled(&directory).await;
        let before = translated.all().await;
        let added = translated.write_step(ADD_GERMAN).await;
        let after = translated.all().await;
        assert_eq!(
            translated.version(&Text::title(1, "de")).await,
            json!(["Photo", null, null, "missing"])
        );
        translated.undo().await;
        assert_eq!(translated.all().await, before);
        translated.redo().await;
        assert_eq!(translated.all().await, after);

        translated.translate(&Text::title(1, "de"), "Bild").await;
        let moved = translated.repeat(added, Direction::TakeBack, None).await;
        assert_eq!(
            reasons(&moved),
            [("used".into(), "_translation_languages".into(), None)]
        );
        translated
            .repeat(added, Direction::TakeBack, Some("step"))
            .await;
        assert_eq!(translated.all().await, before);
        translated.close().await;
    });
}

#[test]
fn a_language_whose_texts_were_cleared_goes_without_a_clash() {
    let directory = TempDirectory::new("language-cleared");
    run(async {
        let translated = Translated::open_filled(&directory).await;
        let without = translated.all().await;
        let added = translated.write_step(ADD_GERMAN).await;
        for text in [Text::title(1, "de"), Text::line(1, "de")] {
            translated.translate(&text, "Bild").await;
            translated.clear(&text).await;
        }
        translated.take_back(added).await;
        assert_eq!(translated.all().await, without);
        translated.close().await;
    });
}

#[test]
fn a_language_removed_comes_back_with_its_texts() {
    let directory = TempDirectory::new("language-removed");
    run(async {
        let translated = Translated::open_filled(&directory).await;
        for (text, translation) in [
            (Text::title(1, "fr"), "Image"),
            (Text::about(2, "fr"), "De la cuisine"),
            (Text::line(1, "fr"), "Bonjour"),
            (Text::title(1, "ar"), "صورة"),
        ] {
            translated.translate(&text, translation).await;
        }
        let before = translated.all().await;
        let removed = translated
            .write_step("DELETE FROM _translation_languages WHERE code = 'fr'")
            .await;
        let after = translated.all().await;
        translated.undo().await;
        assert_eq!(translated.all().await, before);
        translated.redo().await;
        assert_eq!(translated.all().await, after);

        // Taken back, it shows the base text as it is now.
        translated
            .write("UPDATE projects SET title = 'Meals' WHERE id = 2")
            .await;
        translated.take_back(removed).await;
        assert_eq!(
            translated.version(&Text::title(1, "fr")).await,
            json!(["Image", "Image", "Photo", "current"])
        );
        assert_eq!(
            translated.version(&Text::title(2, "fr")).await,
            json!(["Meals", null, null, "missing"])
        );
        translated.close().await;
    });
}

#[test]
fn the_texts_follow_a_language_given_another_code() {
    let directory = TempDirectory::new("language-code");
    run(async {
        let translated = Translated::open_filled(&directory).await;
        translated.translate(&Text::title(1, "fr"), "Image").await;
        translated.translate(&Text::line(1, "fr"), "Bonjour").await;
        let before = translated.all().await;
        let step = translated
            .write_step("UPDATE _translation_languages SET code = 'fr-CA' WHERE code = 'fr'")
            .await;
        let after = translated.all().await;
        assert_eq!(
            translated.version(&Text::title(1, "fr-CA")).await,
            json!(["Image", "Image", "Photo", "current"])
        );
        translated.undo().await;
        assert_eq!(translated.all().await, before);
        translated.redo().await;
        assert_eq!(translated.all().await, after);
        translated.take_back(step).await;
        assert_eq!(translated.all().await, before);
        translated.close().await;
    });
}
