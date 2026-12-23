use std::time::Duration;

use serde_json::json;

use super::{Destination, Story, TempDirectory, run};
use crate::error::Error;
use crate::model::Executor as _;

impl Story {
    /// Clears the history as a page does, within a transaction of its own that first ran `sql`.
    async fn clear_after(&self, sql: &str, ending: Ending) {
        let tx = self.database.begin(self.handle).await.unwrap();
        self.database
            .run(self.handle, sql, vec![], Some(tx))
            .await
            .unwrap_or_else(|failure| panic!("{sql}: {}", failure.error));
        let position = self.database.clear(self.handle, Some(tx)).await.unwrap();
        assert!(position.is_none(), "an open transaction stands nowhere yet");
        match ending {
            Ending::Commit => {
                self.database.commit(self.handle, tx).await.unwrap();
            }
            Ending::Rollback => self.database.rollback(self.handle, tx).await.unwrap(),
        }
    }
}

enum Ending {
    Commit,
    Rollback,
}

#[test]
fn a_cleared_history_has_nothing_to_undo_or_redo_and_goes_on_from_there() {
    let directory = TempDirectory::new("clear");
    run(async {
        let story = Story::open(&directory).await;
        story
            .write("INSERT INTO scenes (title) VALUES ('One')")
            .await;
        story.write("UPDATE scenes SET title = 'Two'").await;
        story.write("UPDATE scenes SET title = 'Three'").await;
        let forgotten = story.current().await;
        story.undo().await;
        assert_eq!(story.standing().await, (forgotten - 1, true, true));

        let kept = story.all().await;
        let position = story.database.clear(story.handle, None).await.unwrap();
        assert!(position.is_some());
        assert_eq!(story.standing().await, (0, false, false));
        assert_eq!(story.all().await, kept);
        assert!(story.database.steps().await.unwrap().is_empty());
        assert_eq!(story.undo().await, json!([]));
        assert!(matches!(
            story.travel(Destination::Step(forgotten), false).await,
            Err(Error::UnknownStep(_))
        ));

        let step = story.write_step("UPDATE scenes SET title = 'Four'").await;
        assert!(step > forgotten, "a forgotten step's id names no other");
        story.undo().await;
        assert_eq!(story.all().await, kept);
        assert_eq!(story.standing().await, (0, false, true));
        story.redo().await;
        assert_eq!(story.standing().await, (step, true, false));
        story.close().await;

        let story = Story::open(&directory).await;
        assert_eq!(story.standing().await, (step, true, false));
        story.close().await;
    });
}

#[test]
fn a_transaction_that_clears_the_history_is_forgotten_with_it() {
    let directory = TempDirectory::new("clear-tx");
    run(async {
        let story = Story::open(&directory).await;
        story
            .clear_after("INSERT INTO scenes (title) VALUES ('One')", Ending::Commit)
            .await;
        assert_eq!(story.standing().await, (0, false, false));
        assert_eq!(
            story.rows("SELECT title FROM scenes").await,
            json!([["One"]])
        );
        story.close().await;
    });
}

#[test]
fn a_history_cleared_in_a_transaction_that_rolls_back_is_as_it_was() {
    let directory = TempDirectory::new("clear-back");
    run(async {
        let story = Story::open(&directory).await;
        story
            .write("INSERT INTO scenes (title) VALUES ('One')")
            .await;
        story.write("UPDATE scenes SET title = 'Two'").await;
        let before = story.standing().await;
        story
            .clear_after("DELETE FROM scenes", Ending::Rollback)
            .await;
        assert_eq!(story.standing().await, before);
        story.undo().await;
        assert_eq!(
            story.rows("SELECT title FROM scenes").await,
            json!([["One"]])
        );
        story.close().await;
    });
}

#[test]
fn what_a_transaction_writes_after_it_cleared_the_history_is_its_step() {
    let directory = TempDirectory::new("clear-then-write");
    run(async {
        let story = Story::open(&directory).await;
        let tx = story.database.begin(story.handle).await.unwrap();
        let step = story.database.step_of(story.handle, tx).await.unwrap();
        let write = async |sql: &str| {
            let written = story
                .database
                .run(story.handle, sql, vec![], Some(tx))
                .await;
            assert!(written.is_ok(), "{sql}");
        };
        write("INSERT INTO scenes (title) VALUES ('One')").await;
        story.database.clear(story.handle, Some(tx)).await.unwrap();
        write("INSERT INTO scenes (title) VALUES ('Two')").await;
        story.database.commit(story.handle, tx).await.unwrap();

        assert_eq!(story.standing().await, (step.unwrap(), true, false));
        story.undo().await;
        assert_eq!(
            story.rows("SELECT title FROM scenes").await,
            json!([["One"]])
        );
        story.close().await;
    });
}

#[test]
fn rust_clears_the_history_and_the_pages_are_told() {
    let directory = TempDirectory::new("clear-rust");
    run(async {
        let story = Story::open(&directory).await;
        story
            .write("INSERT INTO scenes (title) VALUES ('One')")
            .await;

        story.database.clear_history().await.unwrap();
        tokio::time::timeout(Duration::from_secs(5), async {
            while story.notices.lock().unwrap().is_empty() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("the pages are told");
        let notice = story.notices.lock().unwrap().pop().unwrap();
        assert_eq!(notice["rows"], json!([]));
        assert_eq!(notice["position"]["undoable"], json!(false));

        let transaction = story.database.transaction().await.unwrap();
        transaction
            .execute("INSERT INTO scenes (title) VALUES ('Two')", vec![])
            .await
            .unwrap();
        transaction.clear_history().await.unwrap();
        transaction.commit().await.unwrap();
        assert_eq!(story.standing().await, (0, false, false));
        assert_eq!(
            story.rows("SELECT title FROM scenes").await,
            json!([["One"], ["Two"]])
        );
        story.close().await;
    });
}
