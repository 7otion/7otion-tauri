//! That undo goes on through a migration that changed a translated table, with its translations.

mod recording;
mod stopping;

use serde_json::{Value as JsonValue, json};

use super::super::{Relations, Story, TempDirectory, clean, run};
use crate::migrate::{Migration, Migrations, Schema};
use crate::migrations;

struct CreateProjects;

impl Migration for CreateProjects {
    const NAME: &'static str = "create_projects";

    fn up(schema: &mut Schema) {
        schema.create("projects", |table| {
            table.id();
            table.text("title").unique().translated();
            table.text("about").translated();
            table.text("path");
            table.recorded();
        });
    }
}

const TABLES: &[&str] = &[
    "projects",
    "_translation_languages",
    "_translation_texts_projects$title",
    "_translation_texts_projects$about",
    "_translation_shown_projects",
];

const RENAMED: &[&str] = &[
    "works",
    "_translation_languages",
    "_translation_texts_works$name",
    "_translation_texts_works$about",
    "_translation_shown_works",
];

async fn open(
    directory: &TempDirectory,
    set: Migrations,
    tables: &'static [&'static str],
) -> Story {
    Story::open_as(directory, set, tables, Relations::default)
        .await
        .unwrap()
}

const ADD_FRENCH: &str = "INSERT INTO _translation_languages (code) VALUES ('fr')";

/// What each table holds, in the order they are listed.
async fn held(story: &Story) -> Vec<JsonValue> {
    let all = story.all().await;
    story
        .tables
        .iter()
        .map(|table| all[*table].clone())
        .collect()
}

const STEPS: [&str; 9] = [
    "INSERT INTO _translation_languages (code, is_main) VALUES ('en', 1), ('fr', 0), ('ar', 0)",
    "INSERT INTO projects (title, about, path) VALUES ('Photo', 'Of a photo', 'a'), ('Cooking', '', 'b')",
    r#"INSERT INTO "_translation_texts_projects$title" VALUES (1, 'fr', 'Image', 'Photo'), (2, 'fr', 'Cuisine', 'Cooking')"#,
    r#"INSERT INTO "_translation_texts_projects$about" VALUES (1, 'ar', 'صورة', 'Of a photo')"#,
    "UPDATE projects SET title = 'Photos' WHERE id = 1",
    "DELETE FROM projects WHERE id = 2",
    r#"UPDATE "_translation_texts_projects$title" SET "$text" = 'Images', "$from" = 'Photos'"#,
    "UPDATE projects SET id = 7 WHERE id = 1",
    "DELETE FROM _translation_languages WHERE code = 'ar'",
];

/// Makes the steps, and closes the file at the last but one. What the file held at each.
async fn write_steps(directory: &TempDirectory) -> Vec<Vec<JsonValue>> {
    let story = open(directory, migrations![CreateProjects], TABLES).await;
    let mut states = vec![held(&story).await];
    for (number, sql) in STEPS.into_iter().enumerate() {
        assert_eq!(story.write_step(sql).await, number as i64 + 1, "{sql}");
        states.push(held(&story).await);
    }
    story.undo().await;
    story.close().await;
    states
}

struct RenameAll;

impl Migration for RenameAll {
    const NAME: &'static str = "rename_all";

    fn up(schema: &mut Schema) {
        schema.alter("projects", |table| {
            table.rename("title", "name");
            table.rename("id", "number");
            table.change("path").nullable();
        });
        schema.rename("projects", "works");
    }
}

#[test]
fn every_step_from_before_the_renames_is_undone_redone_and_taken_back() {
    let directory = TempDirectory::new("translated-renamed");
    run(async {
        let states = write_steps(&directory).await;
        let story = open(&directory, migrations![CreateProjects, RenameAll], RENAMED).await;
        let last = states.len() - 1;
        assert_eq!(held(&story).await, states[last - 1]);

        story.redo().await;
        assert_eq!(held(&story).await, states[last]);
        for state in states[..last].iter().rev() {
            story.undo().await;
            assert_eq!(held(&story).await, *state);
        }
        for state in &states[1..] {
            story.redo().await;
            assert_eq!(held(&story).await, *state);
        }

        // The project deleted in step 6 comes back with its French title alone.
        clean(story.take_back(6).await);
        assert_eq!(
            story.rows("SELECT * FROM works WHERE number = 2").await,
            json!([[2, "Cooking", "", "b"]])
        );
        assert_eq!(
            story
                .rows(r#"SELECT "$text" FROM "_translation_texts_works$name" WHERE number = 2"#)
                .await,
            json!([["Cuisine"]])
        );
        assert_eq!(
            story
                .rows("SELECT name FROM _translation_shown_works WHERE number = 2")
                .await,
            json!([["Cuisine"]])
        );

        // What is written from now on is recorded as before.
        let before = held(&story).await;
        story.write("DELETE FROM works").await;
        story.undo().await;
        assert_eq!(held(&story).await, before);
        story.close().await;
    });
}

/// Other columns, which the kept rows know nothing of, and a title that is unique no more.
struct ReshapeColumns;

impl Migration for ReshapeColumns {
    const NAME: &'static str = "reshape_columns";

    fn up(schema: &mut Schema) {
        schema.alter("projects", |table| {
            table.text("plan").default("none").translated();
            table.drop("path");
            table.change("title").not_unique();
            table.index(&["about"]);
        });
    }
}

#[test]
fn undo_goes_on_through_columns_added_and_an_index_moved() {
    let directory = TempDirectory::new("translated-reshaped");
    run(async {
        let states = write_steps(&directory).await;
        let story = open(
            &directory,
            migrations![CreateProjects, ReshapeColumns],
            TABLES,
        )
        .await;
        for state in states[..states.len() - 2].iter().rev() {
            story.undo().await;
            let now = held(&story).await;
            assert_eq!(now[1..4], state[1..4]);
        }
        assert_eq!(story.standing().await, (0, false, true));
        story.go_to(5).await;
        assert_eq!(
            story
                .rows(
                    "SELECT id, title, about, plan FROM _translation_versions_projects \
                     WHERE \"$language\" = 'ar' ORDER BY id"
                )
                .await,
            json!([[1, "Photos", "صورة", "none"], [2, "Cooking", "", "none"]])
        );
        story.close().await;
    });
}

struct UnmarkTitle;

impl Migration for UnmarkTitle {
    const NAME: &'static str = "unmark_title";

    fn up(schema: &mut Schema) {
        schema.alter("projects", |table| {
            table.change("title").not_translated();
        });
    }
}

#[test]
fn the_steps_that_only_translated_a_column_go_with_its_translations() {
    let directory = TempDirectory::new("translated-unmarked");
    run(async {
        let states = write_steps(&directory).await;
        let story = open(
            &directory,
            migrations![CreateProjects, UnmarkTitle],
            &[
                "projects",
                "_translation_languages",
                "_translation_texts_projects$about",
            ],
        )
        .await;
        // Steps 3 and 7 changed French titles alone.
        for step in [6, 5, 4, 2, 1, 0] {
            story.undo().await;
            let state = &states[step];
            assert_eq!(
                held(&story).await,
                [state[0].clone(), state[1].clone(), state[3].clone()],
                "step {step}"
            );
        }
        assert_eq!(story.standing().await, (0, false, true));
        story.close().await;
    });
}

struct UnmarkProjects;

impl Migration for UnmarkProjects {
    const NAME: &'static str = "unmark_projects";

    fn up(schema: &mut Schema) {
        schema.alter("projects", |table| {
            table.change("title").not_translated();
            table.change("about").not_translated();
        });
    }
}

#[test]
fn a_table_that_translates_nothing_more_keeps_the_steps_of_its_own_rows() {
    let directory = TempDirectory::new("translated-no-more");
    run(async {
        let states = write_steps(&directory).await;
        let story = open(
            &directory,
            migrations![CreateProjects, UnmarkProjects],
            &["projects"],
        )
        .await;
        for step in [6, 5, 4, 0] {
            story.undo().await;
            assert_eq!(held(&story).await, states[step][..1], "step {step}");
        }
        // Step 1 only added the languages, whose history is gone.
        assert_eq!(story.standing().await, (1, false, true));
        assert_eq!(
            story
                .rows("SELECT code FROM _translation_languages ORDER BY code")
                .await,
            json!([["ar"], ["en"], ["fr"]])
        );
        story.close().await;
    });
}
