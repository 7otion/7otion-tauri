//! What a call of Rust's leaves behind when it is dropped before its end, as a timeout does.

use serde_json::json;

use super::{TempDirectory, dropped_after, exec, open, run, scalar};
use crate::DatabaseConfig;
use crate::model::Executor as _;

const CREATE: &str = "CREATE TABLE t (id INTEGER PRIMARY KEY, a); INSERT INTO t VALUES (0, 0)";

#[test]
fn a_dropped_read_gives_its_reader_back_at_no_moment_of_the_file() {
    let directory = TempDirectory::new("dropped-read");
    run(async {
        let config = DatabaseConfig::new().readers(1);
        let (handle, database) = open(&directory.databases(), Some(config)).await;
        exec(&database, handle, CREATE, None).await;

        for polls in 1..20 {
            let read = database.rows("t", "SELECT * FROM t", vec![]);
            let done = dropped_after(polls, read).await.is_some();

            let update = format!("UPDATE t SET a = {polls}");
            exec(&database, handle, &update, None).await;
            assert_eq!(
                scalar(&database, handle, "SELECT a FROM t", None).await,
                json!(polls),
                "dropped after {polls} polls"
            );
            if done {
                return;
            }
        }
        panic!("the read never came to its end");
    });
}

#[test]
fn a_dropped_transaction_leaves_the_writer_free() {
    let directory = TempDirectory::new("dropped-transaction");
    run(async {
        let (handle, database) = open(&directory.databases(), None).await;
        exec(&database, handle, CREATE, None).await;

        for polls in 1..20 {
            let done = dropped_after(polls, database.transaction()).await.is_some();
            exec(&database, handle, "UPDATE t SET a = a + 1", None).await;
            assert_eq!(
                scalar(&database, handle, "SELECT a FROM t", None).await,
                json!(polls)
            );
            if done {
                return;
            }
        }
        panic!("the transaction never began");
    });
}
