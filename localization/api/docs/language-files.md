# Language files

A language file is TOML: a `[language]` table, then the messages.

```toml
[language]
id = "ru"        # 1–32 letters, digits, "-" or "_"; the file's name when installed
name = "Русский" # the language's own name
locale = "ru"    # for plural rules and number formatting

[menu]
quit = "Выйти"
```

Nested tables join their names with dots, so the message above is `menu.quit`.
A key the language lacks comes from English; a key English lacks too shows as
the key itself.

## Placeholders

`{name}` is replaced by the value of that name. Numbers are formatted for the
language's locale: `1284.5` reads `1,284.5` in English. A value not given stays
as `{name}`, so the gap is visible; a value of `null` reads as nothing.

```toml
greet = "Hello, {name}"
```

```ts
t('greet', { name: 'Luna' });
```

## Plurals

A table whose keys are all plural categories (`zero`, `one`, `two`, `few`,
`many`, `other`) is one message. Its form is picked by `count` with the
language's own rule; `other` is required. Without it the table is read as nested
keys, `saves.one` and so on, and `saves` shows as the key.

```toml
saves = { one = "{count} save", other = "{count} saves" }
```

```toml
# ru
saves = { one = "{count} сохранение", few = "{count} сохранения", many = "{count} сохранений", other = "{count} сохранения" }
```

## Selections

A table with `by` is one message whose form is picked by the value `by` names.
`other` takes any value without a form of its own; without `other`, such a
value shows the key.

```toml
mirror = { by = "sex", male = "A man looks back.", female = "A woman looks back." }
```

```ts
t('mirror', { sex: player.sex });
```

`by` is reserved. A table with a text `by` is always a selection, so it must
name a value (letters, digits, `_`) and hold only texts, one per form. A table
like `[sort]` with `by = "Sort by"`, or a selection holding a nested table or a
plural, is refused when the file is read rather than read wrongly. Forms are
looked up only among the table's own: a value such as `toString` or `by`
takes `other`.

## Layers

A layer is texts from one source laid over the base: content loaded at
runtime, an add-on, the app's own additions. It holds a table of messages per
language, each read with `readMessages` from a file without `[language]`.
Give the store the layers in order.

Precedence goes by source first and language second. For a key, the last layer
that has it in the current language or in English wins, and its current language
goes before its English. A key it has only in a third language changes nothing.
So a source that ships only English changes the text for every language until it
is translated, and one that ships only a translation reaches that language.

```ts
language.layers = [
	{ en: readMessages(englishFile), ru: readMessages(russianFile) },
];
```
