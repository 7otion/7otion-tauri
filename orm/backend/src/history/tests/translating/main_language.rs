use serde_json::json;

use super::super::{TempDirectory, run};
use super::{Text, Translated};

/// Rows whose English says something and that have no French for it.
const MISSING_FRENCH: &str = r#"SELECT 'projects', "id" FROM "_translation_versions_projects"
WHERE "$language" = 'fr' AND 'missing' IN ("title$status", "about$status")
UNION ALL
SELECT 'lines', "id" FROM "_translation_versions_lines"
WHERE "$language" = 'fr' AND "text$status" = 'missing'"#;

/// The translated columns, each with its table.
const COLUMNS: [(&str, &str); 3] = [
    ("projects", "title"),
    ("projects", "about"),
    ("lines", "text"),
];

/// Titles are unique row by row, and one project's French may be another's English.
const FREE_TITLES: &str = r#"UPDATE "projects" SET "title" = hex(randomblob(16))
WHERE "id" IN (SELECT "id" FROM "_translation_texts_projects$title" WHERE "$language" = 'fr')"#;

const MARK_FRENCH: &str = r#"UPDATE "_translation_languages" SET "is_main" = ("code" = 'fr')"#;

/// Makes French the main language in place of English.
fn to_french() -> Vec<String> {
    let mut statements = Vec::new();
    for (table, column) in COLUMNS {
        statements.extend(translate_from_french(table, column));
    }
    statements.push(FREE_TITLES.to_owned());
    for (table, column) in COLUMNS {
        statements.extend(move_french_to_base(table, column));
    }
    statements.push(MARK_FRENCH.to_owned());
    statements
}

/// Makes the English texts of a column translations of the French ones, and those of a third
/// language that were current with the English current with the French.
fn translate_from_french(table: &str, column: &str) -> [String; 2] {
    let texts = format!("_translation_texts_{table}${column}");
    [
        format!(
            r#"INSERT INTO "{texts}" ("id", "$language", "$text", "$from")
SELECT b."id", 'en', b."{column}", f."$text" FROM "{table}" AS b
JOIN "{texts}" AS f ON f."id" = b."id" AND f."$language" = 'fr'
WHERE b."{column}" <> ''"#
        ),
        format!(
            r#"UPDATE "{texts}" AS t SET "$from" = f."$text"
FROM "{table}" AS b JOIN "{texts}" AS f ON f."id" = b."id" AND f."$language" = 'fr'
WHERE t."id" = b."id" AND t."$language" NOT IN ('en', 'fr')
    AND t."$from" IS b."{column}" COLLATE BINARY"#
        ),
    ]
}

fn move_french_to_base(table: &str, column: &str) -> [String; 2] {
    let texts = format!("_translation_texts_{table}${column}");
    [
        format!(
            r#"UPDATE "{table}" AS b SET "{column}" = f."$text"
FROM "{texts}" AS f WHERE f."id" = b."id" AND f."$language" = 'fr'"#
        ),
        format!(r#"DELETE FROM "{texts}" WHERE "$language" = 'fr'"#),
    ]
}

#[test]
fn the_main_language_changes_and_changes_back_with_undo() {
    let directory = TempDirectory::new("main-language");
    run(async {
        let translated = Translated::open_filled(&directory).await;
        translated.translate(&Text::title(2, "ar"), "طعام").await;
        translated
            .write("UPDATE projects SET title = 'Image' WHERE id = 2")
            .await;
        // Two projects whose titles are each other's.
        for (text, translation) in [
            (Text::title(1, "fr"), "Image"),
            (Text::title(2, "fr"), "Photo"),
            (Text::about(1, "fr"), "D’une image"),
            (Text::line(1, "fr"), "Bonjour"),
            (Text::title(1, "ar"), "صورة"),
            (Text::line(1, "ar"), "مرحبا"),
        ] {
            translated.translate(&text, translation).await;
        }
        assert_eq!(
            translated.found(MISSING_FRENCH, None).await,
            json!([["lines", 2]])
        );
        translated
            .translate(&Text::line(2, "fr"), "Au revoir")
            .await;
        assert_eq!(translated.found(MISSING_FRENCH, None).await, json!([]));

        let before = translated.all().await;
        let statements = to_french();
        let statements: Vec<&str> = statements.iter().map(String::as_str).collect();
        let step = translated.transact(&statements).await;
        let after = translated.all().await;
        assert_eq!(
            after["projects"],
            json!([[1, "Image", "D’une image", "a"], [2, "Photo", "", "b"]])
        );
        assert_eq!(
            after["lines"],
            json!([[1, 1, "Bonjour"], [2, 1, "Au revoir"]])
        );
        assert_eq!(
            after["_translation_languages"],
            json!([[1, "en", 0], [2, "fr", 1], [3, "ar", 0]])
        );
        for (text, version) in [
            (
                Text::title(1, "en"),
                json!(["Photo", "Photo", "Image", "current"]),
            ),
            (
                Text::title(2, "en"),
                json!(["Image", "Image", "Photo", "current"]),
            ),
            (Text::about(2, "en"), json!(["", null, null, "current"])),
            (
                Text::line(1, "en"),
                json!(["Hello", "Hello", "Bonjour", "current"]),
            ),
            (
                Text::title(1, "ar"),
                json!(["صورة", "صورة", "Image", "current"]),
            ),
            (
                Text::title(2, "ar"),
                json!(["طعام", "طعام", "Cooking", "outdated"]),
            ),
            (
                Text::line(1, "ar"),
                json!(["مرحبا", "مرحبا", "Bonjour", "current"]),
            ),
            (
                Text::line(2, "ar"),
                json!(["Au revoir", null, null, "missing"]),
            ),
        ] {
            assert_eq!(translated.version(&text).await, version);
        }

        translated.undo().await;
        assert_eq!(translated.all().await, before);
        translated.redo().await;
        assert_eq!(translated.all().await, after);
        translated.take_back(step).await;
        assert_eq!(translated.all().await, before);
        translated.undo().await;
        assert_eq!(translated.all().await, after);
        translated.close().await;
    });
}
