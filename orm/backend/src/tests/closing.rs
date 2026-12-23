//! A file that closes while something still holds its writer.

use std::sync::Arc;
use std::time::Duration;

use serde_json::json;

use super::{TempDirectory, exec, open, run, scalar};
use crate::Error;
use crate::model::Executor as _;

/// Long enough for a spawned task to come as far as it can.
const A_MOMENT: Duration = Duration::from_millis(50);
const PATIENCE: Duration = Duration::from_secs(5);

#[test]
fn a_file_that_waits_to_close_holds_up_no_other_file() {
    let directory = TempDirectory::new("closing-other");
    run(async {
        let databases = Arc::new(directory.databases());
        let held = databases.load("a.sqlite", None, None).await.unwrap();
        let (page, open_already) = databases
            .load_handle("b.sqlite", None, None, "main")
            .await
            .unwrap();
        exec(&open_already, page, "CREATE TABLE t (a)", None).await;
        let tx = held.transaction().await.unwrap();
        let closing = {
            let (databases, id) = (databases.clone(), held.id().to_owned());
            tauri::async_runtime::spawn(async move { databases.release(&id).await })
        };
        tokio::time::sleep(A_MOMENT).await;

        tokio::time::timeout(PATIENCE, async {
            databases.handle(page).await.unwrap();
            databases.load("c.sqlite", None, None).await.unwrap();
        })
        .await
        .expect("the other files answer");

        assert!(!closing.inner().is_finished());
        tx.commit().await.unwrap();
        closing.await.unwrap().unwrap();
    });
}

#[test]
fn a_file_loaded_while_it_closes_is_opened_once_it_has() {
    let directory = TempDirectory::new("closing-same");
    run(async {
        let databases = Arc::new(directory.databases());
        let held = databases.load("a.sqlite", None, None).await.unwrap();
        let tx = held.transaction().await.unwrap();
        for sql in ["CREATE TABLE t (a)", "INSERT INTO t VALUES (1)"] {
            tx.execute(sql, vec![]).await.unwrap();
        }
        let closing = {
            let (databases, id) = (databases.clone(), held.id().to_owned());
            tauri::async_runtime::spawn(async move { databases.close(&id).await })
        };
        tokio::time::sleep(A_MOMENT).await;
        let loading = {
            let databases = databases.clone();
            tauri::async_runtime::spawn(async move { open(&databases, None).await })
        };
        tokio::time::sleep(A_MOMENT).await;
        assert!(!loading.inner().is_finished());

        tx.commit().await.unwrap();
        closing.await.unwrap().unwrap();
        let (page, reopened) = loading.await.unwrap();

        assert!(!Arc::ptr_eq(&held, &reopened));
        assert_eq!(
            scalar(&reopened, page, "SELECT a FROM t", None).await,
            json!(1)
        );
        assert!(matches!(held.lock().await, Err(Error::Closed(_))));
    });
}

#[test]
fn a_page_gone_while_its_load_waited_holds_nothing() {
    let directory = TempDirectory::new("closing-gone-page");
    run(async {
        let databases = Arc::new(directory.databases());
        let held = databases.load("a.sqlite", None, None).await.unwrap();
        let tx = held.transaction().await.unwrap();
        let closing = {
            let (databases, id) = (databases.clone(), held.id().to_owned());
            tauri::async_runtime::spawn(async move { databases.close(&id).await })
        };
        tokio::time::sleep(A_MOMENT).await;
        let loading = {
            let databases = databases.clone();
            tauri::async_runtime::spawn(async move {
                databases.load_handle("a.sqlite", None, None, "main").await
            })
        };
        tokio::time::sleep(A_MOMENT).await;

        databases.release_owner("main").await.unwrap();
        tx.commit().await.unwrap();
        closing.await.unwrap().unwrap();

        assert!(matches!(
            loading.await.unwrap(),
            Err(Error::UnknownHandle(_))
        ));
    });
}
