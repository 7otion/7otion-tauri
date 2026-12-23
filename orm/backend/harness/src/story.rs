use harness::sqlite::migrate::{DateStorage, Migration, Migrations, Schema};
use harness::sqlite::migrations;

/// Recorded tables with every kind of relation, beside two that are not.
pub fn story() -> Migrations {
    migrations![CreateStory]
}

/// `story`, with a table its scenes cascade into that is not recorded.
pub fn leaky_story() -> Migrations {
    migrations![CreateStory, CreateClips]
}

struct CreateStory;

impl Migration for CreateStory {
    const NAME: &'static str = "create_story";

    fn up(schema: &mut Schema) {
        schema.create("story_pictures", |table| {
            table.id();
            table.text("file");
        });
        schema.create("story_actions", |table| {
            table.integer("step_id");
            table.text("text");
            table.primary(&["step_id"]);
        });
        schema.create("story_places", |table| {
            table.id();
            table.text("name");
            table.recorded();
        });
        schema.create("story_scenes", |table| {
            table.id();
            table.text("title");
            table.text("position");
            table
                .integer("place_id")
                .nullable()
                .references("story_places");
            table.json("mood").nullable();
            table.date("created_at", DateStorage::UnixMs);
            table.date("updated_at", DateStorage::UnixMs);
            table.recorded();
        });
        schema.create("story_lines", |table| {
            table.id();
            table.integer("scene_id").references("story_scenes");
            table.text("text");
            table.integer("size").generated("length(text)");
            table.recorded();
        });
        schema.create("story_shots", |table| {
            table.id();
            table.integer("line_id").unique().references("story_lines");
            table
                .integer("picture_id")
                .nullable()
                .references("story_pictures");
            table.recorded();
        });
        schema.create("story_notes", |table| {
            table.id();
            table.text("target_kind");
            table.integer("target_id");
            table.text("text");
            table.recorded();
        });
        schema.create("story_tags", |table| {
            table.text("name");
            table.integer("scene_id").references("story_scenes");
            table.primary(&["scene_id", "name"]);
            table.recorded();
        });
    }
}

struct CreateClips;

impl Migration for CreateClips {
    const NAME: &'static str = "create_clips";

    fn up(schema: &mut Schema) {
        schema.create("story_clips", |table| {
            table.id();
            table.integer("scene_id").references("story_scenes");
        });
    }
}
