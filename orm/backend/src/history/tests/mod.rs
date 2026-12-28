//! What a file's history promises, against real files.

mod carrying;
mod clearing;
mod keys;
mod pointing;
mod recording;
mod repeating;
mod shelf;
mod translating;
mod travelling;
mod uniques;
mod watching;

use std::collections::HashMap;
use std::future::Future;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde_json::{Value as JsonValue, json};

use super::{Destination, Direction, Moved, Relations};
use crate::database::Database;
use crate::databases::HandleId;
use crate::migrate::{Migration, Migrations, Schema};
use crate::{Databases, migrations};

struct TempDirectory(PathBuf);

impl TempDirectory {
    fn new(name: &str) -> Self {
        let path = std::env::temp_dir().join(format!(
            "tauri-plugin-7otion-sqlite-history-{}-{name}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}

impl Drop for TempDirectory {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn run<F: Future>(future: F) -> F::Output {
    tauri::async_runtime::block_on(future)
}

/// A story: scenes hold lines, a line may have one shot and answer another line, and a shot may
/// use a picture, which is not recorded.
struct CreateStory;

impl Migration for CreateStory {
    const NAME: &'static str = "create_story";

    fn up(schema: &mut Schema) {
        schema.create("pictures", |table| {
            table.id();
            table.text("file");
        });
        schema.create("places", |table| {
            table.id();
            table.text("name").nocase();
            table.recorded();
        });
        schema.create("scenes", |table| {
            table.id();
            table.text("title");
            table.integer("place_id").nullable().references("places");
            table.real("length").nullable();
            table.blob("art").nullable();
            table.integer("updated_at").default(0);
            table.recorded();
        });
        schema.create("lines", |table| {
            table.id();
            table.integer("scene_id").references("scenes");
            table.integer("answers_id").nullable().references("lines");
            table.text("text");
            table.integer("size").generated("length(text)");
            table.recorded();
        });
        schema.create("shots", |table| {
            table.id();
            table.integer("line_id").unique().references("lines");
            table
                .integer("picture_id")
                .nullable()
                .references("pictures");
            table.recorded();
        });
        schema.create("tags", |table| {
            table.integer("scene_id").references("scenes");
            table.text("name");
            table.integer("sort").default(0);
            table.primary(&["scene_id", "name"]);
            table.recorded();
        });
    }
}

const TABLES: &[&str] = &["pictures", "places", "scenes", "lines", "shots", "tags"];

fn relations() -> Relations {
    let pointer = |child: &str, column: &str, parent: &str, on_delete: &str| {
        json!({
            "child": child, "columns": [column], "parent": parent, "parentColumns": ["id"],
            "emptied": [column], "kind": null, "onDelete": on_delete,
        })
    };
    serde_json::from_value(json!({
        "pointers": [
            pointer("scenes", "place_id", "places", "nullify"),
            pointer("lines", "scene_id", "scenes", "cascade"),
            pointer("lines", "answers_id", "lines", "nullify"),
            pointer("shots", "line_id", "lines", "cascade"),
            pointer("shots", "picture_id", "pictures", "restrict"),
            pointer("tags", "scene_id", "scenes", "cascade"),
        ],
        "stamps": { "scenes": ["updated_at"] },
    }))
    .unwrap()
}

/// One open file, as a page holds it.
struct Story {
    databases: Databases,
    database: Arc<Database>,
    handle: HandleId,
    /// Every notice sent to the open pages, as they get it.
    notices: Arc<Mutex<Vec<JsonValue>>>,
    tables: &'static [&'static str],
    relations: fn() -> Relations,
}

impl Story {
    async fn open(directory: &TempDirectory) -> Self {
        Self::open_with(directory, migrations![CreateStory])
            .await
            .unwrap()
    }

    async fn open_with(directory: &TempDirectory, set: Migrations) -> crate::Result<Self> {
        Self::open_as(directory, set, TABLES, relations).await
    }

    async fn open_as(
        directory: &TempDirectory,
        set: Migrations,
        tables: &'static [&'static str],
        relations: fn() -> Relations,
    ) -> crate::Result<Self> {
        let notices = Arc::new(Mutex::new(Vec::new()));
        let told = notices.clone();
        let databases = Databases::new(
            Some(directory.0.clone()),
            HashMap::from([("app".to_owned(), set)]),
        )
        .notifying(Arc::new(move |notice| {
            told.lock()
                .unwrap()
                .push(serde_json::to_value(notice).unwrap());
        }));
        let (handle, database) = databases
            .load_handle("app.sqlite", Some("app"), None, "main")
            .await?;
        Ok(Self {
            databases,
            database,
            handle,
            notices,
            tables,
            relations,
        })
    }

    async fn close(self) {
        self.databases.close(self.database.id()).await.unwrap();
    }

    /// One statement outside a transaction: one step.
    async fn write(&self, sql: &str) {
        self.database
            .run(self.handle, sql, vec![], None)
            .await
            .unwrap_or_else(|failure| panic!("{sql}: {}", failure.error));
    }

    /// `write`, and the step it made.
    async fn write_step(&self, sql: &str) -> i64 {
        self.write(sql).await;
        self.current().await
    }

    /// Several statements in one transaction: one step. The id it was given.
    async fn transact(&self, statements: &[&str]) -> i64 {
        let tx = self.database.begin(self.handle).await.unwrap();
        let step = self.database.step_of(self.handle, tx).await.unwrap();
        for sql in statements {
            self.database
                .run(self.handle, sql, vec![], Some(tx))
                .await
                .unwrap_or_else(|failure| panic!("{sql}: {}", failure.error));
        }
        self.database.commit(self.handle, tx).await.unwrap();
        step.unwrap()
    }

    async fn rows(&self, sql: &str) -> JsonValue {
        json!(
            self.database
                .run(self.handle, sql, vec![], None)
                .await
                .unwrap_or_else(|failure| panic!("{sql}: {}", failure.error))
                .rows
        )
    }

    /// Everything the tables hold.
    async fn all(&self) -> JsonValue {
        let mut all = serde_json::Map::new();
        for table in self.tables {
            let rows = self
                .rows(&format!("SELECT * FROM {table} ORDER BY 1, 2"))
                .await;
            all.insert((*table).to_owned(), rows);
        }
        JsonValue::Object(all)
    }

    /// Where the history stands: the step, and whether it can be undone and redone.
    async fn standing(&self) -> (i64, bool, bool) {
        let position = self.database.position().await.unwrap().unwrap();
        (position.current, position.undoable, position.redoable)
    }

    async fn current(&self) -> i64 {
        self.standing().await.0
    }

    async fn travel(&self, to: Destination, leaves_out: bool) -> crate::Result<JsonValue> {
        self.database
            .travel(self.handle, to, (self.relations)(), leaves_out)
            .await
            .map(wire)
    }

    async fn undo(&self) -> JsonValue {
        clean(self.travel(Destination::Undo, false).await.unwrap())
    }

    async fn redo(&self) -> JsonValue {
        clean(self.travel(Destination::Redo, false).await.unwrap())
    }

    async fn go_to(&self, step: i64) -> JsonValue {
        clean(self.travel(Destination::Step(step), false).await.unwrap())
    }

    /// `choose` keeps `now` or `step` for every clash; None gives no choice.
    async fn repeat(
        &self,
        step: i64,
        direction: Direction,
        choose: Option<&str>,
    ) -> crate::Result<JsonValue> {
        let mut choices = HashMap::new();
        loop {
            let moved = wire(
                self.database
                    .repeat(
                        self.handle,
                        step,
                        direction,
                        (self.relations)(),
                        choices.clone(),
                    )
                    .await?,
            );
            let clashes = moved["clashes"].as_array().unwrap().clone();
            let Some(keep) = choose.filter(|_| !clashes.is_empty()) else {
                return Ok(moved);
            };
            for clash in clashes {
                let id = clash["id"].as_str().unwrap().to_owned();
                let keep = serde_json::from_value(json!(keep)).unwrap();
                assert!(
                    choices.insert(id, keep).is_none(),
                    "{clash} was decided already"
                );
            }
        }
    }

    async fn take_back(&self, step: i64) -> JsonValue {
        self.repeat(step, Direction::TakeBack, None).await.unwrap()
    }
}

fn wire(moved: Moved) -> JsonValue {
    serde_json::to_value(moved).unwrap()
}

/// The rows of a move that met no clash.
fn clean(moved: JsonValue) -> JsonValue {
    assert_eq!(moved["clashes"], json!([]));
    moved["rows"].clone()
}

/// Each clash's reason, table and column.
fn reasons(moved: &JsonValue) -> Vec<(String, String, Option<String>)> {
    let text = |value: &JsonValue| value.as_str().map(str::to_owned);
    moved["clashes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|clash| {
            (
                text(&clash["reason"]).unwrap(),
                text(&clash["table"]).unwrap(),
                text(&clash["column"]),
            )
        })
        .collect()
}
