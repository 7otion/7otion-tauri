//! Several changes to one table in one alteration.

use super::*;
use crate::migrate::Type;

struct CreateDocs;

impl Migration for CreateDocs {
    const NAME: &'static str = "create_docs";

    fn up(schema: &mut Schema) {
        schema.create("teams", |table| {
            table.id();
        });
        schema.create("docs", |table| {
            table.id();
            table.integer("owner_id").nullable().references("users");
        });
    }
}

struct OwnDocsByTeam;

impl Migration for OwnDocsByTeam {
    const NAME: &'static str = "own_docs_by_team";

    fn up(schema: &mut Schema) {
        schema.alter("docs", |table| {
            table.drop("owner_id");
            table.integer("owner_id").references("teams").default(1);
        });
    }
}

#[test]
fn a_column_added_in_place_of_a_dropped_foreign_key_starts_with_its_default() {
    let directory = TempDirectory::new("dropped-key");
    run(async {
        let (databases, database) =
            open(&directory, crate::migrations![CreateUsers, CreateDocs]).await;
        exec(
            &database,
            "INSERT INTO users (id, name) VALUES (7, 'Ann');
             INSERT INTO teams (id) VALUES (1), (7);
             INSERT INTO docs (id, owner_id) VALUES (1, 7), (2, NULL)",
        )
        .await
        .unwrap();
        databases.close(database.id()).await.unwrap();

        let (_databases, database) = open(
            &directory,
            crate::migrations![CreateUsers, CreateDocs, OwnDocsByTeam],
        )
        .await;

        assert_eq!(
            strings(&database, "SELECT CAST(owner_id AS TEXT) FROM docs").await,
            ["1", "1"]
        );
    });
}

struct NeverReusedLater;

impl Migration for NeverReusedLater {
    const NAME: &'static str = "never_reused_later";

    fn up(schema: &mut Schema) {
        schema.alter("users", |table| {
            table.integer("number").default(0).never_reused();
        });
    }
}

#[test]
#[should_panic(
    expected = "column number of users is never reused, which only an integer primary key can be"
)]
fn a_column_added_as_never_reused_is_refused_when_the_set_is_built() {
    let _ = crate::migrations![CreateUsers, NeverReusedLater];
}

struct TextJobId;

impl Migration for TextJobId {
    const NAME: &'static str = "text_job_id";

    fn up(schema: &mut Schema) {
        schema.create("jobs", |table| {
            table.id().never_reused();
        });
        schema.alter("jobs", |table| {
            table.change("id").retype(Type::Text);
        });
    }
}

#[test]
#[should_panic(
    expected = "column id of jobs is never reused, which only an integer primary key can be"
)]
fn a_never_reused_key_made_text_is_refused_when_the_set_is_built() {
    let _ = crate::migrations![TextJobId];
}

struct CreateLines;

impl Migration for CreateLines {
    const NAME: &'static str = "create_lines";

    fn up(schema: &mut Schema) {
        schema.create("lines", |table| {
            table.uuid_id();
            table.text("follows").nullable();
        });
    }
}

struct FollowByUuid;

impl Migration for FollowByUuid {
    const NAME: &'static str = "follow_by_uuid";

    fn up(schema: &mut Schema) {
        schema.alter("lines", |table| {
            table.change("follows").retype(Type::Uuid);
        });
    }
}

const FIRST: &str = "01890a5d-ac96-774b-bcce-b302099a8057";

#[test]
fn a_uuid_column_holds_only_uuids_in_small_letters() {
    let directory = TempDirectory::new("uuids");
    run(async {
        let lines = crate::migrations![CreateLines, FollowByUuid];
        let (_databases, database) = open(&directory, lines).await;
        let insert = |id: &str, follows: &str| {
            format!("INSERT INTO lines (id, follows) VALUES ('{id}', {follows})")
        };

        exec(&database, &insert(FIRST, "NULL")).await.unwrap();
        for wrong in [
            "",
            "one",
            &FIRST.to_uppercase(),
            &FIRST.replace('-', ""),
            &FIRST.replace("ac96", "zzzz"),
            &format!("{FIRST}0"),
        ] {
            assert!(exec(&database, &insert(wrong, "NULL")).await.is_err());
            let update = format!("UPDATE lines SET follows = '{wrong}'");
            assert!(exec(&database, &update).await.is_err());
        }
        let second = FIRST.replace("ac96", "ac97");
        exec(&database, &insert(&second, &format!("'{FIRST}'")))
            .await
            .unwrap();
    });
}

#[test]
fn a_text_column_that_holds_other_text_is_not_made_a_uuid() {
    let directory = TempDirectory::new("not-uuids");
    run(async {
        let (databases, database) = open(&directory, crate::migrations![CreateLines]).await;
        let insert = format!("INSERT INTO lines (id, follows) VALUES ('{FIRST}', 'one')");
        exec(&database, &insert).await.unwrap();
        databases.close(database.id()).await.unwrap();

        let lines = crate::migrations![CreateLines, FollowByUuid];
        let refused = session(&directory, lines).await.unwrap_err();
        assert_eq!(refused.code(), Code::Check);
    });
}
