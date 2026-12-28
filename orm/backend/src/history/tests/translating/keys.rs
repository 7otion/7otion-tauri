use serde_json::json;

use super::super::{Destination, Direction, Relations, Story, TempDirectory, clean, reasons, run};
use crate::migrate::{Migration, Schema};
use crate::migrations;

/// Recorded signs, whose key is two columns, and notes that are not recorded.
struct CreateSigns;

impl Migration for CreateSigns {
    const NAME: &'static str = "create_signs";

    fn up(schema: &mut Schema) {
        schema.create("signs", |table| {
            table.text("place").nocase();
            table.integer("number");
            table.text("words").unique().translated();
            table.primary(&["place", "number"]);
            table.recorded();
        });
        schema.create("notes", |table| {
            table.id();
            table.text("body").unique().translated();
        });
    }
}

const TABLES: &[&str] = &[
    "signs",
    "notes",
    "_translation_languages",
    "_translation_texts_signs$words",
    "_translation_texts_notes$body",
    "_translation_shown_signs",
    "_translation_shown_notes",
];

async fn open(directory: &TempDirectory) -> Story {
    let story = Story::open_as(
        directory,
        migrations![CreateSigns],
        TABLES,
        Relations::default,
    )
    .await
    .unwrap();
    for sql in [
        "INSERT INTO _translation_languages (code, is_main) VALUES ('en', 1), ('fr', 0)",
        "INSERT INTO notes (body) VALUES ('Seen')",
    ] {
        story.write(sql).await;
    }
    story
}

#[test]
fn the_texts_of_a_row_with_two_key_columns_follow_it_through_the_history() {
    let directory = TempDirectory::new("translated-two-keys");
    run(async {
        let story = open(&directory).await;
        let made = story
            .write_step("INSERT INTO signs VALUES ('Gate', 1, 'In')")
            .await;
        story
            .write(
                r#"INSERT INTO "_translation_texts_signs$words" VALUES ('Gate', 1, 'fr', 'Entrée', 'In')"#,
            )
            .await;

        for sql in [
            "UPDATE signs SET number = 2",
            "UPDATE signs SET place = 'GATE', words = 'Way in'",
            "DELETE FROM signs",
        ] {
            let before = story.all().await;
            let step = story.write_step(sql).await;
            let after = story.all().await;
            story.undo().await;
            assert_eq!(story.all().await, before, "{sql}");
            story.redo().await;
            assert_eq!(story.all().await, after, "{sql}");
            clean(story.take_back(step).await);
            assert_eq!(story.all().await, before, "{sql}");
        }

        let moved = story.take_back(made).await;
        assert_eq!(reasons(&moved), [("used".into(), "signs".into(), None)]);
        assert_eq!(
            moved["clashes"][0]["others"],
            json!([{
                "table": "_translation_texts_signs$words",
                "key": { "place": "Gate", "number": 1, "$language": "fr" },
            }])
        );
        story
            .repeat(made, Direction::TakeBack, Some("step"))
            .await
            .unwrap();
        assert_eq!(story.all().await["signs"], json!([]));
        assert_eq!(
            story.all().await["_translation_texts_signs$words"],
            json!([])
        );
        story.close().await;
    });
}

#[test]
fn a_language_stays_while_a_table_without_a_history_has_texts_in_it() {
    let directory = TempDirectory::new("translated-outside");
    run(async {
        let story = open(&directory).await;
        story
            .write("INSERT INTO _translation_languages (code) VALUES ('de')")
            .await;
        story
            .write(r#"INSERT INTO "_translation_texts_notes$body" VALUES (1, 'de', 'Gesehen', 'Seen')"#)
            .await;
        let before = story.all().await;

        // Nothing would bring the text back.
        let moved = story.travel(Destination::Undo, false).await.unwrap();
        assert_eq!(
            reasons(&moved),
            [("used".into(), "_translation_languages".into(), None)]
        );
        assert_eq!(story.all().await, before);

        story
            .write(r#"DELETE FROM "_translation_texts_notes$body""#)
            .await;
        story.undo().await;
        assert_eq!(
            story.all().await["_translation_languages"],
            json!([[1, "en", 1], [2, "fr", 0]])
        );
        assert_eq!(
            story.all().await["_translation_shown_notes"],
            json!([[1, "fr", "Seen"]])
        );
        story.close().await;
    });
}
