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

struct CapitalUsers;

impl Migration for CapitalUsers {
    const NAME: &'static str = "capital_users";

    fn up(schema: &mut Schema) {
        schema.create("Users", |table| {
            table.id().never_reused();
            table.text("Name").unique();
            table.integer("friend_id").nullable().references("Users");
            table.recorded();
        });
        schema.create("notes", |table| {
            table.id();
            table.integer("user_id").references("Users");
        });
    }
}

struct LowercaseUsers;

impl Migration for LowercaseUsers {
    const NAME: &'static str = "lowercase_users";

    fn up(schema: &mut Schema) {
        schema.alter("Users", |table| table.rename("Name", "name"));
        schema.rename("Users", "users");
    }
}

#[test]
fn a_table_and_a_column_are_renamed_in_case_alone() {
    let directory = TempDirectory::new("case");
    run(async {
        let (databases, database) = open(&directory, crate::migrations![CapitalUsers]).await;
        exec(
            &database,
            "INSERT INTO Users (Name) VALUES ('Ann'), ('Bob');
             INSERT INTO notes (user_id) VALUES (1);
             DELETE FROM Users WHERE id = 2",
        )
        .await
        .unwrap();
        databases.close(database.id()).await.unwrap();

        let (_databases, database) =
            open(&directory, crate::migrations![CapitalUsers, LowercaseUsers]).await;
        exec(
            &database,
            "INSERT INTO users (name, friend_id) VALUES ('Cid', 1)",
        )
        .await
        .unwrap();

        assert_eq!(
            strings(&database, "SELECT id || name FROM users").await,
            ["1Ann", "3Cid"]
        );
        assert!(
            exec(&database, "DELETE FROM users WHERE id = 1")
                .await
                .is_err()
        );
        assert_eq!(
            strings(
                &database,
                "SELECT DISTINCT table_name FROM _history_rows ORDER BY table_name"
            )
            .await,
            ["users"]
        );
    });
}

struct NameTwice;

impl Migration for NameTwice {
    const NAME: &'static str = "name_twice";

    fn up(schema: &mut Schema) {
        schema.create("people", |table| {
            table.id();
            table.text("name");
            table.text("Name");
        });
    }
}

#[test]
#[should_panic(expected = "table people declares column Name twice")]
fn two_columns_that_differ_in_case_alone_are_refused_when_the_set_is_built() {
    let _ = crate::migrations![NameTwice];
}

struct UsersTwice;

impl Migration for UsersTwice {
    const NAME: &'static str = "users_twice";

    fn up(schema: &mut Schema) {
        schema.create("USERS", |table| {
            table.id();
        });
    }
}

#[test]
#[should_panic(expected = "table users already exists")]
fn two_tables_that_differ_in_case_alone_are_refused_when_the_set_is_built() {
    let _ = crate::migrations![CreateUsers, UsersTwice];
}
