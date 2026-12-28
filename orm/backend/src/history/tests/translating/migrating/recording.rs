use serde_json::json;

use super::*;

struct CreateNotes;

impl Migration for CreateNotes {
    const NAME: &'static str = "create_notes";

    fn up(schema: &mut Schema) {
        schema.create("notes", |table| {
            table.id();
            table.text("body");
            table.recorded();
        });
        schema.create("pages", |table| {
            table.id();
            table.text("title").translated();
        });
    }
}

struct MarkBody;

impl Migration for MarkBody {
    const NAME: &'static str = "mark_body";

    fn up(schema: &mut Schema) {
        schema.alter("notes", |table| {
            table.change("body").unique().translated();
        });
    }
}

struct RecordPages;

impl Migration for RecordPages {
    const NAME: &'static str = "record_pages";

    fn up(schema: &mut Schema) {
        schema.alter("pages", |table| table.recorded());
    }
}

#[test]
fn a_column_marked_in_a_recorded_table_is_recorded_from_there() {
    let directory = TempDirectory::new("translated-marked");
    run(async {
        let story = open(&directory, migrations![CreateNotes], &["notes"]).await;
        story
            .write("INSERT INTO notes (body) VALUES ('Seen')")
            .await;
        story.write(ADD_FRENCH).await;
        assert_eq!(
            story.current().await,
            1,
            "the languages are not recorded yet"
        );
        story.write("UPDATE notes SET body = 'Heard'").await;
        story.close().await;

        const NOTES: &[&str] = &[
            "notes",
            "_translation_languages",
            "_translation_texts_notes$body",
            "_translation_shown_notes",
        ];
        let story = open(&directory, migrations![CreateNotes, MarkBody], NOTES).await;
        assert_eq!(
            held(&story).await,
            [
                json!([[1, "Heard"]]),
                json!([[1, "fr", 0]]),
                json!([]),
                json!([[1, "fr", "Heard"]])
            ]
        );
        let before = held(&story).await;
        story
            .write(r#"INSERT INTO "_translation_texts_notes$body" VALUES (1, 'fr', 'Entendu', 'Heard')"#)
            .await;
        story.write("DELETE FROM _translation_languages").await;
        story.undo().await;
        assert_eq!(held(&story).await[3], json!([[1, "fr", "Entendu"]]));
        story.undo().await;
        assert_eq!(held(&story).await, before);
        // A step from before the column was translated.
        story.undo().await;
        assert_eq!(held(&story).await[3], json!([[1, "fr", "Seen"]]));
        story.close().await;
    });
}

#[test]
fn a_translated_table_recorded_later_keeps_the_translations_it_has() {
    let directory = TempDirectory::new("translated-recorded-later");
    run(async {
        const PAGES: &[&str] = &[
            "pages",
            "_translation_languages",
            "_translation_texts_pages$title",
        ];
        let story = open(&directory, migrations![CreateNotes], PAGES).await;
        story.write(ADD_FRENCH).await;
        story
            .write("INSERT INTO pages (title) VALUES ('One')")
            .await;
        story
            .write(r#"INSERT INTO "_translation_texts_pages$title" VALUES (1, 'fr', 'Un', 'One')"#)
            .await;
        let before = held(&story).await;
        story.close().await;

        let story = open(&directory, migrations![CreateNotes, RecordPages], PAGES).await;
        assert_eq!(held(&story).await, before);
        for sql in [
            r#"UPDATE "_translation_texts_pages$title" SET "$text" = 'Une'"#,
            "DELETE FROM pages",
            "DELETE FROM _translation_languages",
        ] {
            story.write(sql).await;
            assert_ne!(held(&story).await, before);
            story.undo().await;
            assert_eq!(held(&story).await, before, "{sql}");
        }
        story.close().await;
    });
}

struct DropProjects;

impl Migration for DropProjects {
    const NAME: &'static str = "drop_projects";

    fn up(schema: &mut Schema) {
        schema.drop("projects");
    }
}

#[test]
fn the_languages_are_recorded_no_more_once_no_recorded_table_is_translated() {
    let directory = TempDirectory::new("translated-dropped");
    run(async {
        let notes = || migrations![CreateNotes, CreateProjects];
        let story = open(&directory, notes(), &["notes"]).await;
        story
            .write("INSERT INTO notes (body) VALUES ('Seen')")
            .await;
        for sql in STEPS {
            story.write(sql).await;
        }
        story.close().await;

        let set = migrations![CreateNotes, CreateProjects, DropProjects];
        let story = open(&directory, set, &["notes"]).await;
        assert_eq!(
            story
                .rows("SELECT DISTINCT table_name FROM _history_rows")
                .await,
            json!([["notes"]])
        );
        assert_eq!(
            story.rows("SELECT code FROM _translation_languages").await,
            json!([["en"], ["fr"]])
        );
        story.write("DELETE FROM _translation_languages").await;
        story.undo().await;
        assert_eq!(story.rows("SELECT * FROM notes").await, json!([]));
        assert_eq!(
            story.rows("SELECT * FROM _translation_languages").await,
            json!([]),
            "what was written unrecorded stays"
        );
        assert!(!story.standing().await.1);
        story.close().await;
    });
}
