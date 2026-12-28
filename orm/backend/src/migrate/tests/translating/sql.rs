use super::*;
use crate::history::TABLES;
use crate::migrate::Blueprint;

const PROJECTS: &str = r#"CREATE TABLE "projects" (
    "id" INTEGER NOT NULL,
    "title" TEXT COLLATE NOCASE NOT NULL,
    "about" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    PRIMARY KEY ("id")
) STRICT;
CREATE UNIQUE INDEX "projects_title_unique" ON "projects" ("title")"#;

const HIDDEN: &str = r#"CREATE TABLE "_translation_languages" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "code" TEXT NOT NULL CHECK ("code" <> ''),
    "is_main" INTEGER NOT NULL DEFAULT 0 CHECK ("is_main" IN (0, 1))
) STRICT;
CREATE UNIQUE INDEX "_translation_languages_code_unique" ON "_translation_languages" ("code");
CREATE TABLE "_translation_texts_projects$title" (
    "id" INTEGER NOT NULL,
    "$language" TEXT NOT NULL,
    "$text" TEXT COLLATE NOCASE NOT NULL CHECK ("$text" <> ''),
    "$from" TEXT,
    PRIMARY KEY ("id", "$language")
) STRICT, WITHOUT ROWID;
CREATE UNIQUE INDEX "_translation_texts_projects$title_$language_$text_unique" ON "_translation_texts_projects$title" ("$language", "$text");
CREATE TABLE "_translation_texts_projects$about" (
    "id" INTEGER NOT NULL,
    "$language" TEXT NOT NULL,
    "$text" TEXT NOT NULL CHECK ("$text" <> ''),
    "$from" TEXT,
    PRIMARY KEY ("id", "$language")
) STRICT, WITHOUT ROWID;
CREATE TABLE "_translation_shown_projects" (
    "id" INTEGER NOT NULL,
    "$language" TEXT NOT NULL,
    "title" TEXT COLLATE NOCASE NOT NULL,
    PRIMARY KEY ("id", "$language")
) STRICT, WITHOUT ROWID;
CREATE INDEX "_translation_shown_projects_$language_title_index" ON "_translation_shown_projects" ("$language", "title");
CREATE TRIGGER "_translation_created_projects" AFTER INSERT ON "projects" BEGIN
    INSERT INTO "_translation_shown_projects" ("id", "$language", "title") SELECT NEW."id", l."code", coalesce(t1."$text", NEW."title") FROM "_translation_languages" AS l LEFT JOIN "_translation_texts_projects$title" AS t1 ON t1."id" = NEW."id" AND t1."$language" = l."code" WHERE l."is_main" = 0;
END;
CREATE TRIGGER "_translation_updated_projects" AFTER UPDATE OF "id", "title" ON "projects" WHEN OLD."id" IS NOT NEW."id" COLLATE BINARY OR OLD."title" IS NOT NEW."title" COLLATE BINARY BEGIN
    UPDATE "_translation_shown_projects" SET "id" = NEW."id" WHERE "id" = OLD."id" AND (OLD."id" IS NOT NEW."id" COLLATE BINARY);
    UPDATE "_translation_texts_projects$title" SET "id" = NEW."id" WHERE "id" = OLD."id" AND (OLD."id" IS NOT NEW."id" COLLATE BINARY);
    UPDATE "_translation_texts_projects$about" SET "id" = NEW."id" WHERE "id" = OLD."id" AND (OLD."id" IS NOT NEW."id" COLLATE BINARY);
    UPDATE "_translation_shown_projects" SET "title" = coalesce((SELECT t1."$text" FROM "_translation_texts_projects$title" AS t1 WHERE t1."id" = NEW."id" AND t1."$language" = "_translation_shown_projects"."$language"), NEW."title") WHERE "id" = NEW."id";
END;
CREATE TRIGGER "_translation_deleted_projects" AFTER DELETE ON "projects" BEGIN
    DELETE FROM "_translation_shown_projects" WHERE "id" = OLD."id";
    DELETE FROM "_translation_texts_projects$title" WHERE "id" = OLD."id" AND (SELECT "is_moving" FROM "_history_state") = 0;
    DELETE FROM "_translation_texts_projects$about" WHERE "id" = OLD."id" AND (SELECT "is_moving" FROM "_history_state") = 0;
END;
CREATE TRIGGER "_translation_text_created_projects$title" AFTER INSERT ON "_translation_texts_projects$title" BEGIN
    UPDATE "_translation_shown_projects" SET "title" = NEW."$text" WHERE "id" = NEW."id" AND "$language" = NEW."$language";
END;
CREATE TRIGGER "_translation_text_updated_projects$title" AFTER UPDATE OF "id", "$language", "$text" ON "_translation_texts_projects$title" BEGIN
    UPDATE "_translation_shown_projects" SET "title" = (SELECT b."title" FROM "projects" AS b WHERE b."id" = OLD."id") WHERE "id" = OLD."id" AND "$language" = OLD."$language" AND (OLD."id" IS NOT NEW."id" COLLATE BINARY OR OLD."$language" IS NOT NEW."$language" COLLATE BINARY);
    UPDATE "_translation_shown_projects" SET "title" = NEW."$text" WHERE "id" = NEW."id" AND "$language" = NEW."$language";
END;
CREATE TRIGGER "_translation_text_deleted_projects$title" AFTER DELETE ON "_translation_texts_projects$title" BEGIN
    UPDATE "_translation_shown_projects" SET "title" = (SELECT b."title" FROM "projects" AS b WHERE b."id" = OLD."id") WHERE "id" = OLD."id" AND "$language" = OLD."$language";
END;
CREATE TRIGGER "_translation_language_created_projects" AFTER INSERT ON "_translation_languages" WHEN NEW."is_main" = 0 BEGIN
    INSERT INTO "_translation_shown_projects" ("id", "$language", "title") SELECT b."id", NEW."code", coalesce(t1."$text", b."title") FROM "projects" AS b LEFT JOIN "_translation_texts_projects$title" AS t1 ON t1."id" = b."id" AND t1."$language" = NEW."code";
END;
CREATE TRIGGER "_translation_language_updated_projects" AFTER UPDATE OF "code", "is_main" ON "_translation_languages" WHEN OLD."code" IS NOT NEW."code" COLLATE BINARY OR OLD."is_main" IS NOT NEW."is_main" COLLATE BINARY BEGIN
    DELETE FROM "_translation_shown_projects" WHERE "$language" = OLD."code";
    UPDATE "_translation_texts_projects$title" SET "$language" = NEW."code" WHERE "$language" = OLD."code" AND OLD."code" IS NOT NEW."code" COLLATE BINARY;
    UPDATE "_translation_texts_projects$about" SET "$language" = NEW."code" WHERE "$language" = OLD."code" AND OLD."code" IS NOT NEW."code" COLLATE BINARY;
    INSERT INTO "_translation_shown_projects" ("id", "$language", "title") SELECT b."id", NEW."code", coalesce(t1."$text", b."title") FROM "projects" AS b LEFT JOIN "_translation_texts_projects$title" AS t1 ON t1."id" = b."id" AND t1."$language" = NEW."code" WHERE NEW."is_main" = 0;
END;
CREATE TRIGGER "_translation_language_deleted_projects" AFTER DELETE ON "_translation_languages" BEGIN
    DELETE FROM "_translation_shown_projects" WHERE "$language" = OLD."code";
    DELETE FROM "_translation_texts_projects$title" WHERE "$language" = OLD."code" AND (SELECT "is_moving" FROM "_history_state") = 0;
    DELETE FROM "_translation_texts_projects$about" WHERE "$language" = OLD."code" AND (SELECT "is_moving" FROM "_history_state") = 0;
END;
CREATE VIEW "_translation_versions_projects" AS SELECT
    l."code" AS "$language",
    b."id" AS "id",
    s."title" AS "title",
    coalesce(t2."$text", b."about") AS "about",
    b."path" AS "path",
    t1."$text" AS "title$text",
    t1."$from" AS "title$from",
    CASE
        WHEN t1."$text" IS NOT NULL AND t1."$from" IS b."title" COLLATE BINARY THEN 'current'
        WHEN t1."$text" IS NOT NULL THEN 'outdated'
        WHEN b."title" IS NULL OR b."title" = '' THEN 'current'
        ELSE 'missing'
    END AS "title$status",
    t2."$text" AS "about$text",
    t2."$from" AS "about$from",
    CASE
        WHEN t2."$text" IS NOT NULL AND t2."$from" IS b."about" COLLATE BINARY THEN 'current'
        WHEN t2."$text" IS NOT NULL THEN 'outdated'
        WHEN b."about" IS NULL OR b."about" = '' THEN 'current'
        ELSE 'missing'
    END AS "about$status"
FROM "projects" AS b
JOIN "_translation_languages" AS l ON l."is_main" = 0
JOIN "_translation_shown_projects" AS s ON s."id" = b."id" AND s."$language" = l."code"
LEFT JOIN "_translation_texts_projects$title" AS t1 ON t1."id" = b."id" AND t1."$language" = l."code"
LEFT JOIN "_translation_texts_projects$about" AS t2 ON t2."id" = b."id" AND t2."$language" = l."code""#;

#[test]
fn a_translated_table_makes_its_hidden_tables_triggers_and_view() {
    let history = TABLES.join(";\n");
    assert_eq!(
        crate::migrations![CreateProjects].sql(),
        format!("-- create_projects\n{PROJECTS};\n{history};\n{HIDDEN};")
    );
}

#[test]
fn without_an_indexed_column_no_shown_texts_are_kept() {
    let sql = crate::migrations![CreateLines].sql();
    let (_, triggers) = sql
        .split_once("CREATE TRIGGER \"_translation_")
        .expect("the lines are translated");
    assert_eq!(
        triggers,
        r#"updated_lines" AFTER UPDATE OF "id" ON "lines" WHEN OLD."id" IS NOT NEW."id" COLLATE BINARY BEGIN
    UPDATE "_translation_texts_lines$text" SET "id" = NEW."id" WHERE "id" = OLD."id";
END;
CREATE TRIGGER "_translation_deleted_lines" AFTER DELETE ON "lines" BEGIN
    DELETE FROM "_translation_texts_lines$text" WHERE "id" = OLD."id" AND (SELECT "is_moving" FROM "_history_state") = 0;
END;
CREATE TRIGGER "_translation_language_updated_lines" AFTER UPDATE OF "code" ON "_translation_languages" WHEN OLD."code" IS NOT NEW."code" COLLATE BINARY BEGIN
    UPDATE "_translation_texts_lines$text" SET "$language" = NEW."code" WHERE "$language" = OLD."code";
END;
CREATE TRIGGER "_translation_language_deleted_lines" AFTER DELETE ON "_translation_languages" BEGIN
    DELETE FROM "_translation_texts_lines$text" WHERE "$language" = OLD."code" AND (SELECT "is_moving" FROM "_history_state") = 0;
END;
CREATE VIEW "_translation_versions_lines" AS SELECT
    l."code" AS "$language",
    b."id" AS "id",
    coalesce(t1."$text", b."text") AS "text",
    t1."$text" AS "text$text",
    t1."$from" AS "text$from",
    CASE
        WHEN t1."$text" IS NOT NULL AND t1."$from" IS b."text" COLLATE BINARY THEN 'current'
        WHEN t1."$text" IS NOT NULL THEN 'outdated'
        WHEN b."text" IS NULL OR b."text" = '' THEN 'current'
        ELSE 'missing'
    END AS "text$status"
FROM "lines" AS b
JOIN "_translation_languages" AS l ON l."is_main" = 0
LEFT JOIN "_translation_texts_lines$text" AS t1 ON t1."id" = b."id" AND t1."$language" = l."code";"#
    );
    assert!(!sql.contains("_translation_shown_"));
}

const RULE: &str = r#"CREATE UNIQUE INDEX "_translation_shown_scenes_$language_chapter_id_title$text_unique" ON "_translation_shown_scenes" ("$language", "chapter_id", "title$text");
"#;

/// The scenes' shown table from its columns on, and all that keeps it, where a rule holds a title
/// with its chapter.
const RULED: &str = r#" (
    "id" INTEGER NOT NULL,
    "$language" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "title$text" TEXT,
    "chapter_id" INTEGER NOT NULL,
    PRIMARY KEY ("id", "$language")
) STRICT, WITHOUT ROWID;
CREATE INDEX "_translation_shown_scenes_$language_chapter_id_title_index" ON "_translation_shown_scenes" ("$language", "chapter_id", "title");
CREATE UNIQUE INDEX "_translation_shown_scenes_$language_chapter_id_title$text_unique" ON "_translation_shown_scenes" ("$language", "chapter_id", "title$text");
CREATE TRIGGER "_translation_created_scenes" AFTER INSERT ON "scenes" BEGIN
    INSERT INTO "_translation_shown_scenes" ("id", "$language", "title", "title$text", "chapter_id") SELECT NEW."id", l."code", coalesce(t1."$text", NEW."title"), t1."$text", NEW."chapter_id" FROM "_translation_languages" AS l LEFT JOIN "_translation_texts_scenes$title" AS t1 ON t1."id" = NEW."id" AND t1."$language" = l."code" WHERE l."is_main" = 0;
END;
CREATE TRIGGER "_translation_updated_scenes" AFTER UPDATE OF "id", "title", "chapter_id" ON "scenes" WHEN OLD."id" IS NOT NEW."id" COLLATE BINARY OR OLD."title" IS NOT NEW."title" COLLATE BINARY OR OLD."chapter_id" IS NOT NEW."chapter_id" COLLATE BINARY BEGIN
    UPDATE "_translation_shown_scenes" SET "id" = NEW."id" WHERE "id" = OLD."id" AND (OLD."id" IS NOT NEW."id" COLLATE BINARY);
    UPDATE "_translation_texts_scenes$title" SET "id" = NEW."id" WHERE "id" = OLD."id" AND (OLD."id" IS NOT NEW."id" COLLATE BINARY);
    UPDATE "_translation_shown_scenes" SET "title" = coalesce((SELECT t1."$text" FROM "_translation_texts_scenes$title" AS t1 WHERE t1."id" = NEW."id" AND t1."$language" = "_translation_shown_scenes"."$language"), NEW."title"), "chapter_id" = NEW."chapter_id" WHERE "id" = NEW."id";
END;
CREATE TRIGGER "_translation_deleted_scenes" AFTER DELETE ON "scenes" BEGIN
    DELETE FROM "_translation_shown_scenes" WHERE "id" = OLD."id";
    DELETE FROM "_translation_texts_scenes$title" WHERE "id" = OLD."id" AND (SELECT "is_moving" FROM "_history_state") = 0;
END;
CREATE TRIGGER "_translation_text_created_scenes$title" AFTER INSERT ON "_translation_texts_scenes$title" BEGIN
    UPDATE "_translation_shown_scenes" SET "title" = NEW."$text", "title$text" = NEW."$text" WHERE "id" = NEW."id" AND "$language" = NEW."$language";
END;
CREATE TRIGGER "_translation_text_updated_scenes$title" AFTER UPDATE OF "id", "$language", "$text" ON "_translation_texts_scenes$title" BEGIN
    UPDATE "_translation_shown_scenes" SET "title" = (SELECT b."title" FROM "scenes" AS b WHERE b."id" = OLD."id"), "title$text" = NULL WHERE "id" = OLD."id" AND "$language" = OLD."$language" AND (OLD."id" IS NOT NEW."id" COLLATE BINARY OR OLD."$language" IS NOT NEW."$language" COLLATE BINARY);
    UPDATE "_translation_shown_scenes" SET "title" = NEW."$text", "title$text" = NEW."$text" WHERE "id" = NEW."id" AND "$language" = NEW."$language";
END;
CREATE TRIGGER "_translation_text_deleted_scenes$title" AFTER DELETE ON "_translation_texts_scenes$title" BEGIN
    UPDATE "_translation_shown_scenes" SET "title" = (SELECT b."title" FROM "scenes" AS b WHERE b."id" = OLD."id"), "title$text" = NULL WHERE "id" = OLD."id" AND "$language" = OLD."$language";
END;
CREATE TRIGGER "_translation_language_created_scenes" AFTER INSERT ON "_translation_languages" WHEN NEW."is_main" = 0 BEGIN
    INSERT INTO "_translation_shown_scenes" ("id", "$language", "title", "title$text", "chapter_id") SELECT b."id", NEW."code", coalesce(t1."$text", b."title"), t1."$text", b."chapter_id" FROM "scenes" AS b LEFT JOIN "_translation_texts_scenes$title" AS t1 ON t1."id" = b."id" AND t1."$language" = NEW."code";
END;
CREATE TRIGGER "_translation_language_updated_scenes" AFTER UPDATE OF "code", "is_main" ON "_translation_languages" WHEN OLD."code" IS NOT NEW."code" COLLATE BINARY OR OLD."is_main" IS NOT NEW."is_main" COLLATE BINARY BEGIN
    DELETE FROM "_translation_shown_scenes" WHERE "$language" = OLD."code";
    UPDATE "_translation_texts_scenes$title" SET "$language" = NEW."code" WHERE "$language" = OLD."code" AND OLD."code" IS NOT NEW."code" COLLATE BINARY;
    INSERT INTO "_translation_shown_scenes" ("id", "$language", "title", "title$text", "chapter_id") SELECT b."id", NEW."code", coalesce(t1."$text", b."title"), t1."$text", b."chapter_id" FROM "scenes" AS b LEFT JOIN "_translation_texts_scenes$title" AS t1 ON t1."id" = b."id" AND t1."$language" = NEW."code" WHERE NEW."is_main" = 0;
END;
CREATE TRIGGER "_translation_language_deleted_scenes" AFTER DELETE ON "_translation_languages" BEGIN
    DELETE FROM "_translation_shown_scenes" WHERE "$language" = OLD."code";
    DELETE FROM "_translation_texts_scenes$title" WHERE "$language" = OLD."code" AND (SELECT "is_moving" FROM "_history_state") = 0;
END;
CREATE VIEW "_translation_versions_scenes" AS SELECT
    l."code" AS "$language",
    b."id" AS "id",
    s."chapter_id" AS "chapter_id",
    s."title" AS "title",
    t1."$text" AS "title$text",
    t1."$from" AS "title$from",
    CASE
        WHEN t1."$text" IS NOT NULL AND t1."$from" IS b."title" COLLATE BINARY THEN 'current'
        WHEN t1."$text" IS NOT NULL THEN 'outdated'
        WHEN b."title" IS NULL OR b."title" = '' THEN 'current'
        ELSE 'missing'
    END AS "title$status"
FROM "scenes" AS b
JOIN "_translation_languages" AS l ON l."is_main" = 0
JOIN "_translation_shown_scenes" AS s ON s."id" = b."id" AND s."$language" = l."code"
LEFT JOIN "_translation_texts_scenes$title" AS t1 ON t1."id" = b."id" AND t1."$language" = l."code";"#;

#[test]
fn an_index_with_others_keeps_them_beside_the_text() {
    let scenes = |unique: bool| {
        create_sql("scenes", |table| {
            table.id();
            table.integer("chapter_id");
            table.text("title").translated();
            if unique {
                table.unique(&["chapter_id", "title"]);
            } else {
                table.index(&["chapter_id", "title"]);
            }
        })
    };
    let (_, ruled) = scenes(true)
        .split_once("CREATE TABLE \"_translation_shown_scenes\"")
        .map(|(before, shown)| (before.to_owned(), shown.to_owned()))
        .expect("the title is in an index");
    assert_eq!(ruled.trim_end(), RULED);

    // Without the rule, the translation itself is not kept.
    let unruled = [
        ("    \"title$text\" TEXT,\n", ""),
        (RULE, ""),
        (", \"title$text\", ", ", "),
        (", t1.\"$text\", ", ", "),
        (", \"title$text\" = NEW.\"$text\"", ""),
        (", \"title$text\" = NULL", ""),
    ];
    let unruled = unruled
        .iter()
        .fold(RULED.to_owned(), |sql, (part, without)| {
            sql.replace(part, without)
        });
    let indexed = scenes(false);
    assert!(indexed.trim_end().ends_with(&unruled), "{indexed}");
}

#[test]
fn a_table_that_translates_nothing_is_made_as_ever() {
    assert_eq!(
        users_and_posts().sql(),
        r#"-- create_users
CREATE TABLE "users" (
    "id" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "active" INTEGER NOT NULL DEFAULT 1 CHECK ("active" IN (0, 1)),
    PRIMARY KEY ("id")
) STRICT;
CREATE UNIQUE INDEX "users_email_unique" ON "users" ("email");

-- create_posts
CREATE TABLE "posts" (
    "id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL REFERENCES "users" ("id"),
    "title" TEXT NOT NULL,
    "meta" TEXT CHECK (json_valid("meta")),
    "created_at" INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY ("id")
) STRICT;
CREATE INDEX "posts_user_id_index" ON "posts" ("user_id");"#
    );

    let directory = TempDirectory::new("untranslated");
    run(async {
        let (_databases, database) = open(&directory, users_and_posts()).await;
        for prefix in ["_history_", "_translation_"] {
            assert_eq!(named(&database, prefix).await, Vec::<String>::new());
        }
    });
}

/// The SQL of a migration that is only `up`, after `before`.
fn reshape_sql(before: Migrations, up: impl FnOnce(&mut Schema)) -> String {
    let sql = then(before, "reshape", up).sql();
    let (_, reshape) = sql
        .split_once("-- reshape\n")
        .expect("the migration is planned");
    reshape.to_owned()
}

/// The SQL of a table created as `define` says.
fn create_sql(table: &str, define: impl FnOnce(&mut Blueprint)) -> String {
    reshape_sql(Migrations::new(), |schema| schema.create(table, define))
}

/// What fills the shown texts of `column`, before the view is made.
fn fill_sql(table: &str, column: &str) -> String {
    format!(
        "INSERT INTO \"_translation_shown_{table}\" (\"id\", \"$language\", \"{column}\") \
         SELECT b.\"id\", l.\"code\", coalesce(t1.\"$text\", b.\"{column}\") \
         FROM \"{table}\" AS b JOIN \"_translation_languages\" AS l ON l.\"is_main\" = 0 \
         LEFT JOIN \"_translation_texts_{table}${column}\" AS t1 \
         ON t1.\"id\" = b.\"id\" AND t1.\"$language\" = l.\"code\";\n"
    )
}

/// Asserts that after the statements `moved` the migration makes the shown texts, the triggers
/// and the view as `created` does, and fills the shown texts.
fn assert_moved(reshape: &str, moved: &str, created: &str, fill: &str) {
    let derived = |sql: &str| {
        let at = sql.find("CREATE TABLE \"_translation_shown_");
        sql.split_at(at.expect("an indexed column is translated"))
            .1
            .to_owned()
    };
    assert_eq!(reshape.strip_suffix(&derived(reshape)), Some(moved));
    assert_eq!(derived(reshape).matches(fill).count(), 1);
    assert_eq!(derived(reshape).replace(fill, ""), derived(created));
}

/// What ends the translating of the projects until they are changed.
const STOPPED: &str = r#"DROP VIEW "_translation_versions_projects";
DROP TRIGGER "_translation_created_projects";
DROP TRIGGER "_translation_updated_projects";
DROP TRIGGER "_translation_deleted_projects";
DROP TRIGGER "_translation_text_created_projects$title";
DROP TRIGGER "_translation_text_updated_projects$title";
DROP TRIGGER "_translation_text_deleted_projects$title";
DROP TRIGGER "_translation_language_created_projects";
DROP TRIGGER "_translation_language_updated_projects";
DROP TRIGGER "_translation_language_deleted_projects";
DROP TABLE "_translation_shown_projects";
"#;

#[test]
fn marking_a_column_makes_what_creating_it_translated_makes() {
    let plain = |table: &mut Blueprint| {
        table.id();
        table.text("title").unique();
    };
    let created = create_sql("notes", |table| {
        table.id();
        table.text("title").unique().translated();
    });
    let notes = create_sql("notes", plain);
    let hidden = created
        .strip_prefix(&notes)
        .map(|hidden| hidden.trim_start_matches('\n'));

    let before = then(Migrations::new(), "create", |schema| {
        schema.create("notes", plain);
    });
    let marked = reshape_sql(before, |schema| {
        schema.alter("notes", |table| {
            table.change("title").translated();
        });
    });
    let fill = fill_sql("notes", "title");
    assert_eq!(marked.matches(&fill).count(), 1);
    assert_eq!(Some(marked.replace(&fill, "").as_str()), hidden);
}

#[test]
fn renaming_a_translated_column_renames_its_texts() {
    let renamed = reshape_sql(crate::migrations![CreateProjects], |schema| {
        schema.alter("projects", |table| table.rename("title", "name"));
    });
    let moved = r#"ALTER TABLE "projects" RENAME COLUMN "title" TO "name";
DROP INDEX "projects_title_unique";
CREATE UNIQUE INDEX "projects_name_unique" ON "projects" ("name");
ALTER TABLE "_translation_texts_projects$title" RENAME TO "_translation_texts_projects$name";
DROP INDEX "_translation_texts_projects$title_$language_$text_unique";
CREATE UNIQUE INDEX "_translation_texts_projects$name_$language_$text_unique" ON "_translation_texts_projects$name" ("$language", "$text");
"#;
    let created = create_sql("projects", |table| {
        table.id();
        table.text("name").nocase().unique().translated();
        table.text("about").translated();
        table.text("path");
    });
    let fill = fill_sql("projects", "name");
    assert_moved(&renamed, &format!("{STOPPED}{moved}"), &created, &fill);
}

#[test]
fn renaming_a_translated_table_renames_its_texts() {
    let renamed = reshape_sql(crate::migrations![CreateProjects], |schema| {
        schema.rename("projects", "works");
    });
    let moved = r#"ALTER TABLE "projects" RENAME TO "works";
DROP INDEX "projects_title_unique";
CREATE UNIQUE INDEX "works_title_unique" ON "works" ("title");
ALTER TABLE "_translation_texts_projects$title" RENAME TO "_translation_texts_works$title";
DROP INDEX "_translation_texts_projects$title_$language_$text_unique";
CREATE UNIQUE INDEX "_translation_texts_works$title_$language_$text_unique" ON "_translation_texts_works$title" ("$language", "$text");
ALTER TABLE "_translation_texts_projects$about" RENAME TO "_translation_texts_works$about";
"#;
    let created = create_sql("works", |table| {
        table.id();
        table.text("title").nocase().unique().translated();
        table.text("about").translated();
        table.text("path");
    });
    let fill = fill_sql("works", "title");
    assert_moved(&renamed, &format!("{STOPPED}{moved}"), &created, &fill);
}
