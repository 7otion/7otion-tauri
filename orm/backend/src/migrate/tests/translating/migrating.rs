use super::*;

/// The tables whose rows the file records.
const RECORDED: [&str; 3] = [
    "_history_created__translation_languages",
    "_history_created__translation_texts_lines$text",
    "_history_created_lines",
];

#[test]
fn the_languages_are_recorded_once_a_recorded_table_is_translated() {
    let directory = TempDirectory::new("translated-later");
    run(async {
        let (databases, database) = open(&directory, crate::migrations![CreateProjects]).await;
        exec(&database, ADD_LANGUAGES).await.unwrap();
        exec(
            &database,
            r#"INSERT INTO projects (title, about, path) VALUES ('Photo', '', 'a');
               INSERT INTO "_translation_texts_projects$title" VALUES (1, 'fr', 'Image', 'Photo')"#,
        )
        .await
        .unwrap();
        databases.close(database.id()).await.unwrap();

        let both = || crate::migrations![CreateProjects, CreateLines];
        session(&directory, both()).await.unwrap();
        let (_databases, database) = open(&directory, both()).await;
        assert_eq!(named(&database, "_history_created_").await, RECORDED);
        assert_eq!(
            strings(
                &database,
                "SELECT code FROM _translation_languages ORDER BY code"
            )
            .await,
            ["ar", "en", "fr"]
        );

        exec(
            &database,
            r#"INSERT INTO lines (text) VALUES ('Hello');
               INSERT INTO "_translation_texts_lines$text" VALUES (1, 'fr', 'Bonjour', 'Hello');
               UPDATE "_translation_texts_projects$title" SET "$text" = 'Cliché'"#,
        )
        .await
        .unwrap();
        exec(
            &database,
            "DELETE FROM _translation_languages WHERE code = 'fr'",
        )
        .await
        .unwrap();
        assert_eq!(
            recorded(&database).await,
            [
                "_translation_languages",
                "_translation_texts_lines$text",
                "lines"
            ]
        );
    });
}

#[test]
fn a_table_translated_after_a_recorded_one_is_recorded_only_if_it_says_so() {
    let directory = TempDirectory::new("translated-mixed");
    run(async {
        let set = crate::migrations![CreateLines, CreateProjects];
        assert_eq!(
            set.sql()
                .matches("CREATE TABLE \"_translation_languages\"")
                .count(),
            1
        );
        let (_databases, database) = open(&directory, set).await;
        assert_eq!(named(&database, "_history_created_").await, RECORDED);
    });
}

/// Makes a row again under the key it had.
struct ReplacePhoto;

impl Migration for ReplacePhoto {
    const NAME: &'static str = "replace_photo";

    fn up(schema: &mut Schema) {
        schema.execute(
            "INSERT OR REPLACE INTO projects (id, title, about, path) VALUES (1, 'Food', '', 'b')",
        );
    }
}

#[test]
fn a_row_a_migration_replaces_goes_with_its_texts() {
    let directory = TempDirectory::new("translated-replace");
    run(async {
        let (databases, database) = open(&directory, crate::migrations![CreateProjects]).await;
        exec(&database, ADD_LANGUAGES).await.unwrap();
        exec(
            &database,
            r#"INSERT INTO projects (title, about, path) VALUES ('Photo', 'Of a photo', 'a');
               INSERT INTO "_translation_texts_projects$about" VALUES (1, 'fr', 'Image', 'Of a photo')"#,
        )
        .await
        .unwrap();
        databases.close(database.id()).await.unwrap();

        let (_databases, database) =
            open(&directory, crate::migrations![CreateProjects, ReplacePhoto]).await;
        assert_eq!(
            strings(
                &database,
                "SELECT title || '/' || about FROM _translation_versions_projects"
            )
            .await,
            ["Food/", "Food/"]
        );
    });
}

/// Every way an alteration takes, of tables a translated one lives beside or points at.
struct ReshapeOthers;

impl Migration for ReshapeOthers {
    const NAME: &'static str = "reshape_others";

    fn up(schema: &mut Schema) {
        schema.create("chapters", |table| {
            table.id();
            table.integer("author_id").references("users");
            table.text("title").unique().translated();
        });
        schema.view(
            "french_chapters",
            "SELECT id, title FROM _translation_versions_chapters WHERE \"$language\" = 'fr'",
        );
        schema.alter("users", |table| {
            table.rename("email", "address");
            table.drop("active");
            table.change("name").nullable();
        });
        schema.rename("users", "authors");
    }
}

#[test]
fn a_translated_table_stays_as_it_is_while_the_one_it_points_at_is_reshaped() {
    let directory = TempDirectory::new("translated-beside");
    run(async {
        let set = || crate::migrations![CreateUsers, ReshapeOthers];
        session(&directory, set()).await.unwrap();
        let (_databases, database) = open(&directory, set()).await;
        exec(&database, ADD_LANGUAGES).await.unwrap();
        exec(
            &database,
            r#"INSERT INTO authors (name) VALUES ('Ann');
               INSERT INTO chapters (author_id, title) VALUES (1, 'Dawn');
               INSERT INTO "_translation_texts_chapters$title" VALUES (1, 'fr', 'Aube', 'Dawn')"#,
        )
        .await
        .unwrap();
        assert_eq!(
            strings(&database, "SELECT title FROM french_chapters").await,
            ["Aube"]
        );
    });
}
