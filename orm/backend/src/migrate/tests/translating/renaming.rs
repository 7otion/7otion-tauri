use super::altering::{ABOUTS, TITLES, altered, reshaped};
use super::*;
use crate::migrate::{Blueprint, Type};

#[test]
fn the_translations_of_a_renamed_column_follow_it() {
    run(async {
        let file = altered("renamed-column", |table| table.rename("title", "name")).await;
        assert_eq!(file.texts("projects$name").await, TITLES);
        assert_eq!(file.texts("projects$about").await, ABOUTS);

        let file = altered("renamed-case", |table| table.rename("title", "Title")).await;
        assert_eq!(file.texts("projects$Title").await, TITLES);
    });
}

#[test]
fn two_columns_that_trade_names_keep_their_translations() {
    run(async {
        let file = altered("traded", |table| {
            table.rename("title", "held");
            table.rename("about", "title");
            table.rename("held", "about");
        })
        .await;
        assert_eq!(file.texts("projects$about").await, TITLES);
        assert_eq!(file.texts("projects$title").await, ABOUTS);
    });
}

#[test]
fn the_hidden_tables_follow_a_key_renamed_and_retyped() {
    run(async {
        let file = altered("key", |table| {
            table.rename("id", "code");
            table.change("code").retype(Type::Text);
        })
        .await;
        assert_eq!(file.texts("projects$title").await, TITLES);
        assert_eq!(file.texts("projects$about").await, ABOUTS);
        assert_eq!(
            file.strings(
                "SELECT DISTINCT typeof(code) FROM (
                     SELECT code FROM projects
                     UNION ALL SELECT code FROM _translation_shown_projects
                     UNION ALL SELECT code FROM \"_translation_texts_projects$title\"
                     UNION ALL SELECT code FROM \"_translation_texts_projects$about\")"
            )
            .await,
            ["text"]
        );
    });
}

struct CreateSigns;

impl Migration for CreateSigns {
    const NAME: &'static str = "create_signs";

    fn up(schema: &mut Schema) {
        schema.create("signs", |table| {
            table.integer("street");
            table.integer("number");
            table.text("words").translated();
            table.index(&["words"]);
            table.primary(&["street", "number"]);
        });
        schema.execute(ADD_LANGUAGES);
    }
}

#[test]
fn two_key_columns_trade_names_in_every_hidden_table() {
    run(async {
        let file = Reshaped::of(
            "key-traded",
            || crate::migrations![CreateSigns],
            r#"INSERT INTO signs VALUES (1, 2, 'In'), (2, 1, 'Out');
               INSERT INTO "_translation_texts_signs$words" VALUES
                   (1, 2, 'fr', 'Entrée', 'In'), (2, 1, 'fr', 'Sortie', 'Out')"#,
            |schema| {
                schema.alter("signs", |table| {
                    table.rename("street", "held");
                    table.rename("number", "street");
                    table.rename("held", "number");
                });
            },
        )
        .await;
        assert_eq!(
            file.strings(
                "SELECT number || '/' || street || words FROM _translation_versions_signs \
                 WHERE \"$language\" = 'fr' ORDER BY number"
            )
            .await,
            ["1/2Entrée", "2/1Sortie"]
        );
    });
}

#[test]
fn a_renamed_table_keeps_every_translation() {
    run(async {
        let file = reshaped("renamed-table", |schema| schema.rename("projects", "works")).await;
        assert_eq!(file.texts("works$title").await, TITLES);
        assert_eq!(file.texts("works$about").await, ABOUTS);
        assert_eq!(
            file.strings("SELECT name FROM sqlite_schema WHERE instr(sql, 'projects')")
                .await,
            [""; 0]
        );

        let file = reshaped("renamed-table-case", |schema| {
            schema.rename("projects", "Projects");
        })
        .await;
        assert_eq!(file.texts("Projects$title").await, TITLES);
    });
}

#[test]
fn a_column_and_its_table_are_renamed_in_one_migration() {
    run(async {
        let renames: [fn(&mut Schema); 2] = [
            |schema| {
                schema.alter("projects", |table| table.rename("title", "name"));
                schema.rename("projects", "works");
            },
            |schema| {
                schema.rename("projects", "works");
                schema.alter("works", |table| table.rename("title", "name"));
            },
        ];
        for (number, up) in renames.into_iter().enumerate() {
            let file = reshaped(&format!("renamed-both-{number}"), up).await;
            assert_eq!(file.texts("works$name").await, TITLES);
            assert_eq!(file.texts("works$about").await, ABOUTS);
        }
    });
}

#[test]
fn a_column_is_renamed_and_marked_or_unmarked_at_once() {
    run(async {
        let changes: [fn(&mut Blueprint); 2] = [
            |table| {
                table.rename("path", "place");
                table.change("place").translated();
                table.change("title").not_translated();
                table.rename("title", "name");
            },
            |table| {
                table.change("path").translated();
                table.rename("path", "place");
                table.rename("title", "name");
                table.change("name").not_translated();
            },
        ];
        for (number, change) in changes.into_iter().enumerate() {
            let file = altered(&format!("renamed-marked-{number}"), change).await;
            assert_eq!(
                file.strings(
                    "SELECT name FROM sqlite_schema \
                     WHERE type = 'table' AND name LIKE '%texts%' ORDER BY name"
                )
                .await,
                [
                    "_translation_texts_projects$about",
                    "_translation_texts_projects$place"
                ]
            );
            assert_eq!(file.texts("projects$about").await, ABOUTS);
            assert_eq!(file.texts("projects$place").await, [""; 0]);
        }
    });
}
