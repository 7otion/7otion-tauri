//! Statements beside a change of the schema they were prepared against.

use std::time::{Duration, Instant};

use serde_json::json;
use sqlx::sqlite::SqliteConnection;
use sqlx::{Executor, raw_sql};

use super::{TempDirectory, exec, open, run, scalar};
use crate::DatabaseConfig;

const CREATE: &str = "CREATE TABLE t (id INTEGER PRIMARY KEY, a); INSERT INTO t VALUES (1, 2)";

/// The file as another process has it open.
async fn elsewhere(directory: &TempDirectory) -> SqliteConnection {
    DatabaseConfig::new()
        .connect(&directory.0.join("a.sqlite"), false)
        .await
        .unwrap()
}

#[test]
fn a_read_beside_a_change_of_the_schema_answers_its_rows() {
    let directory = TempDirectory::new("schema-reads");
    run(async {
        let config = DatabaseConfig::new().readers(1);
        let (handle, database) = open(&directory.databases(), Some(config)).await;
        exec(&database, handle, CREATE, None).await;

        let changing = {
            let database = database.clone();
            tauri::async_runtime::spawn(async move {
                let started = Instant::now();
                while started.elapsed() < Duration::from_secs(2) {
                    exec(
                        &database,
                        handle,
                        "ALTER TABLE t ADD COLUMN b DEFAULT 3",
                        None,
                    )
                    .await;
                    exec(&database, handle, "ALTER TABLE t DROP COLUMN b", None).await;
                }
            })
        };
        let started = Instant::now();
        while started.elapsed() < Duration::from_secs(2) {
            let answer = database
                .run(handle, "SELECT * FROM t", vec![], None)
                .await
                .unwrap();
            let expected = match answer.columns.len() {
                2 => vec![json!(1), json!(2)],
                _ => vec![json!(1), json!(2), json!(3)],
            };
            assert_eq!(answer.rows, [expected]);
        }
        changing.await.unwrap();

        // The reader is still there: a read does not wait for a transaction.
        let tx = database.begin(handle).await.unwrap();
        assert_eq!(
            scalar(&database, handle, "SELECT a FROM t", None).await,
            json!(2)
        );
        database.rollback(handle, tx).await.unwrap();
    });
}

#[test]
fn the_writer_sees_a_change_another_process_made_to_the_schema() {
    let directory = TempDirectory::new("schema-elsewhere");
    run(async {
        let (handle, database) = open(&directory.databases(), None).await;
        exec(&database, handle, CREATE, None).await;
        let mut other = elsewhere(&directory).await;

        for (change, inside, outside) in [
            (
                "ALTER TABLE t ADD COLUMN b DEFAULT 3",
                json!([[1, 2, 3]]),
                json!([[2, 2, 3]]),
            ),
            (
                "ALTER TABLE t DROP COLUMN b",
                json!([[1, 2], [2, 2]]),
                json!([[3, 2]]),
            ),
        ] {
            other.execute(raw_sql(change)).await.unwrap();
            let tx = database.begin(handle).await.unwrap();
            let read = database
                .run(handle, "SELECT * FROM t", vec![], Some(tx))
                .await
                .unwrap();
            assert_eq!(json!(read.rows), inside, "{change}");
            database.commit(handle, tx).await.unwrap();

            other
                .execute(raw_sql("CREATE TABLE passing (a); DROP TABLE passing"))
                .await
                .unwrap();
            let written = database
                .run(
                    handle,
                    "INSERT INTO t (a) VALUES (2) RETURNING *",
                    vec![],
                    None,
                )
                .await
                .unwrap();
            assert_eq!(json!(written.rows), outside, "{change}");
        }
    });
}

#[test]
fn an_insert_right_after_a_change_made_elsewhere_returns_the_new_columns() {
    let directory = TempDirectory::new("schema-returning");
    run(async {
        let (handle, database) = open(&directory.databases(), None).await;
        exec(&database, handle, CREATE, None).await;
        let mut other = elsewhere(&directory).await;

        for (change, expected) in [
            ("ALTER TABLE t ADD COLUMN b DEFAULT 3", json!([[2, 5, 3]])),
            ("ALTER TABLE t DROP COLUMN b", json!([[3, 5]])),
        ] {
            other.execute(raw_sql(change)).await.unwrap();
            let written = database
                .run(
                    handle,
                    "INSERT INTO t (a) VALUES (?) RETURNING *",
                    vec![json!(5)],
                    None,
                )
                .await
                .unwrap();
            assert_eq!(json!(written.rows), expected, "{change}");
        }
    });
}

#[test]
fn a_transaction_of_rusts_sees_a_change_made_elsewhere_while_it_waited() {
    use crate::model::Executor as _;

    let directory = TempDirectory::new("schema-transaction");
    run(async {
        let (handle, database) = open(&directory.databases(), None).await;
        exec(&database, handle, CREATE, None).await;
        let mut other = elsewhere(&directory).await;

        other
            .execute(raw_sql(
                "BEGIN IMMEDIATE; ALTER TABLE t ADD COLUMN b DEFAULT 3",
            ))
            .await
            .unwrap();
        let waiting = {
            let database = database.clone();
            tauri::async_runtime::spawn(async move {
                let tx = database.transaction().await?;
                let mut rows = tx.rows("t", "SELECT * FROM t", vec![]).await?;
                tx.commit().await?;
                rows.remove(0).field::<i64>("b")
            })
        };
        tokio::time::sleep(Duration::from_millis(100)).await;
        other.execute(raw_sql("COMMIT")).await.unwrap();

        assert_eq!(waiting.await.unwrap().unwrap(), 3);
    });
}

#[test]
fn a_writer_whose_connection_crashed_is_replaced() {
    let directory = TempDirectory::new("crashed");
    run(async {
        let databases = directory.databases();
        let (handle, database) = open(&databases, None).await;
        exec(&database, handle, CREATE, None).await;

        {
            let mut writer = database.lock().await.unwrap();
            // sqlx's worker panics on a placeholder numbered from zero.
            let _ = sqlx::query("SELECT $0").bind(1).execute(&mut *writer).await;
        }

        exec(&database, handle, "INSERT INTO t VALUES (2, 2)", None).await;
        let tx = database.begin(handle).await.unwrap();
        assert_eq!(
            scalar(&database, handle, "SELECT count(*) FROM t", Some(tx)).await,
            json!(2)
        );
        database.commit(handle, tx).await.unwrap();
    });
}
