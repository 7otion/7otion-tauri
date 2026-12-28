use super::*;

/// How a file on which `sql` was run by hand differs from its migrations.
async fn difference(name: &str, sql: &str) -> String {
    difference_from(name, || crate::migrations![CreateProjects], sql).await
}

/// `difference`, of a file `set` made.
async fn difference_from(name: &str, set: fn() -> Migrations, sql: &str) -> String {
    let directory = TempDirectory::new(name);
    let (databases, database) = open(&directory, set()).await;
    exec(&database, sql).await.unwrap();
    databases.close(database.id()).await.unwrap();

    let refused = session(&directory, set()).await;
    match refused.unwrap_err() {
        Error::SchemaDrift { difference, .. } => difference,
        other => panic!("{other}"),
    }
}

#[test]
fn a_hidden_trigger_removed_or_changed_by_hand_is_refused() {
    run(async {
        let removed = "DROP TRIGGER _translation_deleted_projects";
        assert_eq!(
            difference("trigger-removed", removed).await,
            "trigger _translation_deleted_projects, one of the crate's own, was changed by hand"
        );
        let changed = format!(
            "{removed}; CREATE TRIGGER _translation_deleted_projects AFTER DELETE ON projects \
             BEGIN SELECT 1; END"
        );
        assert_eq!(
            difference("trigger-changed", &changed).await,
            "trigger _translation_deleted_projects, one of the crate's own, was changed by hand"
        );
    });
}

#[test]
fn a_hidden_table_removed_or_changed_by_hand_is_refused() {
    run(async {
        assert_eq!(
            difference(
                "table-removed",
                "DROP TABLE \"_translation_texts_projects$about\""
            )
            .await,
            "table _translation_texts_projects$about is missing from the file"
        );
        assert!(
            difference(
                "table-changed",
                "ALTER TABLE _translation_languages ADD COLUMN name TEXT"
            )
            .await
            .contains("table _translation_languages, column 4")
        );
        assert!(
            difference(
                "index-removed",
                "DROP INDEX \"_translation_shown_projects_$language_title_index\""
            )
            .await
            .contains("table _translation_shown_projects: the file has indexes []")
        );
        let with_rowid = "DROP TABLE \"_translation_texts_projects$about\"; \
             CREATE TABLE \"_translation_texts_projects$about\" (id INTEGER NOT NULL, \
             \"$language\" TEXT NOT NULL, \"$text\" TEXT NOT NULL, \"$from\" TEXT, \
             PRIMARY KEY (id, \"$language\")) STRICT";
        assert_eq!(
            difference("table-rowid", with_rowid).await,
            "table _translation_texts_projects$about was made again with WITHOUT ROWID added or left out"
        );
    });
}

#[test]
fn the_view_removed_or_changed_by_hand_is_refused() {
    run(async {
        let removed = "DROP VIEW _translation_versions_projects";
        assert_eq!(
            difference("versions-removed", removed).await,
            "the file has views [], the migrations [_translation_versions_projects]"
        );
        let changed =
            format!("{removed}; CREATE VIEW _translation_versions_projects AS SELECT 1 AS id");
        assert_eq!(
            difference("versions-changed", &changed).await,
            "view _translation_versions_projects was changed by hand"
        );
    });
}

#[test]
fn what_an_alteration_made_is_refused_once_changed_by_hand() {
    let works = || {
        then(
            crate::migrations![CreateProjects],
            "create_works",
            |schema| {
                schema.alter("projects", |table| table.rename("title", "name"));
                schema.rename("projects", "works");
            },
        )
    };
    run(async {
        assert_eq!(
            difference_from(
                "altered-trigger",
                works,
                "DROP TRIGGER _translation_deleted_works"
            )
            .await,
            "trigger _translation_deleted_works, one of the crate's own, was changed by hand"
        );
        assert_eq!(
            difference_from(
                "altered-table",
                works,
                "DROP TABLE \"_translation_texts_works$name\""
            )
            .await,
            "table _translation_texts_works$name is missing from the file"
        );
        assert_eq!(
            difference_from(
                "altered-view",
                works,
                "DROP VIEW _translation_versions_works"
            )
            .await,
            "the file has views [], the migrations [_translation_versions_works]"
        );
    });
}
