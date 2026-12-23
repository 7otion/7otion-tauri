# Setup

## Install

Both halves come from the same checkout, as the ORM's do. Unlike the ORM, the
Vite plugin has a dependency of its own, the TOML parser `smol-toml`; it runs
at build time only, and resolves from the library's folder, so install it
there once:

```bash
cd 7otion-tauri/localization/api
bun install
```

```toml
# src-tauri/Cargo.toml
[dependencies]
tauri-plugin-7otion-localization = { path = "../../7otion-tauri/localization/backend" }
```

```rust
let app = tauri::Builder::default().plugin(
    tauri_plugin_7otion_localization::Builder::new()
        .template(include_str!("../../src/lib/i18n/languages/en.toml"))
        .build(),
);
```

`template` is the file the `exportTemplate` command writes out for a translator
to start from. Leave it out when the app offers no template.

```json
// src-tauri/capabilities/default.json
{ "permissions": ["7otion-localization:default"] }
```

```ts
// vite.config.ts
import { fileURLToPath } from 'node:url';

import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';

import { localization } from '../7otion-tauri/localization/api/src/vite.ts';

export default defineConfig({
	plugins: [
		svelte(),
		localization({
			english: 'src/lib/i18n/languages/en.toml',
			keys: 'src/lib/i18n/message-key.ts',
		}),
	],
	resolve: {
		alias: {
			'@7otion-tauri/localization': fileURLToPath(
				new URL(
					'../7otion-tauri/localization/api/src/index.ts',
					import.meta.url,
				),
			),
		},
	},
});
```

TypeScript does not read `resolve.alias`: repeat it under `paths` in
`tsconfig.json`.

The plugin turns every `.toml` import into data at build time. With `keys`, it
writes the `MessageKey` type from the English file when the build starts and
whenever that file changes, quoting keys the way Prettier would (`quotes`:
`single`, the default, or `double`), so the file needs no formatting. Leave `keys` out for an app whose keys come from
content rather than code.

A type check that runs before Vite has started needs the key file first. The
library writes it from the app's `vite.config.ts`, where the plugin's options
already are, so nothing is repeated:

```json
"check": "bun ../7otion-tauri/localization/api/src/keys.ts && svelte-check"
```

For TypeScript to accept `.toml` imports, declare them once:

```ts
// src/toml.d.ts
declare module '*.toml' {
	const table: unknown;
	export default table;
}
```

## Where things live

- Bundled languages: any folder the app picks, given to the store through
  `import.meta.glob`. A file's name is its language id: `ru.toml` is `ru`.
- Installed languages: `languages` in the app's data folder, one `<id>.toml`
  each, managed by the Rust plugin.
