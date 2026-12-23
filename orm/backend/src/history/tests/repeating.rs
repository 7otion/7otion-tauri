use serde_json::{Value as JsonValue, json};

use super::{Direction, Story, TempDirectory, reasons, run};
use crate::Error;

fn reason(reason: &str, table: &str, column: Option<&str>) -> (String, String, Option<String>) {
    (
        reason.to_owned(),
        table.to_owned(),
        column.map(str::to_owned),
    )
}

#[test]
fn a_step_taken_back_leaves_what_came_after() {
    let directory = TempDirectory::new("take-back");
    run(async {
        let story = Story::open(&directory).await;
        story
            .write("INSERT INTO scenes (title) VALUES ('One'), ('Two')")
            .await;
        let edit = story
            .transact(&[
                "UPDATE scenes SET title = 'By the AI', updated_at = 5 WHERE id = 1",
                "INSERT INTO lines (scene_id, text) VALUES (1, 'by the AI')",
            ])
            .await;
        // The same row in another column, which also stamps it, and another row.
        story
            .write("UPDATE scenes SET length = 2.5, updated_at = 6 WHERE id = 1")
            .await;
        story
            .write("UPDATE scenes SET title = 'Mine' WHERE id = 2")
            .await;
        let before = story.all().await;

        let moved = story.take_back(edit).await;
        assert_eq!(moved["clashes"], json!([]));
        assert_eq!(
            story
                .rows("SELECT title, length, updated_at FROM scenes")
                .await,
            json!([["One", 2.5, 6], ["Mine", null, 0]])
        );
        assert_eq!(story.rows("SELECT * FROM lines").await, json!([]));

        // It is a step like any other, and taking back what is back already does nothing.
        assert_eq!(story.take_back(edit).await["rows"], json!([]));
        story.undo().await;
        assert_eq!(story.all().await, before);
        story.redo().await;
        story
            .repeat(edit, Direction::BringBack, None)
            .await
            .unwrap();
        assert_eq!(
            story.rows("SELECT text FROM lines").await,
            json!([["by the AI"]])
        );
        story.close().await;
    });
}

#[test]
fn what_was_changed_since_is_asked_before_anything_is_written() {
    let directory = TempDirectory::new("changed");
    run(async {
        let story = Story::open(&directory).await;
        story
            .write("INSERT INTO scenes (title) VALUES ('One')")
            .await;
        let edit = story
            .write_step("UPDATE scenes SET title = 'By the AI', length = 1.0")
            .await;
        story.write("UPDATE scenes SET title = 'Mine'").await;
        let before = story.all().await;

        let moved = story.take_back(edit).await;
        assert_eq!(
            reasons(&moved),
            [reason("changed", "scenes", Some("title"))]
        );
        let clash = &moved["clashes"][0];
        assert_eq!(
            (&clash["now"], &clash["step"]),
            (&json!("Mine"), &json!("One"))
        );
        assert_eq!(story.all().await, before);

        let kept = story
            .repeat(edit, Direction::TakeBack, Some("now"))
            .await
            .unwrap();
        assert_eq!(kept["clashes"], json!([]));
        assert_eq!(
            story.rows("SELECT title, length FROM scenes").await,
            json!([["Mine", null]])
        );
        story.undo().await;
        story
            .repeat(edit, Direction::TakeBack, Some("step"))
            .await
            .unwrap();
        assert_eq!(
            story.rows("SELECT title, length FROM scenes").await,
            json!([["One", null]])
        );
        story.close().await;
    });
}

#[test]
fn a_choice_made_for_what_was_there_does_not_decide_what_is_there_now() {
    let directory = TempDirectory::new("stale-choice");
    run(async {
        let story = Story::open(&directory).await;
        story
            .write("INSERT INTO scenes (title) VALUES ('One')")
            .await;
        let edit = story
            .write_step("UPDATE scenes SET title = 'By the AI'")
            .await;
        story.write("UPDATE scenes SET title = 'Mine'").await;
        let first = story.take_back(edit).await;
        story.write("UPDATE scenes SET title = 'Mine, later'").await;
        let second = story.take_back(edit).await;
        assert_ne!(first["clashes"][0]["id"], second["clashes"][0]["id"]);
        story.close().await;
    });
}

#[test]
fn a_row_the_step_made_that_is_used_since_stays_or_goes_with_what_uses_it() {
    let directory = TempDirectory::new("used");
    run(async {
        let story = Story::open(&directory).await;
        let made = story
            .transact(&[
                "INSERT INTO places (name) VALUES ('Harbour')",
                "INSERT INTO scenes (title, place_id) VALUES ('By the AI', 1)",
                "INSERT INTO lines (scene_id, text) VALUES (1, 'by the AI')",
            ])
            .await;
        story
            .transact(&[
                "INSERT INTO lines (scene_id, text) VALUES (1, 'mine')",
                "INSERT INTO shots (line_id) VALUES (2)",
            ])
            .await;
        let before = story.all().await;

        let moved = story.take_back(made).await;
        assert_eq!(reasons(&moved), [reason("used", "scenes", None)]);
        assert_eq!(
            moved["clashes"][0]["others"],
            json!([{ "table": "lines", "key": { "id": 2 } }])
        );

        // The scene stays with my line, and so does the place it points at.
        story
            .repeat(made, Direction::TakeBack, Some("now"))
            .await
            .unwrap();
        assert_eq!(
            story.rows("SELECT text FROM lines").await,
            json!([["mine"]])
        );
        assert_eq!(
            story.rows("SELECT place_id FROM scenes").await,
            json!([[1]])
        );
        story.undo().await;
        assert_eq!(story.all().await, before);

        story
            .repeat(made, Direction::TakeBack, Some("step"))
            .await
            .unwrap();
        for table in ["places", "scenes", "lines", "shots"] {
            assert_eq!(
                story.rows(&format!("SELECT * FROM {table}")).await,
                json!([])
            );
        }
        story.undo().await;
        assert_eq!(story.all().await, before);
        story.close().await;
    });
}

#[test]
fn a_unique_value_taken_since_is_one_or_the_others() {
    let directory = TempDirectory::new("taken");
    run(async {
        let story = Story::open(&directory).await;
        story
            .transact(&[
                "INSERT INTO scenes (title) VALUES ('One')",
                "INSERT INTO lines (scene_id, text) VALUES (1, 'a')",
                "INSERT INTO shots (line_id) VALUES (1)",
            ])
            .await;
        let deleted = story.write_step("DELETE FROM shots").await;
        story.write("INSERT INTO shots (line_id) VALUES (1)").await;

        let moved = story.take_back(deleted).await;
        assert_eq!(reasons(&moved), [reason("taken", "shots", None)]);
        assert_eq!(
            moved["clashes"][0]["others"],
            json!([{ "table": "shots", "key": { "id": 2 } }])
        );
        story
            .repeat(deleted, Direction::TakeBack, Some("now"))
            .await
            .unwrap();
        assert_eq!(story.rows("SELECT id FROM shots").await, json!([[2]]));
        story
            .repeat(deleted, Direction::TakeBack, Some("step"))
            .await
            .unwrap();
        assert_eq!(story.rows("SELECT id FROM shots").await, json!([[1]]));
        story.close().await;
    });
}

#[test]
fn unique_values_traded_by_a_step_trade_back() {
    let directory = TempDirectory::new("traded");
    run(async {
        let story = Story::open(&directory).await;
        story
            .transact(&[
                "INSERT INTO scenes (title) VALUES ('One')",
                "INSERT INTO lines (scene_id, text) VALUES (1, 'a'), (1, 'b'), (1, 'c')",
                "INSERT INTO shots (line_id) VALUES (1), (2)",
            ])
            .await;
        let before = story.all().await;
        let traded = story
            .transact(&[
                "UPDATE shots SET line_id = 3 WHERE id = 1",
                "UPDATE shots SET line_id = 1 WHERE id = 2",
                "UPDATE shots SET line_id = 2 WHERE id = 1",
            ])
            .await;
        story
            .write("INSERT INTO places (name) VALUES ('Attic')")
            .await;
        let moved = story.take_back(traded).await;
        assert_eq!(moved["clashes"], json!([]));
        assert_eq!(story.all().await["shots"], before["shots"]);
        story.close().await;
    });
}

#[test]
fn a_row_whose_target_is_gone_comes_back_as_its_relation_says() {
    let directory = TempDirectory::new("missing");
    run(async {
        let story = Story::open(&directory).await;
        story
            .transact(&[
                "INSERT INTO places (name) VALUES ('Harbour')",
                "INSERT INTO scenes (title, place_id) VALUES ('One', 1), ('Two', NULL)",
                "INSERT INTO lines (scene_id, text) VALUES (2, 'a')",
            ])
            .await;
        let deleted = story
            .transact(&["DELETE FROM lines", "DELETE FROM scenes WHERE id = 1"])
            .await;
        story
            .transact(&["DELETE FROM scenes", "DELETE FROM places"])
            .await;

        // The place it may go without is left empty; the scene a line must have is asked about.
        let moved = story.take_back(deleted).await;
        assert_eq!(reasons(&moved), [reason("missing", "lines", None)]);
        assert!(matches!(
            story
                .repeat(deleted, Direction::TakeBack, Some("step"))
                .await,
            Err(Error::PointsNowhere { .. })
        ));
        story
            .repeat(deleted, Direction::TakeBack, Some("now"))
            .await
            .unwrap();
        assert_eq!(
            story.rows("SELECT id, place_id FROM scenes").await,
            json!([[1, null]])
        );
        assert_eq!(story.rows("SELECT * FROM lines").await, json!([]));
        story.close().await;
    });
}

#[test]
fn undoing_a_row_an_unrecorded_one_holds_is_refused_whole() {
    let directory = TempDirectory::new("whole");
    run(async {
        let story = Story::open(&directory).await;
        story
            .write("INSERT INTO scenes (title) VALUES ('One')")
            .await;
        let nothing = story.repeat(7, Direction::TakeBack, None).await;
        assert!(matches!(nothing, Err(Error::UnknownStep(7))));
        let rows: JsonValue = story.take_back(1).await["rows"].clone();
        assert_eq!(rows[0]["kind"], "deleted");
        story.close().await;
    });
}
