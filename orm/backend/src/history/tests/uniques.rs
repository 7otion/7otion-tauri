use serde_json::json;

use super::{Destination, Direction, TempDirectory, clean, reasons, run, shelf};

#[test]
fn a_unique_value_sqlite_computes_is_asked_about_and_traded_like_any() {
    let directory = TempDirectory::new("unique-computed");
    run(async {
        let story = shelf::open(&directory).await;
        story
            .write("INSERT INTO pages (title) VALUES ('One'), ('Two'), ('Three')")
            .await;
        let before = story.all().await;
        let traded = story
            .transact(&[
                "UPDATE pages SET title = '-' WHERE id = 1",
                "UPDATE pages SET title = 'One' WHERE id = 2",
                "UPDATE pages SET title = 'Two' WHERE id = 1",
            ])
            .await;
        clean(story.take_back(traded).await);
        assert_eq!(story.all().await, before);

        let deleted = story.write_step("DELETE FROM pages WHERE id = 3").await;
        story
            .write("INSERT INTO pages (title) VALUES ('THREE')")
            .await;
        let moved = story.take_back(deleted).await;
        assert_eq!(reasons(&moved), [("taken".into(), "pages".into(), None)]);
        assert_eq!(
            moved["clashes"][0]["others"],
            json!([{ "table": "pages", "key": { "id": 4 } }])
        );
        for (keep, held) in [("now", 4), ("step", 3)] {
            story
                .repeat(deleted, Direction::TakeBack, Some(keep))
                .await
                .unwrap();
            assert_eq!(
                story.rows("SELECT id FROM pages WHERE id > 2").await,
                json!([[held]])
            );
        }
        story.close().await;
    });
}

#[test]
fn of_two_rows_with_one_unique_value_the_later_is_there() {
    let directory = TempDirectory::new("unique-two");
    run(async {
        let story = shelf::open(&directory).await;
        story
            .write("INSERT INTO pictures (file) VALUES ('a.png')")
            .await;
        let empty = story
            .write_step("INSERT INTO folders VALUES ('a', 'A')")
            .await;
        story
            .write("INSERT INTO labels (folder, place, picture_id) VALUES ('a', 1, 1)")
            .await;
        story.write("DELETE FROM labels").await;
        story.write("DELETE FROM pictures").await;
        // Without its picture the first label is left out, and another takes its place.
        clean(story.travel(Destination::Undo, true).await.unwrap());
        let taken = story
            .write_step("INSERT INTO labels (folder, place) VALUES ('a', 1)")
            .await;
        let there = story.all().await["labels"].clone();
        clean(story.travel(Destination::Step(empty), true).await.unwrap());
        story
            .write("INSERT INTO pictures (file) VALUES ('b.png')")
            .await;

        let moved = story.travel(Destination::Step(taken), false).await.unwrap();
        assert_eq!(reasons(&moved), [("taken".into(), "labels".into(), None)]);
        clean(story.travel(Destination::Step(taken), true).await.unwrap());
        assert_eq!(story.all().await["labels"], there);
        story.close().await;
    });
}

#[test]
fn a_row_goes_with_its_parent_though_the_step_gives_it_a_unique_value() {
    let directory = TempDirectory::new("unique-parent");
    run(async {
        let story = shelf::open(&directory).await;
        story
            .transact(&[
                "INSERT INTO folders VALUES ('a', 'A')",
                "INSERT INTO labels (folder, place) VALUES ('a', 1)",
            ])
            .await;
        let step = story
            .transact(&[
                "INSERT INTO folders VALUES ('b', 'B')",
                "UPDATE labels SET place = 2",
            ])
            .await;
        story.write("UPDATE labels SET folder = 'b'").await;

        let moved = story.take_back(step).await;
        assert_eq!(reasons(&moved), [("used".into(), "folders".into(), None)]);
        let moved = story
            .repeat(step, Direction::TakeBack, Some("step"))
            .await
            .unwrap();
        assert_eq!(moved["rows"].as_array().unwrap().len(), 2);
        assert_eq!(story.rows("SELECT * FROM labels").await, json!([]));
        assert_eq!(story.rows("SELECT path FROM folders").await, json!([["a"]]));
        story.close().await;
    });
}
