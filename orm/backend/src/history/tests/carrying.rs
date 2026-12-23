use serde_json::json;

use super::{CreateStory, Destination, Story, TempDirectory, run};
use crate::migrate::{Migration, RecordedRow, Schema, Type};
use crate::{Error, migrations};

/// Renames, drops and adds, all of which the history follows by itself.
struct Reshape;

impl Migration for Reshape {
    const NAME: &'static str = "reshape";

    fn up(schema: &mut Schema) {
        schema.alter("scenes", |table| {
            table.rename("title", "name");
            table.drop("length");
            table.text("plan").default("none");
            table.text("mood").nullable();
        });
        schema.rename("scenes", "parts");
        schema.alter("lines", |table| {
            table.change("text").nullable();
        });
        schema.drop("tags");
    }
}

#[test]
fn undo_goes_on_through_a_reshaped_table() {
    let directory = TempDirectory::new("reshape");
    run(async {
        let story = Story::open(&directory).await;
        story
            .transact(&[
                "INSERT INTO scenes (title, length) VALUES ('One', 1.0)",
                "INSERT INTO lines (scene_id, text) VALUES (1, 'a')",
                "INSERT INTO tags (scene_id, name) VALUES (1, 'night')",
            ])
            .await;
        story.write("UPDATE scenes SET title = 'Two'").await;
        story.write("UPDATE scenes SET length = 2.0").await;
        story.write("DELETE FROM tags").await;
        story
            .transact(&["DELETE FROM lines", "DELETE FROM scenes"])
            .await;
        story.close().await;

        let story = Story::open_with(&directory, migrations![CreateStory, Reshape])
            .await
            .unwrap();
        story.undo().await;
        assert_eq!(
            story.rows("SELECT id, name, plan, mood FROM parts").await,
            json!([[1, "Two", "none", null]])
        );
        // The steps that only changed what is gone now are passed over.
        story.undo().await;
        assert_eq!(story.rows("SELECT name FROM parts").await, json!([["One"]]));
        assert_eq!(story.standing().await, (1, true, true));
        story.undo().await;
        assert_eq!(story.rows("SELECT * FROM lines").await, json!([]));
        assert_eq!(story.standing().await, (0, false, true));

        // The reshaped tables are recorded as before.
        story
            .write("INSERT INTO parts (name, mood) VALUES ('New', 'calm')")
            .await;
        story.write("UPDATE parts SET mood = 'grim'").await;
        story.undo().await;
        assert_eq!(
            story.rows("SELECT mood FROM parts").await,
            json!([["calm"]])
        );
        story.close().await;
    });
}

/// Rewrites rows with SQL of its own and says nothing of the history.
struct Shout;

impl Migration for Shout {
    const NAME: &'static str = "shout";

    fn up(schema: &mut Schema) {
        schema.execute("UPDATE scenes SET title = upper(title)");
    }
}

#[test]
fn undo_stops_at_a_migration_that_rewrote_rows() {
    let directory = TempDirectory::new("rewrote");
    run(async {
        let story = Story::open(&directory).await;
        story
            .write("INSERT INTO scenes (title) VALUES ('one')")
            .await;
        story.write("UPDATE scenes SET title = 'two'").await;
        story.undo().await;
        story.close().await;

        let story = Story::open_with(&directory, migrations![CreateStory, Shout])
            .await
            .unwrap();
        let (floor, undoable, redoable) = story.standing().await;
        assert_eq!((undoable, redoable), (false, false));
        for closed in [0, 1, 2] {
            let refused = story.travel(Destination::Step(closed), false).await;
            assert!(
                matches!(refused, Err(Error::ClosedStep(_))),
                "step {closed}"
            );
        }
        let steps = serde_json::to_value(story.database.steps().await.unwrap()).unwrap();
        assert_eq!(
            steps,
            json!([
                { "id": 2, "state": "setAside", "isClosed": true },
                { "id": 1, "state": "done", "isClosed": true },
            ])
        );
        let kept = serde_json::to_value(story.database.changes(2).await.unwrap()).unwrap();
        assert_eq!(kept[0]["after"], json!({ "title": "two" }));

        story.write("UPDATE scenes SET title = 'new'").await;
        story.undo().await;
        assert_eq!(
            story.rows("SELECT title FROM scenes").await,
            json!([["ONE"]])
        );
        assert_eq!(story.current().await, floor);
        story.close().await;
    });
}

#[test]
fn a_migration_that_rewrites_what_no_step_holds_stops_nothing() {
    let directory = TempDirectory::new("untouched");
    run(async {
        let story = Story::open(&directory).await;
        story
            .write("INSERT INTO places (name) VALUES ('Attic')")
            .await;
        story.close().await;
        let story = Story::open_with(&directory, migrations![CreateStory, Shout])
            .await
            .unwrap();
        assert_eq!(story.standing().await, (1, true, false));
        story.close().await;
    });
}

/// The same, with the kept rows given the new shape.
struct Split;

impl Migration for Split {
    const NAME: &'static str = "split";

    fn up(schema: &mut Schema) {
        schema.alter("scenes", |table| {
            table.text("head").nullable();
            table.text("tail").nullable();
        });
        schema.execute("UPDATE scenes SET head = substr(title, 1, 1), tail = substr(title, 2)");
        schema.convert_history("scenes", split);
        schema.alter("scenes", |table| {
            table.drop("title");
            table.change("head").required();
            table.change("tail").required();
        });
    }
}

fn split(row: &mut RecordedRow) {
    if let Some(title) = row.get::<String>("title") {
        row.set("head", title.chars().take(1).collect::<String>());
        row.set("tail", title.chars().skip(1).collect::<String>());
    }
}

#[test]
fn a_converted_history_goes_on_with_redo_where_it_was() {
    let directory = TempDirectory::new("converted");
    run(async {
        let story = Story::open(&directory).await;
        story
            .write("INSERT INTO scenes (title) VALUES ('one')")
            .await;
        story.write("UPDATE scenes SET title = 'two'").await;
        story.write("DELETE FROM scenes").await;
        story
            .write("INSERT INTO places (name) VALUES ('Attic')")
            .await;
        story.undo().await;
        story.close().await;

        let story = Story::open_with(&directory, migrations![CreateStory, Split])
            .await
            .unwrap();
        assert_eq!(story.standing().await, (3, true, true));
        let halves = "SELECT id, head, tail FROM scenes";
        story.undo().await;
        assert_eq!(story.rows(halves).await, json!([[1, "t", "wo"]]));
        story.undo().await;
        assert_eq!(story.rows(halves).await, json!([[1, "o", "ne"]]));
        for _ in 0..3 {
            story.redo().await;
        }
        assert_eq!(
            story.rows("SELECT name FROM places").await,
            json!([["Attic"]])
        );
        story.close().await;
    });
}

/// Requires a column that rows kept from before have no value for.
struct RequireMood;

impl Migration for RequireMood {
    const NAME: &'static str = "require_mood";

    fn up(schema: &mut Schema) {
        schema.alter("scenes", |table| {
            table.text("mood").nullable();
        });
        schema.alter("scenes", |table| {
            table.change("mood").required();
        });
    }
}

struct Retype;

impl Migration for Retype {
    const NAME: &'static str = "retype";

    fn up(schema: &mut Schema) {
        schema.alter("tags", |table| {
            table.change("sort").retype(Type::Text).without_default();
        });
    }
}

#[test]
fn undo_stops_where_kept_rows_no_longer_fit_their_table() {
    for (name, needs) in [("require", "mood"), ("retype", "sort")] {
        let directory = TempDirectory::new(name);
        run(async {
            let story = Story::open(&directory).await;
            story
                .transact(&[
                    "INSERT INTO scenes (title) VALUES ('one')",
                    "INSERT INTO tags (scene_id, name) VALUES (1, 'night')",
                ])
                .await;
            story
                .transact(&["DELETE FROM tags", "DELETE FROM scenes"])
                .await;
            story.close().await;
            let set = if needs == "mood" {
                migrations![CreateStory, RequireMood]
            } else {
                migrations![CreateStory, Retype]
            };
            let story = Story::open_with(&directory, set).await.unwrap();
            let (_, undoable, redoable) = story.standing().await;
            assert_eq!((undoable, redoable), (false, false), "{name}");
            story.close().await;
        });
    }
}

/// Text that is JSON is stored as text is, but not every text is.
struct RetypeToJson;

impl Migration for RetypeToJson {
    const NAME: &'static str = "retype_to_json";

    fn up(schema: &mut Schema) {
        schema.alter("scenes", |table| {
            table.change("title").retype(Type::Json);
        });
    }
}

/// The history keeps no value of a column SQLite computed.
struct KeepSize;

impl Migration for KeepSize {
    const NAME: &'static str = "keep_size";

    fn up(schema: &mut Schema) {
        schema.alter("lines", |table| {
            table.change("size").not_generated().nullable();
        });
    }
}

#[test]
fn undo_stops_where_a_column_does_not_take_or_does_not_know_its_older_values() {
    for (name, set) in [
        ("json", migrations![CreateStory, RetypeToJson]),
        ("size", migrations![CreateStory, KeepSize]),
    ] {
        let directory = TempDirectory::new(name);
        run(async {
            let story = Story::open(&directory).await;
            story
                .transact(&[
                    "INSERT INTO scenes (title) VALUES ('one')",
                    "INSERT INTO lines (scene_id, text) VALUES (1, 'fog')",
                ])
                .await;
            story
                .transact(&[
                    "UPDATE scenes SET title = '\"one\"'",
                    "UPDATE lines SET text = 'rain'",
                ])
                .await;
            story.close().await;
            let story = Story::open_with(&directory, set).await.unwrap();
            let (_, undoable, redoable) = story.standing().await;
            assert_eq!((undoable, redoable), (false, false), "{name}");
            story.close().await;
        });
    }
}

struct CreatePlain;

impl Migration for CreatePlain {
    const NAME: &'static str = "create_plain";

    fn up(schema: &mut Schema) {
        schema.create("plain", |table| {
            table.id();
            table.text("text");
        });
        schema.execute("INSERT INTO plain (text) VALUES ('a'), ('b')");
    }
}

struct RecordPlain;

impl Migration for RecordPlain {
    const NAME: &'static str = "record_plain";

    fn up(schema: &mut Schema) {
        schema.alter("plain", |table| table.recorded());
    }
}

#[test]
fn a_table_that_exists_can_be_recorded_from_then_on() {
    let directory = TempDirectory::new("record-later");
    run(async {
        let story = Story::open_with(&directory, migrations![CreatePlain])
            .await
            .unwrap();
        assert!(story.database.position().await.unwrap().is_none());
        assert!(matches!(
            story.travel(Destination::Undo, false).await,
            Err(Error::NoHistory(_))
        ));
        story.close().await;

        let story = Story::open_with(&directory, migrations![CreatePlain, RecordPlain])
            .await
            .unwrap();
        story.write("DELETE FROM plain WHERE id = 2").await;
        story.write("INSERT INTO plain (text) VALUES ('c')").await;
        assert_eq!(story.rows("SELECT id FROM plain").await, json!([[1], [3]]));
        story.undo().await;
        story.undo().await;
        assert_eq!(
            story.rows("SELECT id, text FROM plain").await,
            json!([[1, "a"], [2, "b"]])
        );
        story.close().await;
    });
}
