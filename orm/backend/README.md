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
up to a second for the reads under way, then moves the `-wal` file's contents into the file, so
it can be copied or replaced. A handle belongs to the webview that
loaded it, or to the client named in an `x-7otion-client` header, which the
IPC plugin sets for each browser connection; a client's handles are released
when the event `7otion-ipc://client-closed` names it.

Default pragmas: `journal_mode = WAL`, `foreign_keys = ON`,
`synchronous = NORMAL`, `temp_store = MEMORY`, `busy_timeout = 5000`.

## Values and errors

Values are `null`, booleans, numbers, strings and `{ "blob": "<base64>" }`.
Integers beyond 2^53 are rejected rather than rounded.

Failed commands reject with `{ code, message, transactionEnded }`.

## Using it from Rust

```rust
use tauri_plugin_7otion_sqlite::SqliteExt;

let db = app.sqlite().load("app.sqlite", None, None).await?;
let mut writer = db.lock().await?;
sqlx::query("DELETE FROM sessions").execute(&mut *writer).await?;
```

`lock()` takes the writer, so JavaScript writes wait until the guard is dropped.
Keep it short.

`db.back_up("copy.sqlite").await?` writes the database as it stands to a new
file through SQLite's `VACUUM INTO`, on a reader, so writes go on meanwhile. A
relative path here is relative to the process's working directory.

If Rust opens a file that JavaScript also uses, pass the same migration set name
on both sides. Call `app.sqlite().release(db.id())` when Rust is done with it.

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
outside the database never comes to mean another row. The schema check does
not look for it.

### Text whatever its case

```rust
schema.create("files", |table| {
    table.id();
    table.text("address").nocase().unique();
});
```

`nocase()` makes the column `COLLATE NOCASE`: `=`, `IN`, sorting, its indexes
and its uniqueness take `A` and `a` as one, for A-Z only. Its model marks the
column [`nocase()`](../api/docs/models.md#columns) too. The schema check does
not compare collations.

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

`key` takes a passphrase, or a raw key of 256 bits as `x'<64 hexadecimal
digits>'`, which SQLCipher does not stretch. It is held as a `Key`, wiped from
memory when the database's last `Arc` drops, and handed to SQLCipher itself, not
as a `PRAGMA`, whose text would leave copies.

A wrong key, a damaged first page and a file that is no database are one error,
SQLite's code 26. sqlx logs none of an encrypted database's statements.

An OpenSSL built as a static library needs `user32` and `advapi32` on Windows,
which the crate links.

## License

MIT
