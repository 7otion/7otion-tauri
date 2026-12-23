use std::collections::BTreeSet;

use serde_json::{Value as JsonValue, json};

use super::travelling::Dice;
use super::{Destination, Direction, TempDirectory, clean, reasons, run, shelf};

#[test]
fn a_key_a_step_gave_to_another_row_goes_back_to_the_first() {
    let directory = TempDirectory::new("key-given");
    run(async {
        let story = shelf::open(&directory).await;
        // The same body, and another: whether the row in the key's place looks like the one gone.
        story
            .write("INSERT INTO folders VALUES ('a', ''), ('b', ''), ('c', 'C'), ('d', 'D')")
            .await;
        let before = story.all().await;
        let step = story
            .transact(&[
                "DELETE FROM folders WHERE path = 'b'",
                "UPDATE folders SET path = 'b' WHERE path = 'a'",
                "UPDATE OR REPLACE folders SET path = 'd' WHERE path = 'c'",
            ])
            .await;
        let after = story.all().await;

        clean(story.take_back(step).await);
        assert_eq!(story.all().await, before);
        clean(
            story
                .repeat(step, Direction::BringBack, None)
                .await
                .unwrap(),
        );
        assert_eq!(story.all().await, after);
        story.close().await;
    });
}

#[test]
fn a_key_replaced_by_its_other_case_is_one_row() {
    let directory = TempDirectory::new("key-case");
    run(async {
        let story = shelf::open(&directory).await;
        story
            .write("INSERT INTO folders VALUES ('Readme', 'one')")
            .await;
        let before = story.all().await;
        let step = story
            .write_step("INSERT OR REPLACE INTO folders VALUES ('README', 'two')")
            .await;

        clean(story.take_back(step).await);
        assert_eq!(story.all().await, before);
        story.close().await;
    });
}

#[test]
fn a_key_given_on_is_told_gone_before_it_is_told_come() {
    let directory = TempDirectory::new("key-told");
    run(async {
        let story = shelf::open(&directory).await;
        story
            .write("INSERT INTO folders VALUES ('a', 'A'), ('b', 'B')")
            .await;
        story
            .transact(&[
                "UPDATE folders SET path = 'c' WHERE path = 'a'",
                "UPDATE folders SET path = 'a' WHERE path = 'b'",
                "UPDATE folders SET path = 'b' WHERE path = 'c'",
            ])
            .await;

        let mut there = BTreeSet::from(["a".to_owned(), "b".to_owned()]);
        for row in story.undo().await.as_array().unwrap() {
            let path = row["key"]["path"].as_str().unwrap().to_owned();
            if row["kind"] == "deleted" {
                there.remove(&path);
            } else {
                there.insert(path);
            }
        }
        assert_eq!(there, BTreeSet::from(["a".to_owned(), "b".to_owned()]));
        story.close().await;
    });
}

#[test]
fn leaving_one_row_out_keeps_the_ones_whose_keys_moved() {
    let directory = TempDirectory::new("key-left-out");
    run(async {
        let story = shelf::open(&directory).await;
        story
            .write("INSERT INTO pictures (file) VALUES ('a.png')")
            .await;
        story
            .transact(&[
                "INSERT INTO folders VALUES ('a', 'A'), ('b', 'B')",
                "INSERT INTO labels (folder, picture_id) VALUES ('a', 1)",
            ])
            .await;
        story
            .transact(&[
                "DELETE FROM labels",
                "DELETE FROM folders WHERE path = 'b'",
                "UPDATE folders SET path = 'b' WHERE path = 'a'",
            ])
            .await;
        story.write("DELETE FROM pictures").await;

        let moved = story.travel(Destination::Undo, false).await.unwrap();
        assert_eq!(reasons(&moved), [("missing".into(), "labels".into(), None)]);
        clean(story.travel(Destination::Undo, true).await.unwrap());
        assert_eq!(
            story.rows("SELECT * FROM folders ORDER BY path").await,
            json!([["a", "A"], ["b", "B"]])
        );
        story.close().await;
    });
}

#[test]
fn a_key_rows_made_since_point_at_stays_or_lets_them_go() {
    let directory = TempDirectory::new("key-used");
    run(async {
        let story = shelf::open(&directory).await;
        story
            .transact(&[
                "INSERT INTO folders VALUES ('a', 'A')",
                "INSERT INTO labels (folder) VALUES ('a')",
            ])
            .await;
        let step = story
            .transact(&[
                "PRAGMA defer_foreign_keys = ON",
                "UPDATE folders SET path = 'b', body = 'B'",
                "UPDATE labels SET folder = 'b'",
            ])
            .await;
        story
            .write("INSERT INTO labels (folder) VALUES ('b')")
            .await;
        let before = story.all().await;

        let moved = story.take_back(step).await;
        assert_eq!(reasons(&moved), [("used".into(), "folders".into(), None)]);
        assert_eq!(
            moved["clashes"][0]["others"],
            json!([{ "table": "labels", "key": { "id": 2 } }])
        );

        story
            .repeat(step, Direction::TakeBack, Some("now"))
            .await
            .unwrap();
        assert_eq!(
            story.rows("SELECT * FROM folders").await,
            json!([["b", "A"]])
        );
        assert_eq!(
            story.rows("SELECT id, folder FROM labels").await,
            json!([[1, "b"], [2, "b"]])
        );
        story.undo().await;
        assert_eq!(story.all().await, before);

        story
            .repeat(step, Direction::TakeBack, Some("step"))
            .await
            .unwrap();
        assert_eq!(
            story.rows("SELECT * FROM folders").await,
            json!([["a", "A"]])
        );
        assert_eq!(
            story.rows("SELECT id, folder FROM labels").await,
            json!([[1, "a"]])
        );
        story.close().await;
    });
}

#[test]
fn a_row_is_found_under_the_key_it_was_given_since() {
    let directory = TempDirectory::new("key-since");
    run(async {
        let story = shelf::open(&directory).await;
        story.write("INSERT INTO folders VALUES ('a', 'one')").await;
        let step = story.write_step("UPDATE folders SET body = 'two'").await;
        story.write("UPDATE folders SET path = 'b'").await;
        story.write("INSERT INTO folders VALUES ('a', 'two')").await;

        clean(story.take_back(step).await);
        assert_eq!(
            story.rows("SELECT * FROM folders ORDER BY path").await,
            json!([["a", "two"], ["b", "one"]])
        );
        story.close().await;
    });
}

/// Statements that move keys about, onto ones in use too.
fn any_statements(dice: &mut Dice) -> Vec<String> {
    let mut path = || ["a", "A", "b", "c", "d"][dice.roll(5) as usize];
    let (one, other) = (path(), path());
    let place = dice.roll(6) + 1;
    match dice.roll(8) {
        0 | 1 => vec![format!(
            "INSERT OR REPLACE INTO folders VALUES ('{one}', '{other}')"
        )],
        2 => vec![format!(
            "INSERT OR REPLACE INTO labels (folder, place) SELECT path, {place} FROM folders WHERE path = '{one}'"
        )],
        3 => vec![
            format!("DELETE FROM labels WHERE lower(folder) IN (lower('{one}'), lower('{other}'))"),
            format!("UPDATE OR REPLACE folders SET path = '{one}' WHERE path = '{other}'"),
        ],
        4 => vec![
            format!("UPDATE labels SET place = NULL WHERE place = {place}"),
            format!("UPDATE labels SET place = {place} WHERE id = (SELECT min(id) FROM labels)"),
        ],
        5 => vec![format!(
            "INSERT OR REPLACE INTO pages (title) VALUES ('{one}')"
        )],
        6 => vec![format!(
            "UPDATE OR REPLACE pages SET title = '{one}' WHERE title = '{other}'"
        )],
        _ => vec![
            format!("DELETE FROM labels WHERE lower(folder) = lower('{one}')"),
            format!("DELETE FROM folders WHERE path = '{one}'"),
        ],
    }
}

#[test]
fn the_last_step_taken_back_and_brought_back_is_exact_whatever_moved() {
    for seed in [0x9E37_79B9_7F4A_7C15, 0xD1B5_4A32_D192_ED03] {
        walk(seed);
    }
}

fn walk(seed: u64) {
    let directory = TempDirectory::new(&format!("key-walk-{seed:x}"));
    run(async {
        let story = shelf::open(&directory).await;
        let mut dice = Dice(seed);
        let mut steps = 0;
        for _ in 0..120 {
            let before = story.all().await;
            let mut statements = vec!["PRAGMA defer_foreign_keys = ON".to_owned()];
            for _ in 0..=dice.roll(3) {
                statements.extend(any_statements(&mut dice));
            }
            let statements: Vec<&str> = statements.iter().map(String::as_str).collect();
            let here = story.current().await;
            let step = story.transact(&statements).await;
            if story.current().await == here {
                continue;
            }
            steps += 1;
            let after: JsonValue = story.all().await;

            clean(story.take_back(step).await);
            assert_eq!(story.all().await, before, "seed {seed:x}: {statements:#?}");
            clean(
                story
                    .repeat(step, Direction::BringBack, None)
                    .await
                    .unwrap(),
            );
            assert_eq!(story.all().await, after, "seed {seed:x}: {statements:#?}");
        }
        assert!(steps > 60, "the walk made {steps} steps");
        story.close().await;
    });
}
