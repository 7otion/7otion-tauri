//! One title per chapter, in every language.

use serde_json::{Value as JsonValue, json};

use super::super::{Direction, Relations, Story, TempDirectory, clean, reasons, run};
use crate::error::Code;
use crate::migrate::{Migration, Schema};
use crate::{Result, migrations};

struct CreateScenes;

impl Migration for CreateScenes {
    const NAME: &'static str = "create_scenes";

    fn up(schema: &mut Schema) {
        schema.create("chapters", |table| {
            table.id();
            table.text("name").default("");
            table.recorded();
        });
        schema.create("scenes", |table| {
            table.id();
            table.integer("chapter_id").references("chapters");
            table.text("title").nocase().translated();
            table.unique(&["chapter_id", "title"]);
            table.recorded();
        });
    }
}

const TABLES: &[&str] = &[
    "chapters",
    "scenes",
    "_translation_languages",
    "_translation_texts_scenes$title",
    "_translation_shown_scenes",
    "_translation_versions_scenes",
];

/// A shown row that is not as the scenes and their translations have it, or that is not there.
const WRONG: &str = r#"WITH wanted AS (
    SELECT b."id", l."code", coalesce(t."$text", b."title") COLLATE BINARY,
        t."$text" COLLATE BINARY, b."chapter_id"
    FROM "scenes" AS b
    JOIN "_translation_languages" AS l ON l."is_main" = 0
    LEFT JOIN "_translation_texts_scenes$title" AS t ON t."id" = b."id" AND t."$language" = l."code"
), held AS (
    SELECT "id", "$language", "title" COLLATE BINARY, "title$text" COLLATE BINARY, "chapter_id"
    FROM "_translation_shown_scenes"
)
SELECT * FROM (SELECT * FROM wanted EXCEPT SELECT * FROM held)
UNION ALL
SELECT * FROM (SELECT * FROM held EXCEPT SELECT * FROM wanted)"#;

/// Two chapters of scenes, what is shown of which is checked after everything done to them.
struct Ruled {
    story: Story,
}

impl Ruled {
    /// 'Fog' and 'Rain' in chapter 1, 'Snow' in chapter 2; the first and the last have French.
    async fn open(directory: &TempDirectory) -> Self {
        let story = Story::open_as(
            directory,
            migrations![CreateScenes],
            TABLES,
            Relations::default,
        )
        .await
        .unwrap();
        let ruled = Self { story };
        for sql in [
            "INSERT INTO _translation_languages (code, is_main) VALUES ('en', 1), ('fr', 0)",
            "INSERT INTO chapters (id) VALUES (1), (2)",
            "INSERT INTO scenes (chapter_id, title) VALUES (1, 'Fog'), (1, 'Rain'), (2, 'Snow')",
        ] {
            ruled.write(sql).await;
        }
        ruled.translate(1, "Brume").await;
        ruled.translate(3, "Neige").await;
        ruled
    }

    async fn check(&self) {
        assert_eq!(self.story.rows(WRONG).await, json!([]));
    }

    /// The step it made.
    async fn write(&self, sql: &str) -> i64 {
        self.story.write(sql).await;
        self.check().await;
        self.story.current().await
    }

    async fn translate(&self, scene: i64, title: &str) -> i64 {
        self.write(&save_sql(scene, title)).await
    }

    /// What the refused statement says of the rule.
    async fn refused(&self, sql: &str) -> (Code, Vec<String>) {
        let run = self
            .story
            .database
            .run(self.story.handle, sql, vec![], None);
        let error = run.await.unwrap_err().error;
        self.check().await;
        (error.code(), error.columns())
    }

    async fn repeat(&self, step: i64, choose: Option<&str>) -> Result<JsonValue> {
        let moved = self.story.repeat(step, Direction::TakeBack, choose).await?;
        self.check().await;
        Ok(moved)
    }

    /// Every scene as `chapter title translation`.
    async fn scenes(&self) -> JsonValue {
        self.story
            .rows(
                r#"SELECT b."chapter_id", b."title", t."$text" FROM "scenes" AS b
                   LEFT JOIN "_translation_texts_scenes$title" AS t ON t."id" = b."id"
                   ORDER BY b."id""#,
            )
            .await
    }
}

fn save_sql(scene: i64, title: &str) -> String {
    format!(
        r#"INSERT INTO "_translation_texts_scenes$title"
           SELECT "id", 'fr', '{title}', "title" FROM "scenes" WHERE "id" = {scene}
           ON CONFLICT DO UPDATE SET "$text" = excluded."$text""#
    )
}

fn taken() -> (Code, Vec<String>) {
    (
        Code::Unique,
        vec!["chapter_id".to_owned(), "title".to_owned()],
    )
}

#[test]
fn what_is_shown_follows_every_write_and_its_undo() {
    let directory = TempDirectory::new("ruled-shown");
    run(async {
        let ruled = Ruled::open(&directory).await;
        let start = ruled.story.all().await;
        let writes = [
            "INSERT INTO scenes (chapter_id, title) VALUES (2, 'Hail')".to_owned(),
            "UPDATE scenes SET chapter_id = 2 WHERE id = 1".to_owned(),
            "UPDATE scenes SET title = 'Mist' WHERE id = 1".to_owned(),
            save_sql(2, "Pluie"),
            r#"DELETE FROM "_translation_texts_scenes$title" WHERE "id" = 1"#.to_owned(),
            "INSERT INTO _translation_languages (code) VALUES ('ar')".to_owned(),
            "DELETE FROM _translation_languages WHERE code = 'fr'".to_owned(),
            "DELETE FROM scenes WHERE id = 3".to_owned(),
        ];
        for sql in &writes {
            ruled.write(sql).await;
        }
        let end = ruled.story.all().await;
        for _ in &writes {
            ruled.story.undo().await;
            ruled.check().await;
        }
        assert_eq!(ruled.story.all().await, start);
        for _ in &writes {
            ruled.story.redo().await;
            ruled.check().await;
        }
        assert_eq!(ruled.story.all().await, end);
        ruled.story.close().await;
    });
}

#[test]
fn a_title_is_one_scene_s_in_a_chapter_among_the_translations() {
    let directory = TempDirectory::new("ruled-rule");
    run(async {
        let ruled = Ruled::open(&directory).await;
        assert_eq!(ruled.refused(&save_sql(2, "BRUME")).await, taken());
        // The base title of another scene is in nobody's way, nor is a title of another chapter.
        ruled.translate(2, "Fog").await;
        ruled.translate(2, "Neige").await;
        assert_eq!(
            ruled
                .refused("UPDATE scenes SET chapter_id = 1 WHERE id = 3")
                .await,
            taken()
        );
        // Without French, what both would show is the same.
        ruled
            .write("INSERT INTO scenes (chapter_id, title) VALUES (1, 'Brume')")
            .await;
        ruled.story.close().await;
    });
}

#[test]
fn a_translation_taken_back_to_a_title_taken_since_is_a_clash() {
    let directory = TempDirectory::new("ruled-text-back");
    run(async {
        let ruled = Ruled::open(&directory).await;
        let step = ruled.translate(1, "Brouillard").await;
        ruled.translate(2, "Brume").await;
        let before = ruled.scenes().await;

        let moved = ruled.repeat(step, None).await.unwrap();
        let place = "_translation_texts_scenes$title".to_owned();
        assert_eq!(reasons(&moved), [("taken".to_owned(), place.clone(), None)]);
        assert_eq!(
            moved["clashes"][0]["others"],
            json!([{ "table": place, "key": { "id": 2, "$language": "fr" } }])
        );
        clean(ruled.repeat(step, Some("now")).await.unwrap());
        assert_eq!(ruled.scenes().await, before);
        clean(ruled.repeat(step, Some("step")).await.unwrap());
        assert_eq!(
            ruled.scenes().await,
            json!([[1, "Fog", "Brume"], [1, "Rain", null], [2, "Snow", "Neige"]])
        );
        ruled.story.undo().await;
        assert_eq!(ruled.scenes().await, before);
        ruled.story.close().await;
    });
}

#[test]
fn a_scene_taken_back_to_a_chapter_where_its_title_is_taken_is_a_clash() {
    let directory = TempDirectory::new("ruled-chapter-back");
    run(async {
        let ruled = Ruled::open(&directory).await;
        let step = ruled
            .write("UPDATE scenes SET chapter_id = 2 WHERE id = 1")
            .await;
        ruled.translate(2, "Brume").await;
        let before = ruled.scenes().await;

        let moved = ruled.repeat(step, None).await.unwrap();
        assert_eq!(
            reasons(&moved),
            [("taken".to_owned(), "scenes".to_owned(), None)]
        );
        clean(ruled.repeat(step, Some("now")).await.unwrap());
        assert_eq!(ruled.scenes().await, before);
        clean(ruled.repeat(step, Some("step")).await.unwrap());
        assert_eq!(
            ruled.scenes().await,
            json!([[1, "Fog", "Brume"], [1, "Rain", null], [2, "Snow", "Neige"]])
        );
        ruled.story.close().await;
    });
}

#[test]
fn titles_two_scenes_traded_are_traded_back() {
    let directory = TempDirectory::new("ruled-traded");
    run(async {
        let ruled = Ruled::open(&directory).await;
        ruled.translate(2, "Pluie").await;
        let before = ruled.scenes().await;
        let step = ruled
            .story
            .transact(&[
                &save_sql(1, "-"),
                &save_sql(2, "Brume"),
                &save_sql(1, "Pluie"),
            ])
            .await;
        ruled.write("INSERT INTO chapters (id) VALUES (3)").await;
        clean(ruled.repeat(step, None).await.unwrap());
        assert_eq!(ruled.scenes().await, before);
        ruled.story.close().await;
    });
}

#[test]
fn a_chapter_by_title_in_a_language_is_read_by_the_index() {
    let directory = TempDirectory::new("ruled-plan");
    run(async {
        let ruled = Ruled::open(&directory).await;
        let plan = ruled
            .story
            .rows(
                r#"EXPLAIN QUERY PLAN SELECT * FROM "_translation_versions_scenes"
                   WHERE "$language" = 'fr' AND "chapter_id" = 1 ORDER BY "title""#,
            )
            .await
            .to_string();
        assert!(
            plan.contains("_translation_shown_scenes_$language_chapter_id_title_index")
                && !plan.contains("TEMP B-TREE"),
            "{plan}"
        );
        ruled.story.close().await;
    });
}

#[test]
fn the_main_language_changes_where_scenes_trade_titles() {
    let directory = TempDirectory::new("ruled-main");
    run(async {
        let ruled = Ruled::open(&directory).await;
        ruled.translate(1, "Rain").await;
        ruled.translate(2, "Fog").await;
        let before = ruled.story.all().await;
        ruled
            .story
            .database
            .change_main_language(ruled.story.handle, "fr")
            .await
            .unwrap();
        ruled.check().await;
        assert_eq!(
            ruled.scenes().await,
            json!([[1, "Rain", "Fog"], [1, "Fog", "Rain"], [2, "Neige", "Snow"]])
        );
        ruled.story.undo().await;
        ruled.check().await;
        assert_eq!(ruled.story.all().await, before);
        ruled.story.close().await;
    });
}
