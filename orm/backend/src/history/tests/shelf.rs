use serde_json::json;

use super::{Relations, Story, TempDirectory};
use crate::migrate::{Migration, Schema};
use crate::migrations;

/// Rows known by what the user names them: folders by their path, whose labels each have a place
/// of their own, pages by a slug of their title, and notes on a page or a picture, which is not
/// recorded.
pub(super) struct CreateShelf;

impl Migration for CreateShelf {
    const NAME: &'static str = "create_shelf";

    fn up(schema: &mut Schema) {
        schema.create("pictures", |table| {
            table.id();
            table.text("file");
        });
        schema.create("folders", |table| {
            table.text("path").nocase();
            table.text("body");
            table.primary(&["path"]);
            table.recorded();
        });
        schema.create("labels", |table| {
            table.id();
            table.text("folder").references("folders");
            table.integer("place").nullable().unique();
            table
                .integer("picture_id")
                .nullable()
                .references("pictures");
            table.recorded();
        });
        schema.create("pages", |table| {
            table.id();
            table.text("title");
            table.text("slug").generated("lower(title)").unique();
            table.recorded();
        });
        schema.create("notes", |table| {
            table.id();
            table.text("target_kind").nullable();
            table.text("target_id").nullable();
            table.integer("cover_id").nullable();
            table.text("text");
            table.recorded();
        });
        schema.create("visits", |table| {
            table.id();
            table.text("folder").nullable().references("folders");
        });
    }
}

pub(super) const TABLES: &[&str] = &["pictures", "folders", "labels", "pages", "notes", "visits"];

pub(super) fn relations() -> Relations {
    let pointer = |child: &str, column: &str, parent: &str, key: &str, on_delete: &str| {
        json!({
            "child": child, "columns": [column], "parent": parent, "parentColumns": [key],
            "emptied": [column], "kind": null, "onDelete": on_delete,
        })
    };
    let note = |parent: &str, kind: &str| {
        json!({
            "child": "notes", "columns": ["target_id"], "parent": parent, "parentColumns": ["id"],
            "emptied": ["target_kind", "target_id"], "kind": ["target_kind", kind],
            "onDelete": "cascade",
        })
    };
    serde_json::from_value(json!({
        "pointers": [
            pointer("labels", "folder", "folders", "path", "cascade"),
            pointer("labels", "picture_id", "pictures", "id", "restrict"),
            pointer("notes", "cover_id", "pictures", "id", "nullify"),
            pointer("visits", "folder", "folders", "path", "nullify"),
            note("pages", "page"),
            note("pictures", "picture"),
        ],
        "stamps": {},
    }))
    .unwrap()
}

pub(super) async fn open(directory: &TempDirectory) -> Story {
    Story::open_as(directory, migrations![CreateShelf], TABLES, relations)
        .await
        .unwrap()
}
