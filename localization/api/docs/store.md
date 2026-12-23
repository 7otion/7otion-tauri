# The store

`LanguageStore` is an ORM `Store`: one instance for the app's run, made by
`get()`. The app extends it with three things.

| member            | what the app gives                                                                       |
| ----------------- | ---------------------------------------------------------------------------------------- |
| `english`         | the English pack, from the bundled file: `readLanguagePack(englishFile)`                 |
| `builtIn`         | the other bundled files, from `import.meta.glob(…, { import: 'default' })`; may be empty |
| `choice`/`choose` | where the chosen id is kept: a `stored()` value, a settings row, anything reactive       |

`choice` is a language id or `SYSTEM_LANGUAGE`, which follows the system's
preferred languages and falls back to English.

## Reading texts

```ts
const language = Language.get();

language.t('menu.quit');
language.parts('menu.greet', { name: 'Luna' });
language.current; // { id, name, locale } of the language shown
```

`t` is an arrow function, so it can be handed around on its own:
`const { t } = Language.get()`.

`parts` splits a text at its placeholders, for drawing a value differently from
the words around it. The `Message` component does that in markup:

```svelte
<Message language={Language.get()} key="menu.greet" values={{ name }}>
	{#snippet value(text)}<strong>{text}</strong>{/snippet}
</Message>
```

## Changing language

`choose(id)` keeps the choice; the store loads the pack and every text follows.
The page's `lang` follows too. Until the pack has loaded, the language shown
before stays; at the start that is English. A later choice wins over one still
loading, and only the latest choice reports a failure.

A choice that fails to load shows English and calls `onLoadError`, which the
app may override to tell the user. The error is a `LanguageError` with reason
`missing` and the `id` when no pack has that id; an app can show its own text
by `reason`. It may also be a plain `Error` from a malformed bundled file, or
the plugin's message as a string when listing installed packs fails.

## Packs

```ts
await language.options(); // bundled first, then installed, each with its coverage of English
await language.install(path); // copies a file into the app's languages
await language.exportTemplate(destination); // writes the English file
```

`install` refuses a file whose id is a bundled language, with a
`LanguageError` of reason `builtIn`. Installing the chosen language, or any
language while the choice is `SYSTEM_LANGUAGE`, reloads it at once.

A bundled file is found by its name, so its `language.id` must match it:
`ru.toml` declares `id = "ru"`. A mismatch fails when the file is read.

## Performance

- The whole language is one `$state.raw` value. Every text depends on that one
  signal, not on its own key.
- A message is compiled on its first use and kept until the language or the
  layers change. A text with nothing to fill returns the same string each time.
- Plural rules and the number formatter are made once per language, and again
  when the layers change.
- Layers are merged into one table when they change, never per lookup.
- Starting in English does not redraw: a pack equal to the one shown is not
  set again.
