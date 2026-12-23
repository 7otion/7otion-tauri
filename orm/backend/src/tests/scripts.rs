//! Several statements in one string, and text SQLite cannot run.

use std::time::Duration;

use serde_json::json;

use super::{TempDirectory, attempt, code, exec, open, run, scalar};
use crate::Code;

#[test]
fn a_statement_that_cannot_be_prepared_says_why() {
    let directory = TempDirectory::new("unprepared");
    run(async {
        let (handle, database) = open(&directory.databases(), None).await;
        for (sql, params) in [
            ("SELECT * FROM nope WHERE a = ?", vec![]),
            ("SELECT * FROM nope WHERE a = ?", vec![json!(1)]),
            ("SELECT * FROM nope; SELECT 1", vec![]),
        ] {
            let failure = database.run(handle, sql, params, None).await.unwrap_err();
            let message = failure.error.to_string();
            assert!(message.contains("no such table: nope"), "{sql}: {message}");
        }
    });
}

#[test]
fn text_holding_nul_is_refused_and_the_file_stays_usable() {
    let directory = TempDirectory::new("nul");
    run(async {
        let (handle, database) = open(&directory.databases(), None).await;
        exec(&database, handle, "CREATE TABLE t (a)", None).await;

        for sql in [
            "INSERT INTO t VALUES (1)\0",
            "SELECT 1\0",
            "\0",
            "SELECT 'a\0b'",
        ] {
            let refused = tokio::time::timeout(
                Duration::from_secs(5),
                database.run(handle, sql, vec![], None),
            )
            .await
            .expect("it is answered");
            assert_eq!(code(refused), Code::Value, "{sql:?}");
        }

        database
            .run(
                handle,
                "INSERT INTO t VALUES (?)",
                vec![json!("a\0b")],
                None,
            )
            .await
            .unwrap();
        assert_eq!(
            scalar(&database, handle, "SELECT a FROM t", None).await,
            json!("a\0b")
        );
    });
}

#[test]
fn a_keyword_hidden_behind_a_semicolon_or_a_byte_order_mark_is_still_found() {
    let directory = TempDirectory::new("routing-separators");
    run(async {
        let (handle, database) = open(&directory.databases(), None).await;
        for pragma in [
            "; PRAGMA foreign_keys = OFF",
            "\u{feff}PRAGMA foreign_keys = OFF",
        ] {
            exec(&database, handle, "PRAGMA foreign_keys = ON", None).await;
            exec(&database, handle, pragma, None).await;
            assert_eq!(
                scalar(&database, handle, "PRAGMA foreign_keys", None).await,
                json!(0),
                "{pragma:?}"
            );
        }
        assert_eq!(attempt(&database, handle, "; BEGIN").await, Code::Misuse);
    });
}
