# Testing an app

An app's stores and models can be tested against the real crate and a real
SQLite file, the way this library tests its own: `bun test` runs them, and every
`invoke` goes over a socket to a small mock Tauri app, the harness. The app
brings its own harness binary, which registers its migrations, and stands in for
the commands that binary does not answer.

The paths below assume the layout of [Starting an app](new-app.md), with the
library checked out beside the app:

```
7otion-tauri/                  this repository
my-app/
  bunfig.toml
  tsconfig.json
  tests/harness/preload.ts     the app's preload
  src-tauri/
    harness/Cargo.toml         the app's harness binary
    harness/main.rs
    src/migrations/mod.rs
```

Run `bun install` in `7otion-tauri/orm/api` once: the library's imports resolve
to its own packages before the preload gives it the app's.

## 1. The harness binary

`orm/backend/harness` is a library as well as the library's own binary:
`harness::run` builds the mock app with the SQLite plugin and the socket, and
serves until the test run ends. An app's binary hands it its migrations.

```toml
# src-tauri/harness/Cargo.toml
[package]
name = "my-app-harness"
version = "0.0.0"
edition = "2024"
publish = false

[[bin]]
name = "harness"
path = "main.rs"

[dependencies]
harness = { path = "../../../7otion-tauri/orm/backend/harness" }
tauri-plugin-7otion-sqlite = { path = "../../../7otion-tauri/orm/backend" }

[workspace]
```

```rust
// src-tauri/harness/main.rs
#[path = "../src/migrations/mod.rs"]
mod migrations;

fn main() {
    harness::run(
        harness::sqlite::Builder::new().migrations("app", migrations::app()),
        |app| app,
    );
}
```

`migrations::app()` is what the app passes to `.migrations(…)` in its own
`lib.rs`; the module is included by path, so the binary runs the app's
migrations as they are. The empty `[workspace]` keeps the binary out of the
app's own workspace, so it has its own `Cargo.lock` and its own `target/`. The
second argument can add to the mock app; a command of the app's whose module can
be included the same way is registered with
`|app| app.invoke_handler(harness::tauri::generate_handler![…])`.
`orm/backend/harness/examples/app.rs` is a complete one.

The binary needs no `build.rs`, `tauri.conf.json` or icon: the mock app opens no
window, and `harness::run` brings its own configuration.

```bash
cargo build --manifest-path src-tauri/harness/Cargo.toml
```

The binary lands in `src-tauri/harness/target/debug/`. Build it again after a
migration is added.

## 2. The preloads

```toml
# bunfig.toml
[test]
preload = ["../7otion-tauri/orm/api/test-kit/preload.ts", "./tests/harness/preload.ts"]
```

The library's preload runs first. Run the tests from the app's root: the
preload takes the app's packages from the directory `bun test` runs in. It:

- gives the library's code the app's `svelte` and `@tauri-apps/api`, so there is
  one Svelte runtime and one Tauri IPC. Bun resolves the library's bare imports
  to the copies in `7otion-tauri/orm/api/node_modules`, so the preload puts the
  app's module in place of every entry those copies export. A file of either
  copy that loads all the same stops the run with an error naming it, rather
  than leaving a store that never updates;
- loads `@tauri-apps/api` as it is, every module and export, over Tauri's own
  mocks: `invoke` sends a command of the SQLite plugin to the harness and any
  other to `crate.answer` when the app set one, else to the harness as well;
  `emit` reaches `listen` within the run, and so does what the crate tells of rows
  Rust writes; `getCurrentWindow()` is the window
  `main`; `convertFileSrc` gives the address the platform's webview would
  (`http://asset.localhost/…` on Windows); `isTauri()` is true;
- compiles `.svelte.ts` files with runes, as the app's Vite plugin does;
- puts a `localStorage` in place when the run has none;
- after the last test, failed or not, ends the harness and removes the folder it
  made for the run in the system's temp folder (`7otion-tauri-orm-<pid>-…`); a
  run killed before then leaves it, and the next run's harness removes it.

The app's own preload names its binary and stands in for the rest:

```ts
// tests/harness/preload.ts
import { mock } from 'bun:test';
import { resolve } from 'node:path';

import { crate } from '../../../7otion-tauri/orm/api/test-kit/crate';
import {
	fromRoot,
	replace,
} from '../../../7otion-tauri/orm/api/test-kit/preload';

crate.binary = resolve(
	import.meta.dir,
	'../../src-tauri/harness/target/debug',
	process.platform === 'win32' ? 'harness.exe' : 'harness',
);

crate.answer = (command, args) => {
	if (command === 'plugin:dialog|open') return null;
	throw new Error(`No stand-in for ${command}.`);
};

// A package the kit does not stand in for is given whole, before anything imports it.
mock.module(fromRoot('svelte-sonner'), () => ({ toast: () => '' }));

// An export of a module the kit loads is replaced, the others kept.
await replace('@tauri-apps/api/window', {
	getCurrentWindow: () => ({ isMaximized: async () => false }),
});
```

`ORM_HARNESS`, set in the environment, names the binary as well. A test can set
`crate.answer` for itself and put the shared one back after.

`crate.answer` is the place for the app's own commands and for a plugin's
(`plugin:dialog|open`), since both arrive there as `invoke` calls; its third
argument is what `invoke` was given third, the headers. A module is
replaced only for what is not a command: `mock.module(fromRoot(name), …)` gives
it whole and must run before anything imports it, since a module once loaded
takes no export it did not have; `replace(name, exports)` swaps exports a module
has and keeps the rest, for the app's code and the library's alike.
`fromRoot(name)` is the file `name` resolves to from the app's root, the one the
app's code loads.

## 3. Running

```bash
bun test --conditions browser
```

`--conditions browser` is required: Svelte's server build runs no effect, so no
store would load. `@7otion-tauri/orm` and the app's own aliases resolve through
`paths` in `tsconfig.json`, which Bun reads:

```json
"paths": {
	"@7otion-tauri/orm": ["../7otion-tauri/orm/api/src/index.ts"]
}
```

The kit is imported as source, so the app's type check reads it too. It is
checked under `strict` with `strictPropertyInitialization`,
`noUncheckedIndexedAccess`, `verbatimModuleSyntax` and `isolatedModules`
(`tsconfig.kit.json`).

## 4. Writing tests

Everything in `7otion-tauri/orm/api/test-kit/` is imported by path:

| file               | gives                                                                                                         |
| ------------------ | ------------------------------------------------------------------------------------------------------------- |
| `database.ts`      | `TestBed.use()`: a clean harness per test, and the databases a test opened closed after it                    |
| `crate.ts`         | `crate`: the harness in use, `binary`, `answer`                                                               |
| `crate-process.ts` | `CrateProcess`: one harness; `calls`, `sql` and `statements` record what reached SQLite; `direct`, `failNext` |
| `preload.ts`       | `fromRoot`, `replace`                                                                                         |
| `watch.svelte.ts`  | `Watch` (what markup would show), `State` (a piece of state), `mounted` (a component)                         |
| `rejection.ts`     | `rejection(promise)`: what a promise rejected with                                                            |
| `storage.ts`       | `storage`: the `localStorage` in use                                                                          |
| `unawaited.ts`     | `reported()`: what `Unawaited` was handed in each test, in place of an uncaught error                         |

```ts
// tests/store/shelf.test.ts
import { describe, expect, test } from 'bun:test';
import { Model } from '@7otion-tauri/orm';

import { TestBed } from '../../../7otion-tauri/orm/api/test-kit/database';
import { Item } from '../../src/lib/models';
import { ShelfStore } from '../../src/lib/store';

describe('the shelf', () => {
	const bed = TestBed.use();

	test('shows what is added', async () => {
		Model.connect(bed.database({ migrations: 'app' }));
		const shelf = ShelfStore.get();

		await Item.create({ name: 'pear' });

		expect(shelf.items.collection.pluck('name')).toEqual(['pear']);
		await Model.disconnect();
	});
});
```

One harness process serves the whole run and gives each test a directory of its
own, so files never carry over from one test to the next; a test's directory is
removed when the next test begins. `bed.crate` is that test's harness and is
read only inside a test. Disconnect the models after a test
(`await Model.disconnect()`) when the next one connects its own; a file the
harness still holds open stays until the run ends.

Bun ends the harness with a test that runs past its time limit. That test fails, and
the next one is given a new harness.

Stored values do carry over, and so does a `Store`, which lives for the whole
run: call `storage.clear()` in `beforeEach` where a store keeps values.

`bed.crate.direct(file)` is a connection of the test's own on a file the crate
has open, to set up a schema or read what was stored past the models. Its
integers are `bigint`.
`bed.crate.failNext(command, failure)` makes the next call of a command of the
SQLite plugin (`run`, `begin`, `commit`, …) fail with `failure` without reaching
SQLite. A failed `commit` or `rollback`, or a failure whose `transactionEnded`
is true, rolls the transaction back as the crate would, so the next transaction
begins at once.

A store's query, count or loaded value that fails hands the error to
`Unawaited.report`, `settled()` awaited or not
([State](state.md#when-a-load-fails)), which by default turns it into an
unhandled rejection: Bun reports that as an error between tests and fails the
run. A test that expects such a failure collects it instead:

```ts
import { reported } from '../../../7otion-tauri/orm/api/test-kit/unawaited';

describe('the shelf offline', () => {
	const bed = TestBed.use();
	const errors = reported();

	test('keeps what it showed when a load fails', async () => {
		// …
		expect(errors).toHaveLength(1);
	});
});
```

`reported()` registers its hooks where it is called, like `TestBed.use()`: the
list is emptied before each test, and `Unawaited.report` is put back after it.

The library's own tests, under `test/`, use the same kit; `test/kit/app.test.ts`
runs one with the example binary.
