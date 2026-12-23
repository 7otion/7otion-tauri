//! Which of the rows Rust writes the open pages are told of.

use std::future::{Future, poll_fn};
use std::sync::{Arc, Mutex};
use std::task::Poll;

use serde_json::{Value as JsonValue, json};

use super::{TempDirectory, exec, open, run, scalar};
use crate::Databases;
use crate::model::Executor as _;

const CREATE: &str = "CREATE TABLE t (id INTEGER PRIMARY KEY, a); \
     CREATE TABLE u (id INTEGER PRIMARY KEY, t_id REFERENCES t DEFERRABLE INITIALLY DEFERRED)";

/// The databases of `directory`, with a file that has its tables already, and what the pages are told.
async fn telling(directory: &TempDirectory) -> (Databases, Arc<Mutex<Vec<JsonValue>>>) {
    let notices: Arc<Mutex<Vec<JsonValue>>> = Arc::default();
    let told = notices.clone();
    let databases = directory.databases().notifying(Arc::new(move |notice| {
        told.lock()
            .unwrap()
            .push(serde_json::to_value(&notice).unwrap());
    }));
    let (handle, database) = open(&databases, None).await;
    exec(&database, handle, CREATE, None).await;
    databases.close(database.id()).await.unwrap();
    (databases, notices)
}

/// The table and key of every row told so far.
fn told(notices: &Mutex<Vec<JsonValue>>) -> Vec<(String, JsonValue)> {
    let notices = notices.lock().unwrap();
    notices
        .iter()
        .flat_map(|notice| notice["rows"].as_array().unwrap())
        .map(|row| {
            (
                row["table"].as_str().unwrap().to_owned(),
                row["key"]["id"].clone(),
            )
        })
        .collect()
}

/// Polls `work` at most `polls` times, then drops it; what it came to, if it was done by then.
async fn dropped_after<F: Future>(polls: usize, work: F) -> Option<F::Output> {
    let mut work = Box::pin(work);
    let mut left = polls;
    poll_fn(move |context| {
        if left == 0 {
            return Poll::Ready(None);
        }
        left -= 1;
        work.as_mut().poll(context).map(Some)
    })
    .await
}

#[test]
fn a_write_whose_call_was_dropped_is_told_if_it_was_made() {
    let directory = TempDirectory::new("telling-dropped");
    run(async {
        let (databases, notices) = telling(&directory).await;
        let (page, database) = open(&databases, None).await;

        for polls in 1..40 {
            notices.lock().unwrap().clear();
            let sql = format!("INSERT INTO t VALUES ({polls}, 'rust')");
            let done = dropped_after(polls, database.execute(&sql, vec![])).await;

            // The page's own write, made once the writer was let go.
            let own = format!("INSERT INTO t VALUES ({}, 'page')", 1000 + polls);
            exec(&database, page, &own, None).await;
            database
                .execute("UPDATE t SET a = a WHERE id = 0", vec![])
                .await
                .unwrap();
            let written = scalar(
                &database,
                page,
                &format!("SELECT count(*) FROM t WHERE id = {polls}"),
                None,
            )
            .await;

            let expected = match written == json!(1) {
                true => vec![("t".to_owned(), json!(polls))],
                false => vec![],
            };
            assert_eq!(told(&notices), expected, "dropped after {polls} polls");
            if done.is_some() {
                return;
            }
        }
        panic!("the write never came to its end");
    });
}

#[test]
fn a_commit_that_fails_leaves_nothing_open_when_its_call_is_dropped() {
    let directory = TempDirectory::new("dropped-commit");
    run(async {
        let (databases, _) = telling(&directory).await;
        let (page, database) = open(&databases, None).await;

        for polls in 1..40 {
            let tx = database.transaction().await.unwrap();
            tx.execute("INSERT INTO u VALUES (1, 404)", vec![])
                .await
                .unwrap();
            let done = dropped_after(polls, tx.commit()).await;

            let own = format!("INSERT INTO t VALUES ({polls}, 'page')");
            exec(&database, page, &own, None).await;
            if done.is_some() {
                return;
            }
        }
        panic!("the commit never came to its end");
    });
}

#[test]
fn a_row_whose_key_javascript_cannot_hold_keeps_no_other_from_being_told() {
    let directory = TempDirectory::new("telling-big-key");
    run(async {
        let (databases, notices) = telling(&directory).await;
        let (_page, database) = open(&databases, None).await;

        let tx = database.transaction().await.unwrap();
        for sql in [
            "INSERT INTO t VALUES (9007199254740993, 1)",
            "INSERT INTO t VALUES (7, 1)",
            "INSERT INTO u VALUES (8, 7)",
        ] {
            tx.execute(sql, vec![]).await.unwrap();
        }
        tx.commit().await.unwrap();

        let mut rows = told(&notices);
        rows.sort_by(|(left, _), (right, _)| left.cmp(right));
        assert_eq!(
            rows,
            [("t".to_owned(), json!(7)), ("u".to_owned(), json!(8))]
        );
    });
}
