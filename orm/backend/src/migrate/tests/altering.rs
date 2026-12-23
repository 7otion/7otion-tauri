//! Several changes to one table in one alteration.

use super::*;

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
