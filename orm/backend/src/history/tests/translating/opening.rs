use serde_json::{Value as JsonValue, json};

use super::super::{Relations, Story, TempDirectory, run};
use super::storage::{CreateTranslated, TABLES, relations};
use super::{Text, Translated};
use crate::migrate::{Migration, Migrations, Schema};
use crate::{Code, Error, migrations};

struct CreatePlain;

impl Migration for CreatePlain {
    const NAME: &'static str = "create_plain";

    fn up(schema: &mut Schema) {
        schema.create("plain", |table| {
            table.id();
            table.text("body");
            table.recorded();
        });
    }
}

struct TranslatePlain;

impl Migration for TranslatePlain {
    const NAME: &'static str = "translate_plain";

    fn up(schema: &mut Schema) {
        schema.alter("plain", |table| {
            table.change("body").translated();
        });
    }
}

struct TranslateNothing;

impl Migration for TranslateNothing {
    const NAME: &'static str = "translate_nothing";

    fn up(schema: &mut Schema) {
        schema.alter("plain", |table| {
            table.change("body").not_translated();
        });
    }
}

async fn open_plain(directory: &TempDirectory, set: Migrations) -> Story {
    Story::open_as(directory, set, &["plain"], Relations::default)
        .await
        .unwrap()
}

/// The file with the tables of `Translated`, and no language.
async fn open(directory: &TempDirectory) -> Story {
    Story::open_as(directory, migrations![CreateTranslated], TABLES, relations)
        .await
        .unwrap()
}

/// What `load` tells the page.
async fn told(story: &Story) -> JsonValue {
    serde_json::to_value(story.database.translations().await.unwrap()).unwrap()
}

/// The main language and all of them, as `load` tells them.
async fn languages(story: &Story) -> (JsonValue, JsonValue) {
    let told = told(story).await;
    (
        told["languages"]["main"].clone(),
        told["languages"]["all"].clone(),
    )
}

#[test]
fn the_first_main_language_given_is_kept_and_is_no_step() {
    let directory = TempDirectory::new("main-given");
    run(async {
        let story = open(&directory).await;
        assert_eq!(languages(&story).await, (json!(null), json!([])));
        story
            .write("INSERT INTO projects (title, about, path) VALUES ('Photo', '', 'a')")
            .await;
        story.undo().await;
        let before = story.standing().await;

        story.database.give_main_language("en").await.unwrap();
        assert_eq!(languages(&story).await, (json!("en"), json!(["en"])));
        assert_eq!(story.standing().await, before);

        story.redo().await;
        story.undo().await;
        assert_eq!(story.standing().await, before);
        assert_eq!(languages(&story).await, (json!("en"), json!(["en"])));
        story.database.give_main_language("fr").await.unwrap();
        story.close().await;

        let story = open(&directory).await;
        story.database.give_main_language("fr").await.unwrap();
        assert_eq!(languages(&story).await, (json!("en"), json!(["en"])));
        assert_eq!(story.standing().await, before);
        story.close().await;
    });
}

#[test]
fn a_language_the_file_is_translated_to_is_refused_as_its_main_one() {
    let directory = TempDirectory::new("main-translated");
    run(async {
        let story = open(&directory).await;
        for sql in [
            "INSERT INTO _translation_languages (code) VALUES ('fr')",
            "INSERT INTO projects (title, about, path) VALUES ('Photo', '', 'a')",
            &Text::title(1, "fr").save_sql("Image"),
        ] {
            story.write(sql).await;
        }
        let before = (story.all().await, story.standing().await);

        let refused = story.database.give_main_language("fr").await.unwrap_err();
        assert!(
            matches!(&refused, Error::MainLanguageTranslated { language, .. } if language == "fr"),
            "{refused}"
        );
        assert_eq!(refused.code(), Code::Misuse);
        assert_eq!((story.all().await, story.standing().await), before);
        story.close().await;

        let story = open(&directory).await;
        assert_eq!(languages(&story).await, (json!(null), json!(["fr"])));
        story.database.give_main_language("en").await.unwrap();
        assert_eq!(languages(&story).await, (json!("en"), json!(["en", "fr"])));
        story.close().await;
    });
}

#[test]
fn a_page_with_the_file_open_is_told_of_the_main_language_another_gives_it() {
    let directory = TempDirectory::new("main-told");
    run(async {
        let story = open(&directory).await;
        story.database.give_main_language("en").await.unwrap();
        story.database.give_main_language("en").await.unwrap();
        let notices = story.notices.lock().unwrap().clone();
        assert_eq!(notices.len(), 1);
        assert_eq!(notices[0]["by"], json!(null));
        assert_eq!(
            notices[0]["rows"],
            json!([{
                "table": "_translation_languages", "kind": "created", "key": { "id": 1 },
                "columns": [],
            }])
        );
        story.close().await;
    });
}

#[test]
fn a_main_language_that_is_refused_leaves_the_file_as_it_was() {
    let directory = TempDirectory::new("main-refused");
    run(async {
        let story = open(&directory).await;
        assert!(story.database.give_main_language("").await.is_err());
        assert_eq!(languages(&story).await, (json!(null), json!([])));

        let step = story
            .write_step("INSERT INTO projects (title, about, path) VALUES ('Photo', '', 'a')")
            .await;
        assert_eq!(
            (step, true, false),
            story.standing().await,
            "it records again"
        );
        story.close().await;
    });
}

#[test]
fn a_file_that_translates_nothing_ignores_the_main_language_until_it_does() {
    let directory = TempDirectory::new("main-ignored");
    run(async {
        let story = open_plain(&directory, migrations![CreatePlain]).await;
        story.database.give_main_language("en").await.unwrap();
        assert_eq!(told(&story).await, json!(null));
        story.close().await;

        let story = open_plain(&directory, migrations![CreatePlain, TranslatePlain]).await;
        assert_eq!(languages(&story).await, (json!(null), json!([])));
        story.database.give_main_language("en").await.unwrap();
        assert_eq!(languages(&story).await, (json!("en"), json!(["en"])));
        story.close().await;

        // The table of the languages stays.
        let set = migrations![CreatePlain, TranslatePlain, TranslateNothing];
        let story = open_plain(&directory, set).await;
        assert_eq!(told(&story).await, json!(null));
        story.close().await;
    });
}

#[test]
fn every_name_the_page_needs_is_told() {
    let directory = TempDirectory::new("layout-told");
    run(async {
        let translated = Translated::open(&directory).await;
        assert_eq!(
            told(&translated.story).await,
            json!({
                "languages": {
                    "table": "_translation_languages",
                    "id": "id",
                    "code": "code",
                    "isMain": "is_main",
                    "main": "en",
                    "all": ["en", "fr", "ar"],
                },
                "columns": { "language": "$language", "text": "$text", "from": "$from" },
                "tables": {
                    "lines": {
                        "versions": "_translation_versions_lines",
                        "columns": {
                            "text": {
                                "texts": "_translation_texts_lines$text",
                                "shown": "text$shown",
                                "text": "text$text",
                                "from": "text$from",
                                "status": "text$status",
                            },
                        },
                    },
                    "projects": {
                        "versions": "_translation_versions_projects",
                        "columns": {
                            "about": {
                                "texts": "_translation_texts_projects$about",
                                "shown": "about$shown",
                                "text": "about$text",
                                "from": "about$from",
                                "status": "about$status",
                            },
                            "title": {
                                "texts": "_translation_texts_projects$title",
                                "shown": "title$shown",
                                "text": "title$text",
                                "from": "title$from",
                                "status": "title$status",
                            },
                        },
                    },
                },
            })
        );
        translated.close().await;
    });
}

#[test]
fn the_languages_are_in_the_order_they_were_added_and_keep_their_place() {
    let directory = TempDirectory::new("languages-order");
    run(async {
        let translated = Translated::open_filled(&directory).await;
        translated.translate(&Text::title(1, "fr"), "Image").await;
        let add =
            |code: &str| format!("INSERT INTO _translation_languages (code) VALUES ('{code}')");
        let all = async || languages(&translated.story).await.1;

        translated.write(&add("de")).await;
        let removed = translated
            .write_step("DELETE FROM _translation_languages WHERE code = 'fr'")
            .await;
        assert_eq!(all().await, json!(["en", "ar", "de"]));
        translated.undo().await;
        assert_eq!(all().await, json!(["en", "fr", "ar", "de"]));

        translated.redo().await;
        translated.write(&add("cs")).await;
        translated.take_back(removed).await;
        assert_eq!(all().await, json!(["en", "fr", "ar", "de", "cs"]));

        // The place of the one added last is not given to another.
        let removed = translated
            .write_step("DELETE FROM _translation_languages WHERE code = 'cs'")
            .await;
        translated.write(&add("it")).await;
        assert_eq!(all().await, json!(["en", "fr", "ar", "de", "it"]));
        translated.take_back(removed).await;
        assert_eq!(all().await, json!(["en", "fr", "ar", "de", "cs", "it"]));
        translated.close().await;
    });
}
