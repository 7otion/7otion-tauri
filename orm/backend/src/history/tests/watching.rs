use std::time::Duration;

use serde_json::json;
use sqlx::Executor;

use super::{Story, TempDirectory, run};
use crate::model::Executor as _;

#[test]
fn what_rust_writes_is_told_to_the_pages_and_is_one_step() {
    let directory = TempDirectory::new("rust");
    run(async {
        let story = Story::open(&directory).await;
        story
            .write("INSERT INTO scenes (title) VALUES ('One'), ('Two')")
            .await;
        assert!(
            story.notices.lock().unwrap().is_empty(),
            "a page's own write is no news"
        );

        {
            let mut writer = story.database.lock().await.unwrap();
            for sql in [
                "INSERT INTO pictures (file) VALUES ('a.png')",
                "UPDATE scenes SET title = 'By Rust' WHERE id = 1",
                "UPDATE scenes SET length = 1.0 WHERE id = 1",
                "DELETE FROM scenes WHERE id = 2",
                "INSERT INTO places (name) VALUES ('gone')",
                "DELETE FROM places",
            ] {
                (&mut *writer).execute(sqlx::raw_sql(sql)).await.unwrap();
            }
        }
        // The guard lets go in the background; whoever takes the writer next waits for it.
        story.rows("SELECT 1").await;
        drop(story.database.lock().await.unwrap());
        tokio::time::timeout(Duration::from_secs(5), async {
            while story.notices.lock().unwrap().is_empty() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("the pages are told");

        let notices = std::mem::take(&mut *story.notices.lock().unwrap());
        assert_eq!(
            notices,
            [json!({
                "database": story.database.id(),
                "by": null,
                "rows": [
                    { "table": "pictures", "kind": "created", "key": { "id": 1 }, "columns": [] },
                    { "table": "scenes", "kind": "updated", "key": { "id": 1 }, "columns": ["length", "title"] },
                    { "table": "scenes", "kind": "deleted", "key": { "id": 2 }, "columns": [] },
                ],
                "position": { "order": notices[0]["position"]["order"], "current": 2, "undoable": true, "redoable": false },
            })]
        );

        story.undo().await;
        assert_eq!(
            story.rows("SELECT id, title FROM scenes").await,
            json!([[1, "One"], [2, "Two"]])
        );
        story.close().await;
    });
}

#[test]
fn a_rust_transaction_is_one_step_and_one_dropped_is_none() {
    let directory = TempDirectory::new("rust-transaction");
    run(async {
        let story = Story::open(&directory).await;
        let tx = story.database.transaction().await.unwrap();
        for sql in [
            "INSERT INTO scenes (title) VALUES ('One')",
            "INSERT INTO lines (scene_id, text) VALUES (1, 'a')",
        ] {
            tx.execute(sql, vec![]).await.unwrap();
        }
        tx.commit().await.unwrap();
        assert_eq!(story.standing().await, (1, true, false));
        assert_eq!(story.notices.lock().unwrap().len(), 1);

        let tx = story.database.transaction().await.unwrap();
        tx.execute("DELETE FROM lines", vec![]).await.unwrap();
        drop(tx);
        assert_eq!(story.rows("SELECT text FROM lines").await, json!([["a"]]));
        drop(story.database.lock().await.unwrap());
        assert_eq!(story.standing().await, (1, true, false));
        assert_eq!(story.notices.lock().unwrap().len(), 1);

        story.undo().await;
        assert_eq!(story.rows("SELECT * FROM scenes").await, json!([]));
        // The page that moved is named, so it does not follow its own move twice.
        assert_eq!(story.notices.lock().unwrap()[1]["by"], json!(story.handle));
        story.close().await;
    });
}

#[test]
fn a_transaction_left_open_under_a_lock_is_rolled_back() {
    let directory = TempDirectory::new("left-open");
    run(async {
        let story = Story::open(&directory).await;
        {
            let mut writer = story.database.lock().await.unwrap();
            (&mut *writer)
                .execute(sqlx::raw_sql(
                    "BEGIN; INSERT INTO scenes (title) VALUES ('One')",
                ))
                .await
                .unwrap();
        }
        story
            .write("INSERT INTO places (name) VALUES ('Attic')")
            .await;
        assert_eq!(story.rows("SELECT * FROM scenes").await, json!([]));
        assert_eq!(story.standing().await, (1, true, false));
        story.close().await;
    });
}
