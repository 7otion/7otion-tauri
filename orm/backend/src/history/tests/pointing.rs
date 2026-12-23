use serde_json::json;

use super::{Destination, Direction, Story, TempDirectory, clean, reasons, run, shelf};
use crate::migrate::{Migration, Schema};
use crate::migrations;

#[test]
fn a_pointer_is_equal_to_a_key_as_sqlite_compares_them() {
    let directory = TempDirectory::new("pointer-equal");
    run(async {
        let story = shelf::open(&directory).await;
        // A number as text, and a path in another case.
        story
            .transact(&[
                "INSERT INTO folders VALUES ('Readme', '')",
                "INSERT INTO labels (folder) VALUES ('readme')",
                "INSERT INTO pages (title) VALUES ('One')",
                "INSERT INTO notes (target_kind, target_id, text) VALUES ('page', '1', 'a')",
            ])
            .await;
        let before = story.all().await;
        let deleted = story
            .transact(&[
                "DELETE FROM labels",
                "DELETE FROM folders",
                "DELETE FROM notes",
                "DELETE FROM pages",
            ])
            .await;
        clean(story.take_back(deleted).await);
        assert_eq!(story.all().await, before);
        story.close().await;
    });
}

#[test]
fn a_row_kept_by_choice_keeps_what_its_text_points_at() {
    let directory = TempDirectory::new("pointer-kept");
    run(async {
        let story = shelf::open(&directory).await;
        let made = story
            .transact(&[
                "INSERT INTO pages (title) VALUES ('One')",
                "INSERT INTO notes (target_kind, target_id, text) VALUES ('page', '1', 'a')",
            ])
            .await;
        story.write("UPDATE notes SET text = 'mine'").await;
        let before = story.all().await;
        story
            .repeat(made, Direction::TakeBack, Some("now"))
            .await
            .unwrap();
        assert_eq!(story.all().await, before);
        story.close().await;
    });
}

#[test]
fn a_target_outside_the_history_that_is_gone_is_met_without_a_foreign_key() {
    let directory = TempDirectory::new("pointer-loose");
    run(async {
        let story = shelf::open(&directory).await;
        story
            .write("INSERT INTO pictures (file) VALUES ('a.png')")
            .await;
        story
            .transact(&[
                "INSERT INTO notes (target_kind, target_id, text) VALUES ('picture', '1', 'on it')",
                "INSERT INTO notes (cover_id, text) VALUES (1, 'covered')",
            ])
            .await;
        let there = story.all().await;
        story.write("DELETE FROM notes").await;
        story.undo().await;
        assert_eq!(story.all().await, there, "the picture is there");
        story.redo().await;
        story.write("DELETE FROM pictures").await;

        let moved = story.travel(Destination::Undo, false).await.unwrap();
        assert_eq!(reasons(&moved), [("missing".into(), "notes".into(), None)]);
        assert_eq!(story.rows("SELECT * FROM notes").await, json!([]));

        clean(story.travel(Destination::Undo, true).await.unwrap());
        assert_eq!(
            story.rows("SELECT id, cover_id FROM notes").await,
            json!([[2, null]])
        );
        story.close().await;
    });
}

#[test]
fn a_row_stays_with_the_ones_left_out_that_point_at_it() {
    let directory = TempDirectory::new("pointer-optional");
    run(async {
        let story = Story::open_as(
            &directory,
            migrations![shelf::CreateShelf, CreateMarks],
            shelf::TABLES,
            marked,
        )
        .await
        .unwrap();
        story.write("INSERT INTO folders VALUES ('a', '')").await;
        // Changed last, the folder is met first on the way back, when only the visit still points
        // at it.
        story
            .transact(&[
                "INSERT INTO folders VALUES ('b', '')",
                "INSERT INTO labels (folder) VALUES ('b')",
                "UPDATE folders SET body = 'B' WHERE path = 'b'",
            ])
            .await;
        story
            .transact(&[
                "INSERT INTO marks (label_id) VALUES (1)",
                "INSERT INTO visits (folder) VALUES ('b')",
            ])
            .await;
        let before = story.all().await;

        clean(story.travel(Destination::Undo, true).await.unwrap());
        assert_eq!(story.all().await, before);
        story.close().await;
    });
}

struct CreateMarks;

impl Migration for CreateMarks {
    const NAME: &'static str = "create_marks";

    fn up(schema: &mut Schema) {
        schema.create("marks", |table| {
            table.id();
            table.integer("label_id").references("labels");
        });
    }
}

fn marked() -> super::Relations {
    let mut relations = shelf::relations();
    relations.pointers.push(
        serde_json::from_value(json!({
            "child": "marks", "columns": ["label_id"], "parent": "labels", "parentColumns": ["id"],
            "emptied": ["label_id"], "kind": null, "onDelete": "restrict",
        }))
        .unwrap(),
    );
    relations
}

struct RecordVisits;

impl Migration for RecordVisits {
    const NAME: &'static str = "record_visits";

    fn up(schema: &mut Schema) {
        schema.alter("visits", |table| table.recorded());
    }
}

#[test]
fn a_pointer_of_a_table_recorded_later_is_not_emptied_for_good() {
    let directory = TempDirectory::new("pointer-later");
    run(async {
        let story = shelf::open(&directory).await;
        story.write("INSERT INTO folders VALUES ('a', '')").await;
        story
            .write("INSERT INTO visits (folder) VALUES ('a')")
            .await;
        story.close().await;

        let story = Story::open_as(
            &directory,
            migrations![shelf::CreateShelf, RecordVisits],
            shelf::TABLES,
            shelf::relations,
        )
        .await
        .unwrap();
        let before = story.all().await;
        let moved = story.travel(Destination::Undo, false).await.unwrap();
        assert_eq!(reasons(&moved), [("used".into(), "folders".into(), None)]);
        assert_eq!(story.all().await, before);
        story.close().await;
    });
}
