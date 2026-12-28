use super::*;
use crate::migrate::{Blueprint, Layout, Type};

/// Plans a migration that is only `up`.
fn plan(up: impl FnOnce(&mut Schema)) {
    let mut schema = Schema::new("refused", Layout::default());
    up(&mut schema);
}

/// Plans a table `notes`, with a key and what `define` gives it.
fn plan_notes(define: impl FnOnce(&mut Blueprint)) {
    plan(|schema| {
        schema.create("notes", |table| {
            table.id();
            define(table);
        });
    });
}

/// Plans the notes, then what `change` does to them.
fn plan_notes_and(define: impl FnOnce(&mut Blueprint), change: impl FnOnce(&mut Blueprint)) {
    plan(|schema| {
        schema.create("notes", |table| {
            table.id();
            define(table);
        });
        schema.alter("notes", change);
    });
}

/// Plans what `up` does after the projects are made.
fn plan_after_projects(up: impl FnOnce(&mut Schema)) {
    plan(|schema| {
        CreateProjects::up(schema);
        up(schema);
    });
}

#[test]
#[should_panic(expected = "migration refused: column size of notes is translated and not text")]
fn only_text_is_translated() {
    plan_notes(|table| {
        table.integer("size").translated();
    });
}

#[test]
#[should_panic(expected = "column ref of notes is translated and not text")]
fn a_uuid_is_no_text_to_translate() {
    plan_notes(|table| {
        table.uuid("ref").translated();
    });
}

#[test]
#[should_panic(expected = "column loud of notes is translated and generated")]
fn a_generated_column_is_not_translated() {
    plan_notes(|table| {
        table.text("body").translated();
        table.text("loud").generated("upper(body)").translated();
    });
}

#[test]
#[should_panic(expected = "column code of notes is translated and in the primary key")]
fn a_key_is_not_translated() {
    plan(|schema| {
        schema.create("notes", |table| {
            table.text("code").translated();
            table.primary(&["code"]);
        });
    });
}

#[test]
#[should_panic(expected = "column place of notes is translated and references a table")]
fn a_reference_is_not_translated() {
    plan(|schema| {
        schema.create("places", |table| {
            table.text("name");
            table.primary(&["name"]);
        });
        schema.create("notes", |table| {
            table.id();
            table.text("place").references("places").translated();
        });
    });
}

#[test]
#[should_panic(
    expected = "table notes has translated columns, so the name of its column $kind cannot hold a $"
)]
fn a_column_beside_a_translated_one_does_not_begin_with_a_dollar() {
    plan_notes(|table| {
        table.text("body").translated();
        table.text("$kind");
    });
}

#[test]
#[should_panic(expected = "the name of its column body$text cannot hold a $")]
fn a_column_does_not_take_a_name_the_view_adds() {
    plan_notes(|table| {
        table.text("body").translated();
        table.text("body$text");
    });
}

#[test]
#[should_panic(expected = "the name of its column body$long cannot hold a $")]
fn a_translated_column_has_no_dollar_in_its_name() {
    plan_notes(|table| {
        table.text("body$long").translated();
    });
}

#[test]
#[should_panic(expected = "table my$notes has translated columns, so its name cannot hold a $")]
fn a_translated_table_has_no_dollar_in_its_name() {
    plan(|schema| {
        schema.create("my$notes", |table| {
            table.id();
            table.text("body").translated();
        });
    });
}

#[test]
fn a_dollar_is_free_where_nothing_is_translated() {
    plan(|schema| {
        schema.create("my$notes", |table| {
            table.id();
            table.text("$body");
        });
    });
}

#[test]
#[should_panic(
    expected = "the index on notes (place, title) holds the translated column title, and an index of \
                several columns with a translated one is not built yet: index title alone"
)]
fn a_translated_column_is_not_in_an_index_of_several() {
    plan_notes(|table| {
        table.integer("place");
        table.text("title").translated();
        table.unique(&["place", "title"]);
    });
}

#[test]
#[should_panic(expected = "column active of users is translated and not text")]
fn a_column_that_is_not_text_is_not_marked() {
    plan(|schema| {
        CreateUsers::up(schema);
        schema.alter("users", |table| {
            table.change("active").translated();
        });
    });
}

#[test]
#[should_panic(expected = "column place of notes is translated and in the primary key")]
fn a_key_is_not_marked() {
    plan(|schema| {
        schema.create("notes", |table| {
            table.text("place");
            table.primary(&["place"]);
        });
        schema.alter("notes", |table| {
            table.change("place").translated();
        });
    });
}

#[test]
#[should_panic(expected = "column title of projects is translated and not text")]
fn a_translated_column_does_not_become_another_type() {
    plan_after_projects(|schema| {
        schema.alter("projects", |table| {
            table.change("title").retype(Type::Json);
        });
    });
}

#[test]
#[should_panic(expected = "column about of projects is translated and generated")]
fn a_translated_column_does_not_become_generated() {
    plan_after_projects(|schema| {
        schema.alter("projects", |table| {
            table.change("about").generated("upper(path)");
        });
    });
}

#[test]
#[should_panic(expected = "the index on projects (path, about) holds the translated column about")]
fn a_translated_column_is_not_given_an_index_of_several() {
    plan_after_projects(|schema| {
        schema.alter("projects", |table| table.index(&["path", "about"]));
    });
}

#[test]
#[should_panic(expected = "the index on notes (place, title) holds the translated column title")]
fn a_column_in_an_index_of_several_is_not_marked() {
    plan_notes_and(
        |table| {
            table.integer("place");
            table.text("title");
            table.unique(&["place", "title"]);
        },
        |table| {
            table.change("title").translated();
        },
    );
}

#[test]
#[should_panic(expected = "the name of its column my$path cannot hold a $")]
fn a_column_beside_a_translated_one_is_not_given_a_dollar() {
    plan_after_projects(|schema| {
        schema.alter("projects", |table| table.rename("path", "my$path"));
    });
}

#[test]
#[should_panic(expected = "table my$projects has translated columns, so its name cannot hold a $")]
fn a_translated_table_is_not_given_a_dollar() {
    plan_after_projects(|schema| schema.rename("projects", "my$projects"));
}

#[test]
fn a_column_that_ends_an_alteration_as_text_is_marked_whatever_it_was() {
    plan_notes_and(
        |table| {
            table.json("title");
            table.text("body$long");
        },
        |table| {
            table.change("title").translated();
            table.rename("body$long", "body");
            table.change("title").retype(Type::Text);
        },
    );
}

#[test]
#[should_panic(expected = "\"_translation_notes\" cannot name a table")]
fn a_table_does_not_take_a_name_of_the_crate_s() {
    plan(|schema| {
        schema.create("_translation_notes", |table| {
            table.id();
        });
    });
}

#[test]
#[should_panic(expected = "\"_Translation_users\" cannot name a table")]
fn a_table_is_not_given_a_name_of_the_crate_s() {
    plan(|schema| {
        CreateUsers::up(schema);
        schema.rename("users", "_Translation_users");
    });
}

#[test]
#[should_panic(expected = "\"_translation_all\" cannot name a table")]
fn a_view_does_not_take_a_name_of_the_crate_s() {
    plan(|schema| schema.view("_translation_all", "SELECT 1"));
}

#[test]
#[should_panic(expected = "_translation_languages is the crate's own")]
fn a_hidden_table_is_not_altered() {
    plan_after_projects(|schema| {
        schema.alter("_translation_languages", |table| {
            table.change("code").retype(Type::Integer);
        });
    });
}

#[test]
#[should_panic(expected = "_translation_shown_projects is the crate's own")]
fn a_hidden_table_is_not_renamed() {
    plan_after_projects(|schema| schema.rename("_translation_shown_projects", "titles"));
}

#[test]
#[should_panic(expected = "_translation_texts_projects$title is the crate's own")]
fn a_hidden_table_is_not_dropped() {
    plan_after_projects(|schema| schema.drop("_translation_texts_projects$title"));
}

#[test]
#[should_panic(expected = "_translation_texts_lines$text is the crate's own")]
fn the_history_of_a_hidden_table_is_not_converted() {
    plan(|schema| {
        CreateLines::up(schema);
        schema.convert_history("_translation_texts_lines$text", |_| {});
    });
}

#[test]
#[should_panic(expected = "_translation_versions_projects is the crate's own")]
fn the_view_of_a_translated_table_is_not_dropped() {
    plan_after_projects(|schema| schema.drop_view("_translation_versions_projects"));
}
