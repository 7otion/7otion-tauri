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
- A command given raw bytes, or answering with them, gets them as in the app's
  own window. The socket carries them in base64, as `{ "raw": … }` in place of
  `args` and of `ok`.
- `GET /asset?path=` serves a local file with range requests, which is what
  the shim's `convertFileSrc` points at.
- Only requests whose `Origin` or `Referer` is the Tauri `devUrl` are
  answered. Any other page gets 403.
- Each connection is a client of its own, named `ipc-1`, `ipc-2` and so on.
  Every call carries the name in the `x-7otion-client` header
  (`CLIENT_HEADER`), and when the socket closes the app receives the event
  `7otion-ipc://client-closed` (`CLIENT_CLOSED`) with the name. A plugin that
  keeps state per page can key it by the header and drop it on the event;
  the SQLite plugin does, so reloading the browser never releases the app
  window's databases, and the window reloading never releases the browser's.

- Events: a client sends `{ "subscribe": name, "target": target }` and the
  plugin listens to that event for that target, forwarding each emission as
  `{ "event": { event, target, id, payload } }`; `{ "unsubscribe": name,
  "target": target }` stops it, and closing the socket drops all of the
  client's subscriptions. A missing target means `{ "kind": "Any" }`. The
  targets `Any`, `App` and `WebviewWindow` are matched exactly as in the
  app's own window, except that a `WebviewWindow` the app does not have
  receives nothing; `Window`, `Webview` and `AnyLabel` have no stable Tauri
  listener and receive the event on any target. Emitting from the browser
  works as an ordinary command.

## Not covered

- Channels.
- `isTauri()`, which is false, and what a plugin's init script puts on `window`.

## License

MIT
