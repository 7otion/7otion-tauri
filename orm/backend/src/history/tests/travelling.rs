use serde_json::json;

use super::{Destination, Story, TempDirectory, run};
use crate::Error;

#[test]
fn what_was_undone_before_a_new_step_is_set_aside_and_can_be_gone_to() {
    let directory = TempDirectory::new("branches");
    run(async {
        let story = Story::open(&directory).await;
        story
            .write("INSERT INTO scenes (title) VALUES ('One')")
            .await;
        story.write("UPDATE scenes SET title = 'Two'").await;
        story.write("UPDATE scenes SET title = 'Three'").await;
        let three = story.all().await;
        story.undo().await;
        story.undo().await;
        story.write("UPDATE scenes SET title = 'Other'").await;
        let other = story.all().await;
        assert_eq!(story.standing().await, (4, true, false));

        let states = async || {
            let steps = serde_json::to_value(story.database.steps().await.unwrap()).unwrap();
            steps
                .as_array()
                .unwrap()
                .iter()
                .map(|step| {
                    (
                        step["id"].as_i64().unwrap(),
                        step["state"].as_str().unwrap().to_owned(),
                    )
                })
                .collect::<Vec<_>>()
        };
        let named =
            |steps: [(i64, &str); 4]| steps.map(|(id, state)| (id, state.to_owned())).to_vec();
        assert_eq!(
            states().await,
            named([(4, "done"), (3, "setAside"), (2, "setAside"), (1, "done")])
        );

        story.go_to(3).await;
        assert_eq!(story.all().await, three);
        assert_eq!(
            states().await,
            named([(4, "setAside"), (3, "done"), (2, "done"), (1, "done")])
        );
        // Redo leads where the last way went.
        story.undo().await;
        story.undo().await;
        story.redo().await;
        story.redo().await;
        assert_eq!(story.all().await, three);
        story.go_to(4).await;
        assert_eq!(story.all().await, other);

        let differences =
            serde_json::to_value(story.database.compare(3, 4).await.unwrap()).unwrap();
        assert_eq!(
            differences,
            json!([{
                "table": "scenes", "kind": "updated", "key": { "id": 1 },
                "before": { "title": "Three" }, "after": { "title": "Other" },
            }])
        );
        assert!(matches!(
            story.travel(Destination::Step(99), false).await,
            Err(Error::UnknownStep(99))
        ));
        story.close().await;
    });
}

#[test]
fn a_row_outside_the_history_that_is_gone_is_a_clash_and_can_be_left_out() {
    let directory = TempDirectory::new("outside");
    run(async {
        let story = Story::open(&directory).await;
        story
            .write("INSERT INTO pictures (file) VALUES ('a.png')")
            .await;
        story
            .transact(&[
                "INSERT INTO scenes (title) VALUES ('One')",
                "INSERT INTO lines (scene_id, text) VALUES (1, 'a')",
                "INSERT INTO shots (line_id, picture_id) VALUES (1, 1)",
            ])
            .await;
        story
            .transact(&["DELETE FROM shots", "UPDATE lines SET text = 'b'"])
            .await;
        story.write("DELETE FROM pictures").await;
        let before = story.all().await;
        let standing = story.standing().await;

        let moved = story.travel(Destination::Undo, false).await.unwrap();
        assert_eq!(
            super::reasons(&moved),
            [("missing".into(), "shots".into(), None)]
        );
        assert_eq!(
            moved["clashes"][0]["others"],
            json!([{ "table": "pictures", "key": { "id": 1 } }])
        );
        assert_eq!(story.all().await, before, "nothing was written");
        assert_eq!(story.standing().await, standing);

        let moved = story.travel(Destination::Undo, true).await.unwrap();
        assert_eq!(moved["clashes"], json!([]));
        assert_eq!(story.rows("SELECT text FROM lines").await, json!([["a"]]));
        assert_eq!(story.rows("SELECT * FROM shots").await, json!([]));

        // The row left out is passed over from here on.
        story.undo().await;
        assert_eq!(story.rows("SELECT * FROM scenes").await, json!([]));
        story.close().await;
    });
}

/// Small and repeatable, which is all the walk below asks of it.
pub(super) struct Dice(pub(super) u64);

impl Dice {
    pub(super) fn roll(&mut self, sides: u64) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0 % sides
    }
}

/// A statement that may change nothing, or be refused for a key it breaks.
fn any_statement(dice: &mut Dice) -> String {
    let id = dice.roll(12) + 1;
    let other = dice.roll(12) + 1;
    let word = ["fog", "Fog", "rain", "", "it's"][dice.roll(5) as usize];
    match dice.roll(16) {
        0 | 1 => format!(
            "INSERT INTO scenes (title, length) VALUES ('{}', {id} / 7.0)",
            word.replace('\'', "''")
        ),
        2 | 3 => format!(
            "INSERT INTO lines (scene_id, text) SELECT id, 'line {other}' FROM scenes ORDER BY id DESC LIMIT 2"
        ),
        4 => format!(
            "INSERT INTO places (name) VALUES ('{}')",
            word.replace('\'', "''")
        ),
        5 => format!(
            "INSERT OR REPLACE INTO shots (line_id) SELECT id FROM lines WHERE id % 3 = {}",
            id % 3
        ),
        6 => format!(
            "INSERT OR REPLACE INTO tags (scene_id, name, sort) SELECT id, 'tag {}', {other} FROM scenes",
            id % 4
        ),
        7 => format!(
            "UPDATE scenes SET title = title || '{id}', updated_at = updated_at + 1 WHERE id % 2 = {}",
            id % 2
        ),
        8 => format!(
            "UPDATE scenes SET place_id = (SELECT max(id) FROM places) WHERE id % 3 = {}",
            id % 3
        ),
        9 => format!(
            "UPDATE lines SET answers_id = (SELECT min(id) FROM lines WHERE id > {id}) WHERE id % 4 = {}",
            id % 4
        ),
        10 => format!(
            "UPDATE lines SET scene_id = (SELECT max(id) FROM scenes) WHERE id % 5 = {}",
            id % 5
        ),
        11 => format!("UPDATE OR REPLACE tags SET name = name || 'x' WHERE sort = {other}"),
        12 => format!(
            "DELETE FROM lines WHERE id NOT IN (SELECT line_id FROM shots) AND id NOT IN (SELECT answers_id FROM lines WHERE answers_id IS NOT NULL) AND id % 3 = {}",
            id % 3
        ),
        13 => format!("DELETE FROM shots WHERE id % 2 = {}", id % 2),
        14 => format!(
            "DELETE FROM scenes WHERE id NOT IN (SELECT scene_id FROM lines) AND id NOT IN (SELECT scene_id FROM tags) AND id % 2 = {}",
            id % 2
        ),
        _ => format!("DELETE FROM tags WHERE sort = {other}"),
    }
}

#[test]
fn every_step_of_a_long_walk_can_be_returned_to_exactly() {
    for seed in [
        0x9E37_79B9_7F4A_7C15,
        0xD1B5_4A32_D192_ED03,
        0x94D0_49BB_1331_11EB,
    ] {
        walk(seed);
    }
}

fn walk(seed: u64) {
    let directory = TempDirectory::new(&format!("walk-{seed:x}"));
    run(async {
        let story = Story::open(&directory).await;
        let mut dice = Dice(seed);
        let mut held = std::collections::BTreeMap::from([(0, story.all().await)]);

        for _ in 0..400 {
            match dice.roll(10) {
                0 | 1 => drop(story.undo().await),
                2 => drop(story.redo().await),
                3 => {
                    let steps: Vec<i64> = held.keys().copied().collect();
                    let step = steps[dice.roll(steps.len() as u64) as usize];
                    story.go_to(step).await;
                }
                4..=6 => {
                    let tx = story.database.begin(story.handle).await.unwrap();
                    for _ in 0..=dice.roll(4) {
                        let sql = any_statement(&mut dice);
                        story
                            .database
                            .run(story.handle, &sql, vec![], Some(tx))
                            .await
                            .unwrap();
                    }
                    if dice.roll(5) == 0 {
                        story.database.rollback(story.handle, tx).await.unwrap();
                    } else {
                        story.database.commit(story.handle, tx).await.unwrap();
                    }
                }
                _ => story.write(&any_statement(&mut dice)).await,
            }

            let now = story.all().await;
            let current = story.current().await;
            let then = held.entry(current).or_insert_with(|| now.clone());
            assert_eq!(
                *then, now,
                "seed {seed:x}: step {current} is not what it was"
            );
        }

        assert!(held.len() > 150, "the walk made {} steps", held.len());
        for (step, then) in &held {
            story.go_to(*step).await;
            assert_eq!(
                story.all().await,
                *then,
                "seed {seed:x}: step {step} is not what it was"
            );
        }
        let broken = story.rows("SELECT * FROM pragma_foreign_key_check").await;
        assert_eq!(broken, json!([]));
        story.close().await;
    });
}
