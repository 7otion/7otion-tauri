# @7otion-tauri/localization

Translation for Tauri desktop apps built with Svelte. Texts live in TOML
language files, keys are typed from the English file, and every text on screen
follows the chosen language without anything to subscribe to.

It is built for that one setup, next to `@7otion-tauri/orm`, whose `Store` it
extends.

- **TOML language files.** One `[language]` table, then messages in nested
  tables that become dotted keys: `[menu] quit = "Quit"` is `menu.quit`.
- **Typed keys.** A Vite plugin writes a `MessageKey` type from the English
  file, so `t('menu.qiut')` doesn't compile.
- **Placeholders, plurals and selections.** `{name}` fills a value, a plural
  picks its form by `count` with the language's own rule, and a selection picks
  its form by any value it names, such as the player's sex.
- **Layers.** Texts from another source laid over the base, in whatever
  languages it has. The last source that has a key in the current language or
  in English wins, the current language first. Layers are merged into one
  table when they change, so a lookup stays one hit however many there are.
- **Fast on large screens.** A message is compiled on first use and kept; a text
  with nothing to fill is a constant. The whole language is one signal, so a
  list of thousands of rows holds no subscription per text, and a switch
  redraws everything at once.
- **No TOML parser in the webview.** Bundled language files become data at
  build time. English is ready before the first frame; another chosen language
  shows once its pack has loaded, with English until then.
- **Installed packs.** Users add language files of their own through the Rust
  plugin in [`../backend`](../backend), which reads them from the app's data
  folder.

## Install

Not on npm yet. Use it from source with a Vite alias to
`localization/api/src/index.ts`, beside the ORM, together with the Rust crate in
`localization/backend`. [Setup](docs/setup.md) walks through it.

## Example

```toml
# src/lib/i18n/languages/en.toml
[language]
id = "en"
name = "English"
locale = "en"

[menu]
quit = "Quit"
greet = "Hello, {name}"
saves = { one = "{count} save", other = "{count} saves" }
mirror = { by = "sex", male = "A man looks back.", female = "A woman looks back." }
```

```ts
// language.svelte.ts
import englishFile from './i18n/languages/en.toml';
import type { MessageKey } from './i18n/message-key';
import { LanguageStore, readLanguagePack } from '@7otion-tauri/localization';

export class Language extends LanguageStore<MessageKey> {
	protected readonly english = readLanguagePack(englishFile);
	protected override readonly builtIn = import.meta.glob(
		['/src/lib/i18n/languages/*.toml', '!/src/lib/i18n/languages/en.toml'],
		{ import: 'default' },
	);

	readonly #choice = this.stored('language', 'system');

	get choice(): string {
		return this.#choice.current;
	}

	choose(id: string): void {
		this.#choice.current = id;
	}
}
```

```svelte
<script lang="ts">
	const { t } = Language.get();
</script>

<button>{t('menu.quit')}</button>
<p>{t('menu.saves', { count: 3 })}</p>
<p>{t('menu.mirror', { sex: player.sex })}</p>
```

## Documentation

- [Setup](docs/setup.md)
- [Language files](docs/language-files.md)
- [The store](docs/store.md)

## Development

```bash
bun install
bun run check
```

`check` type-checks the TypeScript and the Svelte component, and runs the tests.
The type checker is TypeScript 7 (`tsgo`) beside TypeScript 6, which
svelte-check still needs; its scratch output in `.svelte-check` is removed
first and ignored by git.

## License

MIT
