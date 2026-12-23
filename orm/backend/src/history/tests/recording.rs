use serde_json::json;

use super::{CreateStory, Story, TempDirectory, run};
use crate::{Error, migrations};

#[test]
fn a_statement_is_a_step_and_undo_and_redo_go_over_it() {
    let directory = TempDirectory::new("statement");
    run(async {
        let story = Story::open(&directory).await;
        assert_eq!(story.standing().await, (0, false, false));

        story
            .write("INSERT INTO scenes (title) VALUES ('One')")
            .await;
        let made = story.all().await;
        assert_eq!(story.standing().await, (1, true, false));
        story.write("UPDATE scenes SET title = 'Two'").await;
        let renamed = story.all().await;

        assert_eq!(
            story.undo().await,
            json!([{ "table": "scenes", "kind": "updated", "key": { "id": 1 }, "columns": ["title"] }])
        );
        assert_eq!(story.all().await, made);
        assert_eq!(story.standing().await, (1, true, true));

        assert_eq!(story.undo().await[0]["kind"], "deleted");
        assert_eq!(story.rows("SELECT * FROM scenes").await, json!([]));
        assert_eq!(story.standing().await, (0, false, true));
        assert_eq!(story.undo().await, json!([]), "nothing is left to undo");

        story.redo().await;
        story.redo().await;
        assert_eq!(story.all().await, renamed);
        assert_eq!(story.redo().await, json!([]), "nothing is left to redo");
        story.close().await;
    });
}

#[test]
fn values_come_back_exactly_as_they_were() {
    let directory = TempDirectory::new("exact");
    run(async {
        let story = Story::open(&directory).await;
        story
            .write("INSERT INTO scenes (title, length, art) VALUES ('It''s \"one\"', 0.1 + 0.2, x'00FF27')")
            .await;
        story
            .write(
                "INSERT INTO scenes (title, length, updated_at) VALUES ('', 3.0, 9007199254740993)",
            )
            .await;
        let exact = "SELECT id, title, quote(length), typeof(length), hex(art), quote(updated_at), \
                     length = 0.1 + 0.2 FROM scenes ORDER BY id";
        let before = story.rows(exact).await;

        story.write("DELETE FROM scenes").await;
        story.undo().await;
        assert_eq!(story.rows(exact).await, before);
        story.close().await;
    });
}

#[test]
fn a_transaction_is_one_step_whatever_it_writes() {
    let directory = TempDirectory::new("transaction");
    run(async {
        let story = Story::open(&directory).await;
        let empty = story.all().await;
        let step = story
            .transact(&[
                "INSERT INTO places (name) VALUES ('Harbour')",
                "INSERT INTO scenes (title, place_id) VALUES ('One', 1)",
                "INSERT INTO lines (scene_id, text) VALUES (1, 'a'), (1, 'b'), (1, 'c')",
                "UPDATE lines SET answers_id = CASE id WHEN 1 THEN 2 WHEN 2 THEN 1 END",
                "INSERT INTO shots (line_id) VALUES (1), (2)",
                "INSERT INTO tags (scene_id, name) VALUES (1, 'night')",
            ])
            .await;
        assert_eq!(story.current().await, step);
        let full = story.all().await;

        // Lines that answer each other go and come back together.
        story
            .transact(&[
                "DELETE FROM shots",
                "DELETE FROM tags",
                "PRAGMA defer_foreign_keys = ON",
                "DELETE FROM lines",
                "DELETE FROM scenes",
            ])
            .await;
        story.undo().await;
        assert_eq!(story.all().await, full);
        story.undo().await;
        assert_eq!(story.all().await, empty);
        story.redo().await;
        assert_eq!(story.all().await, full);
        story.close().await;
    });
}

#[test]
fn what_changes_nothing_or_is_rolled_back_makes_no_step() {
    let directory = TempDirectory::new("nothing");
    run(async {
        let story = Story::open(&directory).await;
        story
            .write("INSERT INTO places (name) VALUES ('Harbour')")
            .await;
        story.write("UPDATE places SET name = name").await;
        story
            .write("INSERT INTO pictures (file) VALUES ('a.png')")
            .await;
        assert_eq!(story.current().await, 1);

        let tx = story.database.begin(story.handle).await.unwrap();
        story
            .database
            .run(story.handle, "DELETE FROM places", vec![], Some(tx))
            .await
            .unwrap();
        story.database.rollback(story.handle, tx).await.unwrap();
        assert_eq!(story.standing().await, (1, true, false));

        story
            .transact(&[
                "INSERT INTO places (name) VALUES ('Attic')",
                "SAVEPOINT s",
                "INSERT INTO places (name) VALUES ('Cellar')",
                "ROLLBACK TO s",
                "RELEASE s",
            ])
            .await;
        let rows = story.undo().await;
        assert_eq!(rows.as_array().unwrap().len(), 1);

        // Letter case is a change, though the column compares without it.
        story.write("UPDATE places SET name = 'HARBOUR'").await;
        story.undo().await;
        assert_eq!(
            story.rows("SELECT name FROM places").await,
            json!([["Harbour"]])
        );
        story.close().await;
    });
}

#[test]
fn a_replaced_row_and_a_changed_key_are_recorded_whole() {
    let directory = TempDirectory::new("replace");
    run(async {
        let story = Story::open(&directory).await;
        story
            .write("INSERT INTO scenes (title) VALUES ('One')")
            .await;
        story
            .write("INSERT INTO tags (scene_id, name, sort) VALUES (1, 'night', 1), (1, 'rain', 2)")
            .await;
        let before = story.all().await;

        story
            .write("INSERT OR REPLACE INTO tags (scene_id, name, sort) VALUES (1, 'night', 9)")
            .await;
        story.undo().await;
        assert_eq!(story.all().await, before);

        story
            .write("UPDATE tags SET name = 'dusk' WHERE name = 'night'")
            .await;
        let after = story.all().await;
        let rows = story.undo().await;
        assert_eq!(
            (&rows[0]["kind"], &rows[1]["kind"]),
            (&json!("deleted"), &json!("created"))
        );
        assert_eq!(story.all().await, before);
        story.redo().await;
        assert_eq!(story.all().await, after);
        story.close().await;
    });
}

#[test]
fn an_id_is_never_given_to_another_row() {
    let directory = TempDirectory::new("ids");
    run(async {
        let story = Story::open(&directory).await;
        story
            .write("INSERT INTO scenes (title) VALUES ('One')")
            .await;
        story.undo().await;
        story
            .write("INSERT INTO scenes (title) VALUES ('Two')")
            .await;
        assert_eq!(
            story.rows("SELECT id, title FROM scenes").await,
            json!([[2, "Two"]])
        );
        story.close().await;
    });
}

#[test]
fn the_history_outlives_the_connection() {
    let directory = TempDirectory::new("reopened");
    run(async {
        let story = Story::open(&directory).await;
        story
            .write("INSERT INTO scenes (title) VALUES ('One')")
            .await;
        let one = story.all().await;
        story.write("DELETE FROM scenes").await;
        story.close().await;

        let story = Story::open(&directory).await;
        assert_eq!(story.standing().await, (2, true, false));
        // The first write after opening is a step of its own.
        story
            .write("INSERT INTO places (name) VALUES ('Attic')")
            .await;
        story.undo().await;
        story.undo().await;
        assert_eq!(story.all().await, one);
        story.close().await;
    });
}

#[test]
fn a_file_whose_recording_was_removed_by_hand_is_refused() {
    let directory = TempDirectory::new("drift");
    run(async {
        let story = Story::open(&directory).await;
        story.write("DROP TRIGGER _history_updated_lines").await;
        story.close().await;
        let refused = Story::open_with(&directory, migrations![CreateStory]).await;
        assert!(matches!(refused, Err(Error::SchemaDrift { .. })));
    });
}
