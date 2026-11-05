# tauri-plugin-7otion-ipc

Tauri's IPC over a localhost WebSocket while developing. The app's frontend
then runs in any browser at the Vite dev URL and still reaches the real
backend: the same commands, plugins, state and files as the app's own window.

Nothing here belongs in a release. Depend on it behind a Cargo feature that
only `tauri dev` turns on.

## Install

```toml
[dependencies]
tauri-plugin-7otion-ipc = { path = "../../7otion-tauri/ipc/backend", optional = true }

[features]
dev-ipc = ["dep:tauri-plugin-7otion-ipc"]
```

```rust
let app = tauri::Builder::default();
#[cfg(feature = "dev-ipc")]
let app = app.plugin(tauri_plugin_7otion_ipc::init());
```

```sh
tauri dev --features dev-ipc
```

The browser side is [`../shim`](../shim): a Vite plugin that installs
`window.__TAURI_INTERNALS__` in dev, so `@tauri-apps/api` and everything built
on it work unchanged.

## What it does

- Listens on `127.0.0.1`, port `devUrl` + 2 by default (`Builder::port`; `0`
  takes any free port). It prints the bound address on stdout, which is how
  the ORM's test harness learns where its mock app listens.
- `GET /ipc` upgrades to a WebSocket. Each message is one invoke: it becomes
  an `InvokeRequest` and goes through `Webview::on_message` of the app's
  `main` window (`Builder::window`), so capabilities, plugins and commands
  behave exactly as for the window itself.
- `GET /asset?path=` serves a local file with range requests, which is what
  the shim's `convertFileSrc` points at.
- Only requests whose `Origin` or `Referer` is the Tauri `devUrl` are
  answered. Any other page gets 403.

## Not covered

- Events and channels. A listener registered through the socket would be
  called back in the app's own window, not in the browser. The shim answers
  `listen` with a no-op and says so once. Emitting from the browser works.
- Binary request bodies. Arguments travel as JSON.

## License

MIT
