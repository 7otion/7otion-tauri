use std::collections::HashMap;
use std::future::Future;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use super::{Datetime, Executor, Field, Iso, Json, OffsetDateTime, SqlValue, Unix, UnixMs, Uuid};
use crate::{Databases, Error};

struct TempDirectory(PathBuf);

impl TempDirectory {
    fn new(name: &str) -> Self {
        let path = std::env::temp_dir().join(format!(
            "tauri-plugin-7otion-sqlite-model-{}-{name}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).unwrap();
        Self(path)
    }

    fn databases(&self) -> Databases {
        Databases::new(Some(self.0.clone()), HashMap::new())
    }
}

impl Drop for TempDirectory {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn run<F: Future>(future: F) -> F::Output {
    tauri::async_runtime::block_on(future)
}

crate::text_enum! {
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    pub enum SaveKind {
        Manual = "manual",
        Quick = "quick",
        Auto = "auto",
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Snapshot {
    variables: Vec<String>,
}

crate::model! {
    #[derive(Clone, Debug)]
    Save in "saves" {
        id: i64 = primary,
        slot: Option<i64>,
        kind: SaveKind,
        tick: i64,
        snapshot: Json<Snapshot>,
        created_at: UnixMs,
        updated_at: UnixMs,
    }
}

crate::model! {
    Variable in "variables" {
        r#ref: String = primary,
        value: Option<Json<serde_json::Value>>,
    }
}

// Its value is required, which the column does not say.
crate::model! {
    #[derive(Debug)]
    SetVariable in "variables" {
        r#ref: String = primary,
        value: String,
    }
}

crate::model! {
    #[derive(Debug)]
    Notebook in "notebooks" {
        id: Uuid = primary,
        title: String,
    }
}

crate::model! {
    Letter in "dated" {
        id: i64 = primary,
        created_at: Iso,
        updated_at: Datetime,
    }
}

crate::model! {
    Visit in "dated" {
        id: i64 = primary,
        created_at: Unix,
        updated_at: Option<UnixMs>,
    }
}

crate::model! {
    #[derive(Debug)]
    Undated in "dated" {
        id: i64 = primary,
        created_at: i64,
    }
}

const SCHEMA: &str = "CREATE TABLE saves (id INTEGER PRIMARY KEY, slot INTEGER, kind TEXT NOT NULL, \
    tick INTEGER NOT NULL, snapshot TEXT NOT NULL, created_at INTEGER NOT NULL, \
    updated_at INTEGER NOT NULL); CREATE TABLE variables (ref TEXT PRIMARY KEY, value TEXT); \
    CREATE TABLE notebooks (id TEXT PRIMARY KEY NOT NULL, title TEXT NOT NULL); \
    CREATE TABLE dated (id INTEGER PRIMARY KEY, created_at ANY NOT NULL, updated_at ANY)";

async fn database(directory: &TempDirectory) -> std::sync::Arc<crate::Database> {
    let database = directory
        .databases()
        .load("game.sqlite", None, None)
        .await
        .unwrap();
    let mut writer = database.lock().await.unwrap();
    sqlx::raw_sql(SCHEMA).execute(&mut *writer).await.unwrap();
    drop(writer);
    database
}

fn snapshot(name: &str) -> Json<Snapshot> {
    Json(Snapshot {
        variables: vec![name.to_owned()],
    })
}

#[test]
fn creates_reads_and_stamps_a_model() {
    let directory = TempDirectory::new("create");
    run(async {
        let db = database(&directory).await;
        let save = Save::create(
            &*db,
            crate::values! { slot: Some(1_i64), kind: SaveKind::Manual, tick: 48_i64, snapshot: snapshot("a") },
        )
        .await
        .unwrap();
        assert_eq!(save.slot, Some(1));
        assert_eq!(save.kind, SaveKind::Manual);
        assert_eq!(*save.snapshot, *snapshot("a"));
        assert!(save.created_at.0 > 0);
        assert_eq!(save.created_at, save.updated_at);

        let found = Save::find(&*db, save.id).await.unwrap().unwrap();
        assert_eq!(found.tick, 48);
    });
}

#[test]
fn a_date_is_stored_and_read_as_its_column_holds_it() {
    let at = OffsetDateTime::from_unix_timestamp_nanos(1_772_600_767_890_123_456).unwrap();
    let whole = OffsetDateTime::from_unix_timestamp(1_772_600_767).unwrap();
    let text = |text: &str| SqlValue::Text(text.to_owned());

    assert_eq!(
        UnixMs::from(at).to_sql(),
        SqlValue::Integer(1_772_600_767_890)
    );
    assert_eq!(Unix::from(at).to_sql(), SqlValue::Integer(1_772_600_767));
    assert_eq!(Iso::from(at).to_sql(), text("2026-03-04T05:06:07.890Z"));
    assert_eq!(Iso::from(whole).to_sql(), text("2026-03-04T05:06:07.000Z"));
    assert_eq!(Datetime::from(at).to_sql(), text("2026-03-04 05:06:07.890"));
    assert_eq!(Datetime::from(whole).to_sql(), text("2026-03-04 05:06:07"));

    assert_eq!(Iso::from_sql(Iso::from(at).to_sql()), Ok(Iso::from(at)));
    assert_eq!(
        Iso::from_sql(text("2026-03-04T08:06:07+03:00")),
        Ok(Iso(whole))
    );
    assert_eq!(
        Datetime::from_sql(Datetime::from(at).to_sql()),
        Ok(Datetime::from(at))
    );
    for wrong in ["", "1772600767890", "2026-03-04", "2026-03-04T05:06:07Z"] {
        assert!(Datetime::from_sql(text(wrong)).is_err());
    }
    assert!(Iso::from_sql(text("1772600767890")).is_err());
    assert_eq!(
        serde_json::to_value((Iso(at), Datetime(whole), Unix(1), UnixMs(2))).unwrap(),
        serde_json::json!(["2026-03-04T05:06:07.890Z", "2026-03-04 05:06:07", 1, 2])
    );
}

#[test]
fn stamps_are_written_as_the_date_type_of_their_field_and_only_there() {
    let directory = TempDirectory::new("stamps");
    run(async {
        let db = database(&directory).await;
        let letter = Letter::create(&*db, Vec::new()).await.unwrap();
        assert_eq!(letter.created_at.0, letter.updated_at.0);
        let visit = Visit::create(&*db, Vec::new()).await.unwrap();
        let updated_at = visit.updated_at.unwrap();
        assert_eq!(visit.created_at.0, updated_at.0 / 1000);

        let undated = Undated::create(&*db, Vec::new()).await.unwrap_err();
        assert_eq!(undated.code(), crate::Code::NotNull);
        let given = Undated::create(&*db, crate::values! { created_at: 5_i64 });
        assert_eq!(given.await.unwrap().created_at, 5);
    });
}

#[test]
fn a_uuid_key_is_made_for_a_new_row_unless_it_is_given() {
    let directory = TempDirectory::new("uuid");
    run(async {
        let db = database(&directory).await;
        let rows = ["a", "b", "c"].map(|title| crate::values! { title: title });
        let made = Notebook::create_many(&*db, rows.into()).await.unwrap();
        assert!(made.is_sorted_by(|one, next| one.id < next.id));
        let found = Notebook::find(&*db, made[1].id).await.unwrap().unwrap();
        assert_eq!(found.title, "b");

        let id = Uuid::now_v7();
        let given = Notebook::update_or_create(
            &*db,
            crate::values! { id: id },
            crate::values! { title: "d" },
        );
        assert_eq!(given.await.unwrap().id, id);

        let capitals = id.to_string().to_uppercase();
        db.execute(
            &format!("INSERT INTO notebooks VALUES ('{capitals}', 'e')"),
            Vec::new(),
        )
        .await
        .unwrap();
        let read = Notebook::query().all(&*db).await;
        assert!(matches!(read, Err(Error::FieldType { .. })));
    });
}

#[test]
fn queries_keep_the_newest_autosaves_and_delete_the_rest() {
    let directory = TempDirectory::new("query");
    run(async {
        let db = database(&directory).await;
        for minute in 0..13_i64 {
            Save::create(
                &*db,
                crate::values! {
                    slot: None::<i64>,
                    kind: SaveKind::Auto,
                    tick: minute,
                    snapshot: snapshot("auto"),
                    updated_at: UnixMs(minute),
                },
            )
            .await
            .unwrap();
        }
        Save::create(
            &*db,
            crate::values! { slot: Some(1_i64), kind: SaveKind::Manual, tick: 0_i64, snapshot: snapshot("manual") },
        )
        .await
        .unwrap();

        let expired = Save::query()
            .where_eq("kind", "auto")
            .order_by_desc("updated_at")
            .offset(10)
            .all(&*db)
            .await
            .unwrap();
        assert_eq!(
            expired.iter().map(|save| save.tick).collect::<Vec<_>>(),
            [2, 1, 0]
        );
        assert_eq!(Save::delete_many(&*db, &expired).await.unwrap(), 3);

        assert_eq!(
            Save::query()
                .where_eq("kind", "auto")
                .count(&*db)
                .await
                .unwrap(),
            10
        );
        assert_eq!(Save::query().count(&*db).await.unwrap(), 11);
        assert_eq!(
            Save::query()
                .where_in("kind", ["manual", "quick"])
                .count(&*db)
                .await
                .unwrap(),
            1
        );
    });
}

#[test]
fn updates_and_deletes_a_model() {
    let directory = TempDirectory::new("update");
    run(async {
        let db = database(&directory).await;
        let save = Save::create(
            &*db,
            crate::values! {
                slot: None::<i64>,
                kind: SaveKind::Quick,
                tick: 1_i64,
                snapshot: snapshot("a"),
                updated_at: UnixMs(5),
            },
        )
        .await
        .unwrap();
        let updated = save
            .update(
                &*db,
                crate::values! { tick: 9_i64, snapshot: snapshot("b") },
            )
            .await
            .unwrap();
        assert_eq!(updated.tick, 9);
        assert_eq!(*updated.snapshot, *snapshot("b"));
        assert!(updated.updated_at > UnixMs(5));

        updated.delete(&*db).await.unwrap();
        assert!(Save::find(&*db, save.id).await.unwrap().is_none());
        assert!(matches!(
            save.update(&*db, crate::values! { tick: 2_i64 }).await,
            Err(Error::RowGone { table: "saves" })
        ));
    });
}

#[test]
fn a_raw_identifier_names_its_column() {
    let directory = TempDirectory::new("raw");
    run(async {
        let db = database(&directory).await;
        Variable::update_or_create(
            &*db,
            crate::values! { r#ref: "clock.tick" },
            crate::values! { value: Some(Json(serde_json::json!(48))) },
        )
        .await
        .unwrap();
        let variable = Variable::update_or_create(
            &*db,
            crate::values! { r#ref: "clock.tick" },
            crate::values! { value: Some(Json(serde_json::json!(49))) },
        )
        .await
        .unwrap();
        assert_eq!(variable.r#ref, "clock.tick");
        assert_eq!(
            variable.value.map(|value| value.0),
            Some(serde_json::json!(49))
        );
        assert_eq!(Variable::query().count(&*db).await.unwrap(), 1);
    });
}

#[test]
fn a_transaction_commits_or_rolls_back() {
    let directory = TempDirectory::new("transaction");
    run(async {
        let db = database(&directory).await;
        let tx = db.transaction().await.unwrap();
        Variable::create(&tx, crate::values! { r#ref: "a", value: None::<Json<i64>> })
            .await
            .unwrap();
        tx.rollback().await.unwrap();
        assert_eq!(Variable::query().count(&*db).await.unwrap(), 0);

        let tx = db.transaction().await.unwrap();
        Variable::query().delete(&tx).await.unwrap();
        Variable::create_many(
            &tx,
            vec![
                crate::values! { r#ref: "a", value: None::<Json<i64>> },
                crate::values! { r#ref: "b", value: Some(Json(2_i64)) },
            ],
        )
        .await
        .unwrap();
        tx.commit().await.unwrap();
        assert_eq!(Variable::query().count(&*db).await.unwrap(), 2);
    });
}

#[test]
fn many_rows_are_created_together_or_not_at_all() {
    let directory = TempDirectory::new("together");
    run(async {
        let db = database(&directory).await;

        let refused = Variable::create_many(
            &*db,
            vec![
                crate::values! { r#ref: "a" },
                crate::values! { r#ref: "b" },
                crate::values! { r#ref: "a" },
            ],
        )
        .await;

        assert!(refused.is_err());
        assert_eq!(Variable::query().count(&*db).await.unwrap(), 0);
    });
}

#[test]
fn a_transaction_sqlite_rolled_back_takes_no_more_writes() {
    let directory = TempDirectory::new("ended");
    run(async {
        let db = database(&directory).await;
        Variable::create(&*db, crate::values! { r#ref: "kept" })
            .await
            .unwrap();
        db.execute(
            "CREATE TRIGGER keep BEFORE DELETE ON variables \
             BEGIN SELECT RAISE(ROLLBACK, 'kept'); END",
            Vec::new(),
        )
        .await
        .unwrap();

        let tx = db.transaction().await.unwrap();
        Variable::create(&tx, crate::values! { r#ref: "before" })
            .await
            .unwrap();
        assert!(Variable::query().delete(&tx).await.is_err());
        let after = Variable::create(&tx, crate::values! { r#ref: "after" }).await;

        assert!(matches!(after, Err(Error::TransactionEnded)));
        assert!(matches!(tx.commit().await, Err(Error::TransactionEnded)));
        let variables = Variable::query().all(&*db).await.unwrap();
        assert_eq!(variables.len(), 1);
        assert_eq!(variables[0].r#ref, "kept");
    });
}

#[test]
fn a_write_whose_row_the_model_cannot_hold_is_taken_back() {
    let directory = TempDirectory::new("taken-back");
    run(async {
        let db = database(&directory).await;
        let created = SetVariable::create(&*db, crate::values! { r#ref: "a" }).await;
        assert!(matches!(created, Err(Error::FieldType { .. })));
        assert_eq!(Variable::query().count(&*db).await.unwrap(), 0);

        let tx = db.transaction().await.unwrap();
        let variable = SetVariable::create(&tx, crate::values! { r#ref: "b", value: "1" })
            .await
            .unwrap();
        let updated = variable
            .update(&tx, crate::values! { value: None::<String> })
            .await;
        assert!(matches!(updated, Err(Error::FieldType { .. })));
        let created = SetVariable::create(&tx, crate::values! { r#ref: "c" }).await;
        assert!(matches!(created, Err(Error::FieldType { .. })));
        tx.commit().await.unwrap();

        let variables = SetVariable::query().all(&*db).await.unwrap();
        assert_eq!(variables.len(), 1);
        assert_eq!(variables[0].value, "1");
    });
}

#[test]
fn a_list_longer_than_sqlite_takes_params_is_one_statement() {
    const EXTREMES: [&str; 5] = ["it's \"x\"", "\u{0}", "a\u{0}b", "\u{1f600}\\", ""];

    let directory = TempDirectory::new("long-list");
    run(async {
        let db = database(&directory).await;
        db.execute(
            "WITH RECURSIVE numbers (number) AS ( \
                 SELECT 1 UNION ALL SELECT number + 1 FROM numbers WHERE number < 40000) \
             INSERT INTO variables (ref) SELECT 'v' || number FROM numbers",
            Vec::new(),
        )
        .await
        .unwrap();
        for extreme in EXTREMES {
            Variable::create(&*db, crate::values! { r#ref: extreme })
                .await
                .unwrap();
        }
        db.execute(
            "INSERT INTO saves VALUES (9223372036854775807, NULL, 'auto', 0, '{}', 0, 0)",
            Vec::new(),
        )
        .await
        .unwrap();

        let ids = (0..40_000).chain([i64::MAX]);
        let saves = Save::query().where_in("id", ids).count(&*db).await.unwrap();
        assert_eq!(saves, 1);
        let refs = std::iter::repeat_n("other", 2000).chain(EXTREMES);
        let found = Variable::query().where_in("ref", refs).count(&*db).await;
        assert_eq!(found.unwrap(), 5);
        let all = Variable::query().all(&*db).await.unwrap();
        assert_eq!(Variable::delete_many(&*db, &all).await.unwrap(), 40_005);
    });
}

#[test]
fn an_unknown_column_is_refused() {
    let directory = TempDirectory::new("unknown");
    run(async {
        let db = database(&directory).await;
        assert!(matches!(
            Save::query().where_eq("nope", 1_i64).all(&*db).await,
            Err(Error::UnknownColumn { table: "saves", .. })
        ));
    });
}
