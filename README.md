# 7otion-tauri

Libraries for building Tauri desktop apps with Svelte and SQLite.

## orm

An Active Record ORM and state library. Models are typed from a single
declaration, stay in sync across the app, and are reactive in Svelte without
any manual refetching.

```ts
const posts = await Post.query()
	.where('published', true)
	.with('author')
	.orderBy('created_at', 'desc')
	.get();
```

It comes in two parts that are used together:

- [`orm/api`](orm/api): the TypeScript package (`@7otion-tauri/orm`)
- [`orm/backend`](orm/backend): the Rust Tauri plugin that manages SQLite
  connections and migrations

See [Starting an app](orm/api/docs/new-app.md) to set it up.

## ipc

Tauri's IPC over a localhost WebSocket while developing, so the app's frontend
runs in an ordinary browser at the Vite URL against the real backend. Dev only;
nothing of it ships.

- [`ipc/backend`](ipc/backend): the Rust Tauri plugin that listens and feeds
  each message to the app's invoke handler
- [`ipc/shim`](ipc/shim): the Vite plugin that installs
  `window.__TAURI_INTERNALS__` in the browser (`@7otion-tauri/ipc`)

## bindings

TypeScript for an app's commands, the types they carry and its events, read
from its Rust source without annotations. It runs from the app's `build.rs`,
writes one file per module and the `generate_handler!` list, and stops the
build with the file and line of anything it cannot translate.

- [`bindings/backend`](bindings/backend): the Rust crate
  (`tauri-7otion-bindings`), the generator behind the feature `generate`, the
  typed `Event<T>` behind `event` and raw bytes with a typed value,
  `WithBytes<T>`, behind `bytes`

## localization

Translation in TOML language files, with keys typed from the English file,
plurals, selections by any value, and layers from other sources. Every text follows the
chosen language through one signal, so large lists stay cheap.

- [`localization/api`](localization/api): the TypeScript package
  (`@7otion-tauri/localization`), its store and its Vite plugin
- [`localization/backend`](localization/backend): the Rust Tauri plugin that
  reads and installs the user's language files

## drag

Drag and drop for lists in Svelte: rows lift and the others slide out of the
way, in plain and virtual lists and in grids, several at once, and from one list
into another.

- [`drag/api`](drag/api): the TypeScript package (`@7otion-tauri/drag`)

## order

Lists the user puts in order, kept as short text keys that sort in it, so that
moving a row changes that row alone. The keys stay short however many rows are
written one after another.

- [`order/api`](order/api): the TypeScript package (`@7otion-tauri/order`)

## color-picker

A color picker for Svelte: a grid of ready-made colors, and any other by hex,
hue and lightness. The colors, their size, the columns and the look of every part
are the app's to set.

- [`color-picker/api`](color-picker/api): the TypeScript package
  (`@7otion-tauri/color-picker`), with a [demo](color-picker/api/demo.html) that
  opens in a browser

## lightbox

A full-window viewer for Svelte: pictures to zoom into and move, any component of
the app beside them, and a strip of thumbnails that stays quick with thousands.

- [`lightbox/api`](lightbox/api): the TypeScript package
  (`@7otion-tauri/lightbox`), with a [demo](lightbox/api/demo.html) that opens in
  a browser

## Status

Early and not yet published to npm or crates.io. Use it from source; APIs may
still change.

## License

MIT
