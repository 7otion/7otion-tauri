# @7otion-tauri/ipc

The browser side of [`tauri-plugin-7otion-ipc`](../backend). A Vite plugin
that, in dev only, installs `window.__TAURI_INTERNALS__` on pages opened in an
ordinary browser, backed by a WebSocket to the running app. `@tauri-apps/api`
and everything on top of it then work unchanged. In the app's own window the
real internals already exist and the shim does nothing.

## Install

Not published. Use it from source:

```ts
// vite.config.ts
import { defineConfig } from 'vite';

import { ipc } from '../7otion-tauri/ipc/shim/src/vite';

export default defineConfig({
	plugins: [ipc()],
});
```

`ipc({ port })` names the port when the Rust side does not use the default,
which is the Vite port plus two. The shim is put into the app's `index.html`, so
under a framework that writes its own HTML nothing is installed.

Then run `tauri dev` with the Rust plugin enabled and open the Vite URL in a
browser.

## What the shim provides

`invoke`, `transformCallback`, `runCallback`, `unregisterCallback`,
`convertFileSrc` (served by the plugin's `/asset` route), `metadata` (the
window label) and `plugins.path` (the platform's separators).

`listen` and `unlisten` (and `__TAURI_EVENT_PLUGIN_INTERNALS__`, which
`unlisten` calls) work: the first listener for an event and target
subscribes to it over the socket, the last one to leave unsubscribes, and
every event the app emits to that target reaches the handlers as
`{ event, id, payload }`, as in the app's own window. Subscriptions are
renewed after a reconnect. The plugin's README says which targets match
exactly.

## License

MIT
