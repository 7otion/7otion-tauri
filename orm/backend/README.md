# tauri-plugin-7otion-sqlite

The Rust side of `@7otion-tauri/orm`: a Tauri plugin that owns the SQLite
connections and runs migrations. The ORM calls its commands directly, so there
is no separate JavaScript package.

## Install

Not on crates.io yet. Depend on it by path, from the same checkout as the ORM:

```toml
tauri-plugin-7otion-sqlite = { path = "../../7otion-tauri/orm/backend" }
```

```rust
tauri::Builder::default().plugin(tauri_plugin_7otion_sqlite::init())
```

Add `"7otion-sqlite:default"` to your capability's permissions. Requires Rust
1.88+ and Tauri 2.11+.

## Connections

Each database file gets one writer connection and a pool of read-only
connections, in WAL mode.

- Reads outside a transaction go to a reader and never wait for writes.
- Writes outside a transaction take the writer for one statement.
- A transaction holds the writer from `begin` to `commit` or `rollback`.
- Waiting for the writer times out after 10 seconds with the code `busy`.

Relative paths resolve against the app data directory. Loading the same file
twice shares its connections. Handles left open by a reloaded page or a closed
window are closed and their transactions rolled back. Closing the last one waits
up to a second for the reads under way and for whoever still holds the writer, then
moves the `-wal` file's contents into the file, so it can be copied or replaced. A
load of the same file waits for that; other files do not. A handle belongs to the webview
that loaded it, or to the client named in an `x-7otion-client` header, which the
IPC plugin sets for each browser connection; a client's handles are released
when the event `7otion-ipc://client-closed` names it.

Default pragmas: `journal_mode = WAL`, `foreign_keys = ON`,
`synchronous = NORMAL`, `temp_store = MEMORY`, `busy_timeout = 5000`,
`cache_size = -65536`, which is 64 MB for each connection. `load` takes a
`DatabaseConfig` that changes them with `pragma(name, value)`, the wait for the
writer with `writer_wait(duration)`, and the number of readers, 4, with
`readers(count)`. An open file refuses a load with another config.

## Values and errors

Values are `null`, booleans, numbers, strings and `{ "blob": "<base64>" }`.
Integers beyond 2^53 are rejected rather than rounded.

Failed commands reject with `{ code, message, transactionEnded }`, and with a
`position` where a statement that failed left the file's history.

## Using it from Rust

```rust
use tauri_plugin_7otion_sqlite::SqliteExt;

let db = app.sqlite().load("app.sqlite", None, None).await?;
let mut writer = db.lock().await?;
sqlx::query("DELETE FROM sessions").execute(&mut *writer).await?;
```

`lock()` takes the writer, so JavaScript writes wait until the guard is dropped.
Keep it short. The app needs sqlx itself for it, in the plugin's version:

```toml
sqlx = { version = "0.8", default-features = false, features = ["sqlite", "runtime-tokio"] }
```

The open pages are told which rows Rust wrote, through `lock()`, a model or a
transaction, once it lets the writer go: their models and live queries show them
by themselves. That covers the tables the file had when it was opened, and needs
`core:event:default`, part of `core:default`, in the page's capability. A page
that opens while Rust is writing is not told of that write: emit an event once an
import at startup is done, for the page to read again. A transaction still open when
a `lock()` guard drops is rolled back.

Change tables in migrations: `ALTER TABLE … DROP COLUMN` fails on an open file.

`db.back_up("copy.sqlite").await?` writes the database as it stands to a new
file through SQLite's `VACUUM INTO`, on a reader, so writes go on meanwhile. A
relative path here is relative to the process's working directory.

If Rust opens a file that JavaScript also uses, pass the same migration set name
on both sides. Call `app.sqlite().release(db.id())` when Rust is done with it:
Rust holds a file once however often it loads it, so one `release` lets go.
`close(db.id())` closes it outright, ending JavaScript's handles too.

### Models

A typed row for Rust, for the tables the migrations made. It has no relations,
events or drafts; those are the JavaScript side's.

```rust
use tauri_plugin_7otion_sqlite::model::{Json, UnixMs};
use tauri_plugin_7otion_sqlite::{Database, Result, model, text_enum, values};

text_enum! {
    #[derive(Clone, Copy, Debug)]
    pub enum SaveKind {
        Manual = "manual",
        Auto = "auto",
    }
}

model! {
    #[derive(Clone, Debug)]
    pub Save in "saves" {
        id: i64 = primary,
        slot: Option<i64>,
        kind: SaveKind,
        tags: Json<Vec<String>>,
        created_at: UnixMs,
        updated_at: UnixMs,
    }
}

pub async fn autosave(db: &Database, tags: Vec<String>) -> Result<Save> {
    let tx = db.transaction().await?;
    let save = Save::create(
        &tx,
        values! { kind: SaveKind::Auto, tags: Json(tags) },
    )
    .await?;
    let old = Save::query()
        .where_eq("kind", SaveKind::Auto)
        .order_by_desc("id")
        .offset(10)
        .all(&tx)
        .await?;
    Save::delete_many(&tx, &old).await?;
    tx.commit().await?;
    Ok(save)
}
```

Fields are `i64`, `i32`, `f64`, `bool`, `String`, `Vec<u8>`, `Option<T>`,
`Json<T>`, `Uuid`, a date, a `text_enum!`, or a type that implements `Field`. A
column named by a keyword is written `r#ref`.

Each way a migration stores a date has its type in `model`, which holds what the
column does and gives the time of now with `now()`:

| migration               | field      | holds                     |
| ----------------------- | ---------- | ------------------------- |
| `DateStorage::Iso`      | `Iso`      | a `time` `OffsetDateTime` |
| `DateStorage::Datetime` | `Datetime` | a `time` `OffsetDateTime` |
| `DateStorage::Unix`     | `Unix`     | seconds, an `i64`         |
| `DateStorage::UnixMs`   | `UnixMs`   | milliseconds, an `i64`    |

| call                                                | does                                         |
| --------------------------------------------------- | -------------------------------------------- |
| `Save::find(db, id)`                                | the row, or `None`                           |
| `Save::create(db, values)`                          | inserts, and answers the row as stored       |
| `Save::create_many(db, rows)`                       | the same for each, in one transaction        |
| `Save::update_or_create(db, find, set)`             | one transaction for the lookup and the write |
| `save.update(db, values)`                           | answers the new row; `RowGone` without one   |
| `save.delete(db)`, `Save::delete_many(db, &saves)`  | deletes                                      |
| `Save::query()` … `.all(db)`, `.first(db)`          | the rows every condition matches             |
| … `.count(db)`                                      | all that match, whatever the limit or offset |
| … `.delete(db)`                                     | refused with a limit or an offset            |

Conditions are `where_eq`, `where_ne`, `where_lt`, `where_gt`, `where_in`,
`where_null` and `where_not_null`; `where_eq` with `None` asks `IS NULL`, while a
`None` in `where_in` matches no row.

`db` is the `&Database`, where a read takes a reader and a write the writer, or
`&tx`. A transaction holds the writer until `commit` or `rollback`, and dropping
it rolls back. While it is open, a write through the database waits for it and
fails as `busy`.

- `created_at` and `updated_at` are filled where the model gives them a date type,
  as that type stores it. Of any other type they are the caller's to pass.
- A primary key that is a `Uuid`, `model::Uuid`, is made for a new row unless it is
  passed.
- A `create` or `update` whose row the model's fields cannot hold fails, and leaves the
  table as it was.
- Deleting a row that others reference fails: `onDelete` is JavaScript's.
- An integer beyond 2^53 is stored, but JavaScript cannot read it.

## Migrations

A migration is a struct describing the change. The plugin generates the SQL,
runs pending migrations when a file opens, and never runs one twice.

```rust
use tauri_plugin_7otion_sqlite::migrate::{DateStorage, Migration, Schema};

pub struct CreateCharacters;

impl Migration for CreateCharacters {
    const NAME: &'static str = "create_characters";

    fn up(schema: &mut Schema) {
        schema.create("characters", |table| {
            table.id();
            table.text("name").unique();
            table.boolean("is_player").default(false);
            table.json("settings").nullable();
            table.integer("group_id").nullable().references("groups");
            table.date("created_at", DateStorage::Unix).default_now();
        });
    }
}
```

Register a set under a name:

```rust
use tauri_plugin_7otion_sqlite::migrations;

tauri::Builder::default().plugin(
    tauri_plugin_7otion_sqlite::Builder::new()
        .migrations("project", migrations![CreateGroups, CreateCharacters])
        .build(),
)
```

and open a file with it: `new Database({ path, migrations: 'project' })` from
JavaScript, or `app.sqlite().load(path, Some("project"), None)` from Rust.

Tables are `STRICT`, every table needs a primary key, and columns are required
unless `nullable()`.

A reference says nothing about deletes. What happens to `characters.group_id`
when its group is deleted is the model's call: `onDelete` on the `belongsTo`
that follows it, which the JavaScript side checks every reference has.

### Altering tables

```rust
schema.alter("characters", |table| {
    table.text("speaker_color").nullable();
    table.rename("name", "display_name");
    table.change("group_id").required();
    table.drop("legacy_flag");
    table.index(&["display_name", "is_player"]);
});
schema.rename("groups", "factions");
schema.drop("scratch");
schema.execute("UPDATE characters SET speaker_color = '#ffffff' WHERE is_player = 1");
```

Changes SQLite can't do in place are done by rebuilding the table.

To add a required column to a table that already has rows, add it as nullable,
fill it with `execute`, then `change` it to `required()`.

### Ids given once

```rust
schema.create("jobs", |table| {
    table.id().never_reused();
});
```

SQLite gives the id of a deleted row to the next new one when it was the
highest. `never_reused()` makes the key `AUTOINCREMENT`, so an id that is kept
outside the database never comes to mean another row. It is set when the table is
created. The schema check does not look for it.

### Ids that are UUIDs

```rust
schema.create("lines", |table| {
    table.uuid_id();
    table.uuid("scene_id").references("scenes");
});
```

The database makes none, so `INSERT`s of your own have to give one, and it refuses
text that is not one in small letters. [The model](../api/docs/models.md#uuids)
makes them, on either side.

### Text whatever its case

```rust
schema.create("files", |table| {
    table.id();
    table.text("address").nocase().unique();
});
```

`nocase()` makes the column `COLLATE NOCASE`: `=`, `IN`, sorting, its indexes
and its uniqueness take `A` and `a` as one, for A-Z only. Its model marks the
column [`nocase()`](../api/docs/models.md#columns) too. It is set when the column
is added; `change` cannot give it. The schema check does not compare collations.

### Recorded tables

```rust
schema.create("scenes", |table| {
    table.id();
    table.text("title");
    table.recorded();
});
```

`recorded()` keeps every change to the table's rows in the file, for JavaScript's
[history](../api/docs/history.md) to undo, whoever makes it: a model, raw SQL or
Rust. What is written between taking the writer and letting it go is one step: one
transaction, or one statement outside any.

- `schema.alter` takes it too, for a table that exists already; its history begins
  there. It cannot be taken back.
- Its integer key becomes `never_reused()`, since a row brought back has its old id.
- Triggers do the recording, and the schema check refuses a file whose own were
  changed. The connection has `recursive_triggers` on, so a `REPLACE` is recorded
  whole.
- `db.clear_history()` forgets every step, so there is nothing to undo or redo, and
  leaves the tables as they are. `tx.clear_history()` forgets what the transaction wrote
  before as well, once it commits.
- Names beginning with `_history_`, `_written_` and `_translation_` are the crate's.

### Translated columns

```rust
schema.create("projects", |table| {
    table.id();
    table.text("title").nocase().unique().translated();
    table.text("about").translated();
    table.recorded();
});
```

`translated()` marks a text column whose text the app has in several languages. The
column itself holds the text in the main language, and is read and written as any
other. The crate keeps the rest beside the table:

| name                                | holds                                                                               |
| ----------------------------------- | ----------------------------------------------------------------------------------- |
| `_translation_languages`            | the file's languages, in the order they were added                                  |
| `_translation_texts_projects$title` | the translations of one column                                                      |
| `_translation_shown_projects`       | the texts to show that an index holds, with the other columns of that index         |
| `_translation_versions_projects`    | a view: every row in each language but the main one                                 |

- The tables, their triggers and the view are the crate's own. A migration cannot
  change them, and the schema check refuses a file in which they were changed.
- A column that is `unique()` is unique within each language, and a `nocase()` one is
  `nocase()` in all of them.
- An index over a translated column and others, as `table.index(&["chapter_id", "title"])`,
  serves every language. With `table.unique`, no two rows of one chapter have the same
  title in the main language, nor the same translation in another. A missing translation
  clashes with nothing, though the row shows its base text.
- A translation goes with its row and with its language, whoever deletes them. The
  connection has `recursive_triggers` on, so a `REPLACE` takes it too.
- The main language is the `mainLanguage` JavaScript's
  [`load`](../api/docs/translations.md) names. A file that has one keeps it, a file that
  translates nothing ignores it, and giving it is no step. `app.sqlite().load` names
  none, so a file only Rust has opened has no main language yet.
  JavaScript's `languages.changeMain` makes another one the main language.
- A language keeps its place in the order: one that undo brings back is where it was.
- The translations of a recorded table are recorded, and the languages are once a
  recorded table is translated. The shown texts never are.
- A file with a translated table has the history's tables even where no table is
  recorded. It keeps no history then.
- Only a `text()` column can be translated. One that is generated, in the primary key
  or a reference cannot. The name of the table and of each of its columns holds no `$`.

```rust
schema.alter("projects", |table| {
    table.change("path").translated();
    table.change("about").not_translated();
    table.rename("title", "name");
});
```

`alter` marks a column that exists, which has no translation yet, and takes the mark
back, which deletes the column's translations.

- Translations follow their column and their table through `rename`, and every other
  alteration leaves them as they are. They go with a column or a table that is dropped.
- An index given to a translated column, or taken from it, does the same to its shown
  text, and `unique()` to the rule within each language. A migration that makes a column
  unique fails where two of its translations in one language are the same.
- `recorded()` on a translated table records its translations from there. The languages
  are recorded while a recorded table is translated. They stay in the file when no table
  is translated any more, without what the history held of them.
- `execute` between two alterations meets the triggers, so what it writes is shown and
  the translations of a row it deletes go.
- `convert_history` meets the rows of the app's table, not their translations. So undo
  stops, with it too, at a migration that deletes a recorded row with translations or
  gives a recorded table's key a type that may refuse an older value.

### Migrating recorded tables

What the file's history holds follows `rename`, `drop` and new columns by itself. A
migration whose `execute` changes rows of a recorded table, that gives a column
another type, that makes a generated column an ordinary one, or that requires a
column old rows have no value for, is as far back as undo then goes.
`convert_history` takes it past:

```rust
schema.alter("people", |table| {
    table.text("first").nullable();
    table.text("last").nullable();
});
schema.execute("UPDATE people SET first = …, last = …");
schema.convert_history("people", |row| {
    if let Some(name) = row.get::<String>("name") {
        let (first, last) = name.split_once(' ').unwrap_or((name.as_str(), ""));
        row.set("first", first);
        row.set("last", last);
    }
});
schema.alter("people", |table| table.drop("name"));
```

It meets each row a step changed, as it was before and after: with every column
where the step created or deleted the row, else with the key and the columns that
changed. Convert before the old column is dropped, which drops it from the history
as well.

### Generated columns

```rust
schema.create("entries", |table| {
    table.id();
    table.integer("size");
    table.text("item_key").generated("'e' || id");
    table.integer("doubled").generated_stored("size * 2");
    table.index(&["item_key"]);
});
```

SQLite computes the value; a write cannot set it. A generated column is indexed
like any other, so an index on an expression is an index on a generated column.
`generated` is computed when read and can be added to a table in place;
`generated_stored` is computed when written, and adding one rebuilds the table.
`table.change("doubled").generated("size * 3")` changes the expression and
`not_generated()` makes it an ordinary column. A generated column has no
default, references nothing and is not part of the primary key. After renaming
a column an expression names, declare the expression again with `change`.

### Views

```rust
schema.view("library_items", "SELECT id, title FROM entries");
schema.drop_view("library_items");
```

`view` makes the view, or replaces the one of that name. A migration that
alters, renames or drops a table drops every view first and makes them again
after, so a rebuild never meets a view. A view whose `SELECT` names something
the migration removed must be declared again in that migration: the views are
read before the migration commits, and one that cannot be read rolls it back.
`execute` in such a migration runs while the views are dropped.

### On open

- Pending migrations run in a single transaction; if one fails, nothing is
  applied.
- A file with migrations the app doesn't know about, that was changed by hand,
  or that is another app's, is refused, and no migration is applied to it.
- Invalid migrations (e.g. a foreign key to a missing table) panic at startup.

## Encryption

```toml
tauri-plugin-7otion-sqlite = { path = "…", features = ["encryption"] }
```

Builds SQLCipher instead of SQLite. On Windows, set `OPENSSL_DIR`, or use the
`encryption-vendored-openssl` feature (needs Perl and NASM).

```rust
use tauri_plugin_7otion_sqlite::{DatabaseConfig, SqliteExt};

app.sqlite().load("app.sqlite", None, Some(DatabaseConfig::new().key(key))).await?;
```

Load it before JavaScript's first statement. `new Database({ path })` then shares
the connections and needs no `key`.

`key` takes a passphrase, or a raw key of 256 bits as `x'<64 hexadecimal
digits>'`, which SQLCipher does not stretch. It is held as a `Key`, wiped from
memory when the database's last `Arc` drops, and handed to SQLCipher itself, not
as a `PRAGMA`, whose text would leave copies.

A wrong key, a damaged first page and a file that is no database are one error,
SQLite's code 26. sqlx logs none of an encrypted database's statements; the
plugin's own `tracing` events at the debug level carry their text, without the
params.

An OpenSSL built as a static library needs `user32` and `advapi32` on Windows,
which the crate links.

## License

MIT
