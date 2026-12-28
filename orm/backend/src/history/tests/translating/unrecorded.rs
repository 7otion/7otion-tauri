use serde_json::json;

use super::super::{Destination, Relations, Story, TempDirectory, run};
use super::{CreateTranslated, TABLES, relations};
use crate::migrate::{Migration, Schema};
use crate::{Error, migrations};

pub(super) struct CreateNotes;

impl Migration for CreateNotes {
    const NAME: &'static str = "create_notes";

    fn up(schema: &mut Schema) {
        schema.create("notes", |table| {
            table.id();
            table.text("body").unique().translated();
        });
    }
}

#[test]
fn a_file_that_translates_and_records_nothing_keeps_no_history() {
    let directory = TempDirectory::new("translated-no-history");
    run(async {
        let story = Story::open_as(
            &directory,
            migrations![CreateNotes],
            &["notes"],
            Relations::default,
        )
        .await
        .unwrap();
        let (database, handle) = (&story.database, story.handle);
        story
            .write("INSERT INTO _translation_languages (code) VALUES ('fr')")
            .await;
        story
            .write("INSERT INTO notes (body) VALUES ('Seen')")
            .await;

        assert_eq!(database.recorded(), Vec::<String>::new());
        assert!(database.position().await.unwrap().is_none());
        assert!(matches!(
            story.travel(Destination::Undo, false).await,
            Err(Error::NoHistory(_))
        ));
        assert!(matches!(database.steps().await, Err(Error::NoHistory(_))));
        assert!(matches!(
            database.clear_history().await,
            Err(Error::NoHistory(_))
        ));

        let tx = database.begin(handle).await.unwrap();
        assert_eq!(database.step_of(handle, tx).await.unwrap(), None);
        // The triggers fire for a replaced row all the same.
        for sql in [
            r#"INSERT INTO "_translation_texts_notes$body" VALUES (1, 'fr', 'Vu', 'Seen')"#,
            "REPLACE INTO notes VALUES (1, 'Heard')",
        ] {
            database.run(handle, sql, vec![], Some(tx)).await.unwrap();
        }
        assert!(database.commit(handle, tx).await.unwrap().is_none());
        assert_eq!(
            story
                .rows(r#"SELECT "body", "body$status" FROM "_translation_versions_notes""#)
                .await,
            json!([["Heard", "missing"]])
        );
        assert_eq!(
            story
                .rows("SELECT current_id, next_id, open_id FROM _history_state")
                .await,
            json!([[0, 1, null]])
        );
        story.close().await;
    });
}

#[test]
fn a_file_that_records_what_it_translates_names_the_app_s_tables_alone() {
    let directory = TempDirectory::new("translated-recorded");
    run(async {
        let story = Story::open_as(
            &directory,
            migrations![CreateTranslated, CreateNotes],
            TABLES,
            relations,
        )
        .await
        .unwrap();
        assert_eq!(story.database.recorded(), ["lines", "projects"]);
        assert_eq!(story.standing().await, (0, false, false));

        let step = story
            .transact(&["INSERT INTO projects (title, about, path) VALUES ('Photo', '', 'a')"])
            .await;
        assert_eq!(story.standing().await, (step, true, false));
        story.close().await;
    });
}
