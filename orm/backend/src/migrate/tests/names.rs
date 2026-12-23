//! Names SQLite reads otherwise than Rust compares them.

use super::*;

struct CreateToys;

impl Migration for CreateToys {
    const NAME: &'static str = "create_toys";

    fn up(schema: &mut Schema) {
        schema.create("kid's toys", |table| {
            table.id().never_reused();
            table.text("name");
        });
    }
}

struct NamelessToys;

impl Migration for NamelessToys {
    const NAME: &'static str = "nameless_toys";

    fn up(schema: &mut Schema) {
        schema.alter("kid's toys", |table| {
            table.change("name").nullable();
        });
    }
}

#[test]
fn a_table_with_a_quote_in_its_name_is_rebuilt_and_goes_on_counting() {
    let directory = TempDirectory::new("quote");
    run(async {
        let (databases, database) = open(&directory, crate::migrations![CreateToys]).await;
        exec(
            &database,
            "INSERT INTO \"kid's toys\" (id, name) VALUES (1, 'ball'), (5, 'kite');
             DELETE FROM \"kid's toys\" WHERE id = 5",
        )
        .await
        .unwrap();
        databases.close(database.id()).await.unwrap();

        let (_databases, database) =
            open(&directory, crate::migrations![CreateToys, NamelessToys]).await;
        exec(&database, "INSERT INTO \"kid's toys\" DEFAULT VALUES")
            .await
            .unwrap();

        assert_eq!(
            strings(&database, "SELECT CAST(id AS TEXT) FROM \"kid's toys\"").await,
            ["1", "6"]
        );
    });
}
