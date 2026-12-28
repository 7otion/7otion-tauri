use super::*;
use crate::migrate::Type;

/// Whether the file can be undone and redone after `set`, the steps made before its last.
async fn standing_after(name: &str, set: Migrations) -> (bool, bool) {
    let directory = TempDirectory::new(&format!("translated-{name}"));
    write_steps(&directory).await;
    let story = open(&directory, set, &[]).await;
    let (_, undoable, redoable) = story.standing().await;
    story.close().await;
    (undoable, redoable)
}

struct DeleteOne;

impl Migration for DeleteOne {
    const NAME: &'static str = "delete_one";

    fn up(schema: &mut Schema) {
        schema.execute("DELETE FROM projects WHERE title = 'Photos'");
    }
}

struct DeleteOneConverted;

impl Migration for DeleteOneConverted {
    const NAME: &'static str = "delete_one_converted";

    fn up(schema: &mut Schema) {
        DeleteOne::up(schema);
        schema.convert_history("projects", |_| {});
    }
}

struct RetitleConverted;

impl Migration for RetitleConverted {
    const NAME: &'static str = "retitle_converted";

    fn up(schema: &mut Schema) {
        schema.execute("UPDATE projects SET title = upper(title)");
        schema.convert_history("projects", |row| {
            if let Some(title) = row.get::<String>("title") {
                row.set("title", title.to_uppercase());
            }
        });
    }
}

#[test]
fn undo_stops_where_a_migration_changed_rows_whose_history_it_did_not_convert() {
    run(async {
        for (name, set, goes_on) in [
            ("deleted", migrations![CreateProjects, DeleteOne], false),
            (
                "retitled",
                migrations![CreateProjects, RetitleConverted],
                true,
            ),
            // The history of the texts, which changed with their row, is not converted.
            (
                "deleted-converted",
                migrations![CreateProjects, DeleteOneConverted],
                false,
            ),
        ] {
            assert_eq!(
                standing_after(name, set).await,
                (goes_on, goes_on),
                "{name}"
            );
        }
    });
}

const ID: &str = "01890a5d-ac96-774b-bcce-b302099a8057";

struct CreateLines;

impl Migration for CreateLines {
    const NAME: &'static str = "create_lines";

    fn up(schema: &mut Schema) {
        schema.create("lines", |table| {
            table.text("id");
            table.text("text").unique().translated();
            table.primary(&["id"]);
            table.recorded();
        });
    }
}

struct RetypeToUuid;

impl Migration for RetypeToUuid {
    const NAME: &'static str = "retype_to_uuid";

    fn up(schema: &mut Schema) {
        schema.alter("lines", |table| {
            table.change("id").retype(Type::Uuid);
        });
    }
}

struct ConvertToUuid;

impl Migration for ConvertToUuid {
    const NAME: &'static str = "convert_to_uuid";

    fn up(schema: &mut Schema) {
        RetypeToUuid::up(schema);
        schema.convert_history("lines", |_| {});
    }
}

struct RetypeToText;

impl Migration for RetypeToText {
    const NAME: &'static str = "retype_to_text";

    fn up(schema: &mut Schema) {
        schema.alter("lines", |table| {
            table.change("id").retype(Type::Text);
        });
    }
}

#[test]
fn a_key_that_may_refuse_its_older_values_stops_undo_and_one_that_takes_them_does_not() {
    const LINES: &[&str] = &[
        "lines",
        "_translation_languages",
        "_translation_texts_lines$text",
        "_translation_shown_lines",
    ];
    run(async {
        for (name, set) in [
            ("uuid", migrations![CreateLines, RetypeToUuid]),
            // The history of the texts holds the key too, and is not converted.
            ("converted", migrations![CreateLines, ConvertToUuid]),
        ] {
            let directory = TempDirectory::new(&format!("translated-key-{name}"));
            write_line(&directory, migrations![CreateLines], LINES).await;
            let story = open(&directory, set, LINES).await;
            assert!(!story.standing().await.1, "{name}");
            story.close().await;
        }

        let directory = TempDirectory::new("translated-key-text");
        let uuids = || migrations![CreateLines, RetypeToUuid];
        let before = write_line(&directory, uuids(), LINES).await;
        let set = migrations![CreateLines, RetypeToUuid, RetypeToText];
        let story = open(&directory, set, LINES).await;
        story.undo().await;
        assert_eq!(held(&story).await, before);
        story.close().await;
    });
}

/// Makes a line with a translation, then deletes it. What the file held before that.
async fn write_line(
    directory: &TempDirectory,
    set: Migrations,
    tables: &'static [&'static str],
) -> Vec<JsonValue> {
    let story = open(directory, set, tables).await;
    story.write(ADD_FRENCH).await;
    story
        .write(&format!("INSERT INTO lines VALUES ('{ID}', 'Hello')"))
        .await;
    story
        .write(&format!(
            "INSERT INTO \"_translation_texts_lines$text\" VALUES ('{ID}', 'fr', 'Bonjour', 'Hello')"
        ))
        .await;
    let before = held(&story).await;
    story.write("DELETE FROM lines").await;
    story.close().await;
    before
}
