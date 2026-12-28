use serde_json::json;

use super::super::Relations;
use crate::migrate::{Migration, Schema};

/// Projects translated in two columns whatever their case, one of them indexed, and their lines,
/// translated in one.
pub(super) struct CreateTranslated;

impl Migration for CreateTranslated {
    const NAME: &'static str = "create_translated";

    fn up(schema: &mut Schema) {
        schema.create("projects", |table| {
            table.id();
            table.text("title").nocase().unique().translated();
            table.text("about").nocase().translated();
            table.text("path");
            table.recorded();
        });
        schema.create("lines", |table| {
            table.id();
            table.integer("project_id").references("projects");
            table.text("text").translated();
            table.recorded();
        });
    }
}

pub(super) const TABLES: &[&str] = &[
    "projects",
    "lines",
    "_translation_languages",
    "_translation_texts_projects$title",
    "_translation_texts_projects$about",
    "_translation_texts_lines$text",
    "_translation_shown_projects",
    "_translation_versions_projects",
    "_translation_versions_lines",
];

/// What the app's own models say.
pub(super) fn relations() -> Relations {
    serde_json::from_value(json!({
        "pointers": [{
            "child": "lines", "columns": ["project_id"], "parent": "projects",
            "parentColumns": ["id"], "emptied": ["project_id"], "kind": null, "onDelete": "cascade",
        }],
        "stamps": {},
    }))
    .unwrap()
}
