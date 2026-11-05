# tauri-plugin-7otion-localization

The Rust side of [`@7otion-tauri/localization`](../api): language files the
user installed, kept in the app's data folder under `languages`, read from TOML
and handed to the webview as plain data.

## Install

```toml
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

The capability needs `7otion-localization:default`.

## Commands

The store in `@7otion-tauri/localization` calls these; an app rarely needs to.

| command           | does                                                                               |
| ----------------- | ---------------------------------------------------------------------------------- |
| `list_packs`      | every installed file that reads; one that does not is skipped with a warning       |
| `read_pack`       | the file at a path, anywhere on disk                                               |
| `install_pack`    | copies a file in as `<id>.toml`; one already there goes to the system trash        |
| `export_template` | writes the `Builder::template` file to a path; one already there goes to the trash |

A file must have `[language] id`, 1–32 letters, digits, `-` or `_`. A file
that is not valid TOML is reported with the parser's message and a byte
offset, never with a quote of its text. Reading runs off the async runtime's
threads.

## License

MIT
