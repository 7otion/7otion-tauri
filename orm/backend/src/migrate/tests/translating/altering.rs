use super::*;
use crate::migrate::Blueprint;

const FILL: &str = r#"INSERT INTO projects (title, about, path) VALUES
        ('Photo', 'Of a photo', 'a'), ('Cooking', 'Of food', 'b'), ('Travel', '', 'c');
    INSERT INTO "_translation_texts_projects$title" VALUES
        (1, 'ar', 'صورة', 'Photo'), (1, 'fr', 'Image', 'Photo'), (2, 'fr', 'Cuisine', 'Food');
    INSERT INTO "_translation_texts_projects$about" VALUES
        (2, 'ar', 'طعام', 'Of food'), (3, 'fr', 'Loin', NULL)"#;

pub(super) const TITLES: [&str; 3] = ["1 ar صورة<Photo", "1 fr Image<Photo", "2 fr Cuisine<Food"];

pub(super) const ABOUTS: [&str; 2] = ["2 ar طعام<Of food", "3 fr Loin<-"];

/// The projects, filled in three languages, after `up` and after the file was opened again.
pub(super) async fn reshaped(name: &str, up: impl Fn(&mut Schema)) -> Reshaped {
    Reshaped::of(name, || crate::migrations![CreateProjects], FILL, up).await
}

/// The projects after one alteration.
pub(super) async fn altered(name: &str, change: impl Fn(&mut Blueprint)) -> Reshaped {
    reshaped(name, |schema| schema.alter("projects", &change)).await
}

#[test]
fn a_column_marked_starts_without_a_translation() {
    run(async {
        let file = altered("marked", |table| {
            table.change("path").unique().translated();
        })
        .await;
        assert_eq!(file.texts("projects$title").await, TITLES);
        assert_eq!(file.texts("projects$about").await, ABOUTS);
        assert_eq!(file.texts("projects$path").await, [""; 0]);
        assert_eq!(
            file.strings(
                "SELECT id || path || \"path$status\" FROM _translation_versions_projects \
                 WHERE \"$language\" = 'fr' ORDER BY id"
            )
            .await,
            ["1amissing", "2bmissing", "3cmissing"]
        );
    });
}

#[test]
fn the_first_column_marked_makes_the_languages() {
    run(async {
        let file = Reshaped::of(
            "marked-first",
            || crate::migrations![CreateUsers],
            "INSERT INTO users (name) VALUES ('Ann')",
            |schema| {
                schema.alter("users", |table| {
                    table.change("name").translated();
                    table.index(&["name"]);
                });
                schema.execute(ADD_LANGUAGES);
            },
        )
        .await;
        assert_eq!(
            file.strings("SELECT \"$language\" || name FROM _translation_shown_users")
                .await,
            ["arAnn", "frAnn"]
        );
    });
}

#[test]
fn a_column_no_longer_translated_loses_its_translations_alone() {
    run(async {
        let file = altered("unmarked", |table| {
            table.change("title").not_translated();
        })
        .await;
        assert_eq!(
            named(&file.database, "_translation_").await,
            [
                "_translation_deleted_projects",
                "_translation_language_deleted_projects",
                "_translation_language_updated_projects",
                "_translation_languages",
                "_translation_languages_code_unique",
                "_translation_texts_projects$about",
                "_translation_updated_projects",
                "_translation_versions_projects",
            ]
        );
        assert_eq!(file.texts("projects$about").await, ABOUTS);
        assert_eq!(
            file.strings("SELECT title FROM projects ORDER BY id").await,
            ["Photo", "Cooking", "Travel"]
        );
    });
}

#[test]
fn a_table_that_translates_nothing_more_keeps_the_languages() {
    run(async {
        for (name, up) in [
            (
                "unmarked-all",
                (|schema| {
                    schema.alter("projects", |table| {
                        table.change("title").not_translated();
                        table.drop("about");
                    });
                }) as fn(&mut Schema),
            ),
            ("dropped-table", |schema| schema.drop("projects")),
        ] {
            let file = reshaped(name, up).await;
            assert_eq!(
                named(&file.database, "_translation_").await,
                [
                    "_translation_languages",
                    "_translation_languages_code_unique"
                ]
            );
            assert_eq!(
                file.strings("SELECT code FROM _translation_languages")
                    .await,
                ["ar", "en", "fr"]
            );
        }
    });
}

#[test]
fn a_column_is_added_as_translated() {
    run(async {
        let file = altered("added", |table| {
            table.text("plan").default("none").translated();
            table.text("mood").nullable().unique().translated();
        })
        .await;
        assert_eq!(file.texts("projects$title").await, TITLES);
        assert_eq!(
            file.strings(
                "SELECT plan || coalesce(mood, '-') FROM _translation_versions_projects \
                 WHERE id = 1"
            )
            .await,
            ["none-", "none-"]
        );
    });
}

#[test]
fn the_translations_of_a_dropped_column_go() {
    run(async {
        let file = altered("dropped-column", |table| {
            table.change("title").not_unique();
            table.drop("title");
        })
        .await;
        assert_eq!(file.texts("projects$about").await, ABOUTS);

        // Its name is free for another column, with translations of its own or none.
        let file = altered("dropped-taken", |table| {
            table.change("title").not_unique();
            table.drop("title");
            table.rename("about", "title");
        })
        .await;
        assert_eq!(file.texts("projects$title").await, ABOUTS);
        let file = altered("dropped-added", |table| {
            table.drop("about");
            table.text("about").default("new").translated();
        })
        .await;
        assert_eq!(file.texts("projects$about").await, [""; 0]);
        assert_eq!(file.texts("projects$title").await, TITLES);
    });
}

#[test]
fn an_index_brings_and_takes_the_shown_text_and_the_rule() {
    run(async {
        for (name, change) in [
            (
                "index",
                (|table| {
                    table.change("title").not_unique();
                    table.index(&["about"]);
                }) as fn(&mut Blueprint),
            ),
            ("unique", |table| {
                table.change("title").not_unique();
                table.unique(&["about"]);
            }),
            ("unique-column", |table| {
                table.change("about").unique();
                table.change("title").not_unique();
            }),
        ] {
            let file = altered(&format!("given-{name}"), change).await;
            assert_eq!(file.texts("projects$title").await, TITLES);
            assert_eq!(file.texts("projects$about").await, ABOUTS);
            let shown =
                "SELECT name FROM pragma_table_info('_translation_shown_projects') ORDER BY cid";
            assert_eq!(file.strings(shown).await, ["id", "$language", "about"]);

            let twice = |column: &str| {
                format!(
                    "INSERT INTO \"_translation_texts_projects${column}\" \
                     VALUES (1, 'de', 'Eins', ''), (2, 'de', 'Eins', '')"
                )
            };
            exec(&file.database, &twice("title")).await.unwrap();
            let is_refused = exec(&file.database, &twice("about")).await.is_err();
            assert_eq!(is_refused, name != "index", "{name}");
        }

        let file = altered("taken", |table| {
            table.unique(&["about"]);
            table.change("title").not_unique();
            table.drop_unique(&["about"]);
        })
        .await;
        assert_eq!(file.texts("projects$title").await, TITLES);
        assert_eq!(
            named(&file.database, "_translation_shown").await,
            [""; 0],
            "no index is left"
        );
    });
}

#[test]
fn a_rule_the_translations_break_leaves_the_file_as_it_was() {
    let directory = TempDirectory::new("translated-broken-rule");
    run(async {
        let projects = || crate::migrations![CreateProjects];
        let (databases, database) = open(&directory, projects()).await;
        exec(&database, ADD_LANGUAGES).await.unwrap();
        exec(&database, FILL).await.unwrap();
        exec(
            &database,
            r#"INSERT INTO "_translation_texts_projects$about" VALUES (1, 'fr', 'Loin', '')"#,
        )
        .await
        .unwrap();
        databases.close(database.id()).await.unwrap();

        let set = then(projects(), "unique_about", |schema| {
            schema.alter("projects", |table| table.unique(&["about"]));
        });
        let refused = session(&directory, set).await.unwrap_err();
        assert!(matches!(refused, Error::Migration { .. }), "{refused}");
        session(&directory, projects()).await.unwrap();
    });
}

#[test]
fn a_translated_column_is_given_an_index_with_others() {
    run(async {
        let file = altered("ruled", |table| {
            table.text("slug").generated("lower(path)");
            table.unique(&["path", "about"]);
            table.index(&["slug", "title"]);
        })
        .await;
        assert_eq!(file.texts("projects$title").await, TITLES);
        exec(&file.database, "UPDATE projects SET path = path || 'x'")
            .await
            .unwrap();
        file.check().await;
        assert_eq!(
            file.strings(
                "SELECT DISTINCT slug FROM _translation_shown_projects WHERE slug NOT LIKE '%x'"
            )
            .await,
            [""; 0]
        );
    });
}

#[test]
fn any_other_alteration_leaves_every_translation() {
    run(async {
        for (name, change) in [
            (
                "in-place",
                (|table| {
                    table.integer("size").nullable();
                    table.rename("path", "place");
                }) as fn(&mut Blueprint),
            ),
            ("dropped", |table| table.drop("path")),
            ("rebuilt", |table| {
                table.change("path").nullable();
                table.change("title").nullable().default("none");
                table.text("loud").generated_stored("upper(title)");
            }),
        ] {
            let file = altered(&format!("other-{name}"), change).await;
            assert_eq!(file.texts("projects$title").await, TITLES, "{name}");
            assert_eq!(file.texts("projects$about").await, ABOUTS, "{name}");
        }
    });
}

#[test]
fn the_steps_of_an_alteration_are_followed_in_any_order() {
    let steps: [fn(&mut Blueprint); 4] = [
        |table| table.rename("id", "code"),
        |table| {
            table.rename("about", "body");
            table.change("body").unique();
        },
        |table| {
            table.change("path").nullable().translated();
        },
        |table| {
            table.text("plan").nullable().translated();
            table.index(&["plan"]);
        },
    ];
    run(async {
        for order in 0..256 {
            let at = [order & 3, order >> 2 & 3, order >> 4 & 3, order >> 6];
            if (0..4).any(|step| !at.contains(&step)) {
                continue;
            }
            let file = altered(&format!("order-{order}"), |table| {
                for step in at {
                    steps[step](table);
                }
            })
            .await;
            assert_eq!(file.texts("projects$title").await, TITLES, "{at:?}");
            assert_eq!(file.texts("projects$body").await, ABOUTS, "{at:?}");
        }
    });
}

#[test]
fn what_a_migration_writes_between_alterations_meets_the_triggers() {
    run(async {
        let file = reshaped("written-between", |schema| {
            schema.alter("projects", |table| table.rename("title", "name"));
            schema.execute("UPDATE projects SET name = 'Photos' WHERE id = 1");
            schema.execute("DELETE FROM projects WHERE id = 2");
            schema.execute("INSERT INTO projects (id, name, about, path) VALUES (4, 'D', '', 'd')");
            schema.rename("projects", "works");
            schema.execute("UPDATE works SET id = 5 WHERE id = 3");
            schema.execute("DELETE FROM _translation_languages WHERE code = 'ar'");
            schema.alter("works", |table| table.drop("path"));
        })
        .await;
        assert_eq!(file.texts("works$name").await, ["1 fr Image<Photo"]);
        assert_eq!(file.texts("works$about").await, ["5 fr Loin<-"]);
        assert_eq!(
            file.strings(
                "SELECT id || name || \"name$status\" FROM _translation_versions_works ORDER BY id"
            )
            .await,
            ["1Imageoutdated", "4Dmissing", "5Travelmissing"]
        );
    });
}
