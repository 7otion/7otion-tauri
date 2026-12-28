use std::collections::BTreeMap;

use super::super::travelling::Dice;
use super::super::{Direction, TempDirectory, run};
use super::{Text, Translated};

/// A statement that may change nothing, or be refused for a title or key that is taken.
fn any_statement(dice: &mut Dice) -> String {
    let id = dice.roll(5) as i64 + 1;
    let other = dice.roll(5) + 1;
    let word = ["fog", "Fog", "rain", "", "snow"][dice.roll(5) as usize];
    let language = ["fr", "ar", "de"][dice.roll(3) as usize];
    match dice.roll(16) {
        0 | 1 => {
            format!("INSERT INTO projects (title, about, path) VALUES ('{word}', '{word}', 'a')")
        }
        2 => format!(
            "INSERT OR REPLACE INTO projects (id, title, about, path) VALUES ({id}, '{word}', '', 'b')"
        ),
        3 => format!("INSERT INTO lines (project_id, text) SELECT id, '{word}' FROM projects"),
        4..=6 => Text::title(id, language).save_sql(word),
        7 => Text::about(id, language).save_sql(word),
        8 => Text::line(id, language).save_sql(word),
        9 => format!("UPDATE OR REPLACE projects SET title = '{word}' WHERE id = {id}"),
        10 => format!("UPDATE projects SET id = {other}, title = title || '{id}' WHERE id = {id}"),
        11 => format!("DELETE FROM lines WHERE project_id = {id}"),
        12 => format!("DELETE FROM projects WHERE id = {id}"),
        13 => Text::title(id, language).clear_sql(),
        14 => format!("INSERT INTO _translation_languages (code) VALUES ('{language}')"),
        _ => format!("DELETE FROM _translation_languages WHERE code = '{language}'"),
    }
}

#[test]
fn the_texts_are_right_after_every_step_of_a_long_walk() {
    for seed in [0x9E37_79B9_7F4A_7C15, 0xD1B5_4A32_D192_ED03] {
        walk(seed);
    }
}

fn walk(seed: u64) {
    let directory = TempDirectory::new(&format!("translated-walk-{seed:x}"));
    run(async {
        let translated = Translated::open_filled(&directory).await;
        let (database, handle) = (&translated.story.database, translated.story.handle);
        let mut dice = Dice(seed);
        let mut held = BTreeMap::from([(translated.story.current().await, translated.all().await)]);
        let mut repeated = 0;

        for _ in 0..200 {
            let steps: Vec<i64> = held.keys().copied().collect();
            let step = steps[dice.roll(steps.len() as u64) as usize];
            match dice.roll(12) {
                0 => drop(translated.undo().await),
                1 => drop(translated.redo().await),
                2 => translated.go_to(step).await,
                3 | 4 => {
                    let direction =
                        [Direction::TakeBack, Direction::BringBack][dice.roll(2) as usize];
                    let keep = ["now", "step"][dice.roll(2) as usize];
                    // The step may need a row that nothing brings back.
                    let moved = translated.story.repeat(step, direction, Some(keep)).await;
                    repeated += i64::from(moved.is_ok());
                }
                _ => {
                    let _ = database
                        .run(handle, &any_statement(&mut dice), vec![], None)
                        .await;
                }
            }
            translated.check().await;

            let now = translated.all().await;
            let current = translated.story.current().await;
            let then = held.entry(current).or_insert_with(|| now.clone());
            assert_eq!(
                *then, now,
                "seed {seed:x}: step {current} is not what it was"
            );
        }

        assert!(held.len() > 40, "the walk made {} steps", held.len());
        assert!(repeated > 10, "the walk repeated {repeated} steps");
        translated.close().await;
    });
}
