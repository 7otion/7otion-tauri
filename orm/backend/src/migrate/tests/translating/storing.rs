use super::*;

struct CreateSigns;

impl Migration for CreateSigns {
    const NAME: &'static str = "create_signs";

    fn up(schema: &mut Schema) {
        schema.create("signs", |table| {
            table.text("place").nocase();
            table.integer("number");
            table.text("words").translated();
            table.text("hint").nullable().translated();
            table.integer("size").generated("length(words)");
            table.index(&["words"]);
            table.primary(&["place", "number"]);
        });
    }
}

#[test]
fn a_table_whose_key_is_two_columns_is_translated_by_both() {
    let directory = TempDirectory::new("translated-composite");
    run(async {
        let (_databases, database) = open(&directory, crate::migrations![CreateSigns]).await;
        exec(&database, ADD_LANGUAGES).await.unwrap();
        exec(
            &database,
            r#"INSERT INTO signs (place, number, words) VALUES ('Gate', 1, 'In'), ('Gate', 2, 'Out');
               INSERT INTO "_translation_texts_signs$words" VALUES
                   ('gate', 1, 'fr', 'Entrée', 'In'), ('gate', 2, 'fr', 'Sortie', 'Out');
               INSERT INTO "_translation_texts_signs$hint" VALUES ('Gate', 2, 'fr', 'Par là', NULL)"#,
        )
        .await
        .unwrap();
        let french = "SELECT place || number || ' ' || words || ' ' || size || ' ' || \"words$status\" \
                      FROM _translation_versions_signs WHERE \"$language\" = 'fr' ORDER BY number";
        assert_eq!(
            strings(&database, french).await,
            ["Gate1 Entrée 2 current", "Gate2 Sortie 3 current"]
        );

        exec(
            &database,
            "UPDATE signs SET number = 3, words = 'Exit' WHERE number = 2",
        )
        .await
        .unwrap();
        exec(
            &database,
            "UPDATE signs SET place = 'GATE' WHERE number = 1",
        )
        .await
        .unwrap();
        assert_eq!(
            strings(&database, french).await,
            ["GATE1 Entrée 2 current", "Gate3 Sortie 4 outdated"]
        );
        let keys = "SELECT place || number || \"$language\" || words \
                    FROM _translation_shown_signs ORDER BY number, \"$language\"";
        assert_eq!(
            strings(&database, keys).await,
            ["GATE1arIn", "GATE1frEntrée", "Gate3arExit", "Gate3frSortie"]
        );

        exec(&database, "DELETE FROM signs WHERE number = 3")
            .await
            .unwrap();
        assert_eq!(
            strings(&database, keys).await,
            ["GATE1arIn", "GATE1frEntrée"]
        );
        let texts = r#"SELECT place || number FROM "_translation_texts_signs$words"
                       UNION ALL SELECT place || number FROM "_translation_texts_signs$hint""#;
        assert_eq!(strings(&database, texts).await, ["GATE1"]);
    });
}

#[test]
fn a_language_without_a_code_or_neither_main_nor_not_is_refused() {
    let directory = TempDirectory::new("translated-languages");
    run(async {
        let (_databases, database) = open(&directory, crate::migrations![CreateProjects]).await;
        for wrong in ["('', 0)", "('fr', 2)"] {
            let insert =
                format!("INSERT INTO _translation_languages (code, is_main) VALUES {wrong}");
            assert!(exec(&database, &insert).await.is_err(), "{wrong}");
        }
    });
}

struct CreatePages;

impl Migration for CreatePages {
    const NAME: &'static str = "create_pages";

    fn up(schema: &mut Schema) {
        schema.create("pages", |table| {
            table.uuid_id();
            table.text("title").nullable().unique().translated();
            table.text("body").nullable().translated();
        });
    }
}

const FIRST: &str = "01890a5d-ac96-774b-bcce-b302099a8057";

#[test]
fn a_nullable_text_of_a_row_with_a_uuid_is_translated_or_needs_none() {
    let directory = TempDirectory::new("translated-nullable");
    run(async {
        let (_databases, database) = open(&directory, crate::migrations![CreatePages]).await;
        exec(&database, ADD_LANGUAGES).await.unwrap();
        exec(
            &database,
            &format!("INSERT INTO pages (id) VALUES ('{FIRST}')"),
        )
        .await
        .unwrap();
        let french = r#"SELECT coalesce(title, '-') || ' ' || "title$status" || ' '
                               || coalesce(body, '-') || ' ' || "body$status"
                        FROM _translation_versions_pages WHERE "$language" = 'fr'"#;
        assert_eq!(strings(&database, french).await, ["- current - current"]);

        for (change, version) in [
            (
                "UPDATE pages SET title = 'Hello', body = 'World'",
                "Hello missing World missing",
            ),
            (
                r#"INSERT INTO "_translation_texts_pages$title"
                   SELECT id, 'fr', 'Bonjour', title FROM pages"#,
                "Bonjour current World missing",
            ),
            (
                r#"INSERT INTO "_translation_texts_pages$body"
                   SELECT id, 'fr', 'Monde', body FROM pages"#,
                "Bonjour current Monde current",
            ),
            (
                "UPDATE pages SET title = NULL, body = NULL",
                "Bonjour outdated Monde outdated",
            ),
            (
                r#"DELETE FROM "_translation_texts_pages$title""#,
                "- current Monde outdated",
            ),
            // A text for which the page itself says nothing.
            (
                r#"UPDATE "_translation_texts_pages$body" SET "$from" = NULL"#,
                "- current Monde current",
            ),
        ] {
            exec(&database, change).await.unwrap();
            assert_eq!(strings(&database, french).await, [version], "{change}");
        }

        let nowhere =
            r#"INSERT INTO "_translation_texts_pages$body" VALUES ('one', 'fr', 'Un', 'One')"#;
        assert!(exec(&database, nowhere).await.is_err());
    });
}

#[test]
fn an_empty_translation_and_one_another_row_has_in_the_language_are_refused() {
    let directory = TempDirectory::new("translated-rules");
    run(async {
        let (_databases, database) = open(&directory, crate::migrations![CreateProjects]).await;
        exec(&database, ADD_LANGUAGES).await.unwrap();
        exec(
            &database,
            r#"INSERT INTO projects (title, about, path) VALUES ('Photo', '', 'a'), ('Image', '', 'b');
               INSERT INTO "_translation_texts_projects$title" VALUES (1, 'fr', 'Image', 'Photo')"#,
        )
        .await
        .unwrap();
        let translate = |language: &str, text: &str| {
            format!(
                r#"INSERT INTO "_translation_texts_projects$title" VALUES (2, '{language}', '{text}', 'Image')"#
            )
        };

        for (language, text) in [("ar", ""), ("fr", "IMAGE")] {
            let refused = exec(&database, &translate(language, text)).await;
            assert!(refused.is_err(), "{text:?} in {language}");
        }
        exec(&database, &translate("ar", "Image")).await.unwrap();
    });
}

#[test]
fn the_texts_of_an_unrecorded_table_go_with_its_rows_and_no_step_is_made() {
    let directory = TempDirectory::new("translated-unrecorded");
    run(async {
        let (_databases, database) = open(&directory, crate::migrations![CreateProjects]).await;
        exec(&database, ADD_LANGUAGES).await.unwrap();
        exec(
            &database,
            r#"INSERT INTO projects (title, about, path) VALUES
                   ('Photo', 'Of a photo', 'a'), ('Cooking', 'Of food', 'b'), ('Travel', '', 'c');
               INSERT INTO "_translation_texts_projects$title"
                   SELECT id, 'fr', title || ' (fr)', title FROM projects;
               INSERT INTO "_translation_texts_projects$about"
                   SELECT id, 'fr', 'Du texte', about FROM projects"#,
        )
        .await
        .unwrap();

        exec(&database, "DELETE FROM projects WHERE id = 1")
            .await
            .unwrap();
        exec(
            &database,
            "INSERT OR REPLACE INTO projects (id, title, about, path) VALUES (2, 'Baking', '', 'd')",
        )
        .await
        .unwrap();
        for texts in ["title", "about"] {
            let left =
                format!("SELECT CAST(id AS TEXT) FROM \"_translation_texts_projects${texts}\"");
            assert_eq!(strings(&database, &left).await, ["3"], "{texts}");
        }
        let shown = "SELECT id || \"$language\" || title FROM _translation_shown_projects \
                     ORDER BY id, \"$language\"";
        assert_eq!(
            strings(&database, shown).await,
            ["2arBaking", "2frBaking", "3arTravel", "3frTravel (fr)"]
        );

        exec(
            &database,
            "DELETE FROM _translation_languages WHERE code = 'fr'",
        )
        .await
        .unwrap();
        assert_eq!(strings(&database, shown).await, ["2arBaking", "3arTravel"]);
        assert_eq!(recorded(&database).await, Vec::<String>::new());
        assert_eq!(
            strings(&database, "SELECT CAST(id AS TEXT) FROM _history_steps").await,
            ["0"]
        );
        assert_eq!(
            named(&database, "_history_created_").await,
            Vec::<String>::new()
        );
    });
}
