use harness::sqlite::migrate::{DateStorage, Migration, Migrations, Schema};
use harness::sqlite::migrations;

/// Translated tables on both sides of one that is not, all recorded, beside one that is
/// translated alone.
pub fn cookbook() -> Migrations {
    migrations![CreateCookbook]
}

struct CreateCookbook;

impl Migration for CreateCookbook {
    const NAME: &'static str = "create_cookbook";

    fn up(schema: &mut Schema) {
        schema.create("cookbook_chapters", |table| {
            table.uuid_id();
            table.text("title").nocase().unique().translated();
            table.recorded();
        });
        schema.create("cookbook_authors", |table| {
            table.id();
            table.text("name");
            table.recorded();
        });
        schema.create("cookbook_recipes", |table| {
            table.id();
            table.uuid("chapter_id").references("cookbook_chapters");
            table
                .integer("author_id")
                .nullable()
                .references("cookbook_authors");
            table.text("title").translated();
            table.text("about").nullable().translated();
            table.integer("minutes");
            table.index(&["title"]);
            table.recorded();
        });
        schema.create("cookbook_steps", |table| {
            table.id();
            table.integer("recipe_id").references("cookbook_recipes");
            table.text("text").translated();
            table.recorded();
        });
        schema.create("cookbook_tags", |table| {
            table.id();
            table.text("label").translated();
            table.recorded();
        });
        schema.create("cookbook_taggings", |table| {
            table.id();
            table.integer("recipe_id").references("cookbook_recipes");
            table.integer("tag_id").references("cookbook_tags");
            table.recorded();
        });
        schema.create("cookbook_notes", |table| {
            table.id();
            table.text("target_kind");
            table.integer("target_id");
            table.text("body").translated();
            table.unique(&["target_kind", "target_id", "body"]);
            table.recorded();
        });
        schema.create("cookbook_tips", |table| {
            table.id();
            table.text("text").translated();
            table.text("level").nullable().translated();
            table.json("tags").nullable();
            table.date("created_at", DateStorage::Iso);
            table.date("updated_at", DateStorage::Iso);
        });
    }
}
