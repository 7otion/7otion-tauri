# Setup

From a Tauri 2 app with commands to generated TypeScript. The paths below
assume the app sits next to this repository:

```
7otion-tauri/        this repository
my-app/
  src/lib/native/    the frontend's door to Rust
  src-tauri/Cargo.toml
```

## Requirements

- Rust 1.88+, edition 2021 or later (feature resolver 2, which keeps the build
  script's features apart from the app's)
- Tauri 2.11+ and `@tauri-apps/api` 2

## Cargo.toml

```toml
[dependencies]
tauri-7otion-bindings = { path = "../../7otion-tauri/bindings/backend", features = ["event"] }

[build-dependencies]
tauri-7otion-bindings = { path = "../../7otion-tauri/bindings/backend", features = ["generate"] }
```

| feature    | holds                                  | compiles      |
| ---------- | -------------------------------------- | ------------- |
| `event`    | `Event<T>`, for the app                | tauri, serde  |
| `bytes`    | `WithBytes<T>`, for the app            | the same, serde_json and percent-encoding |
| `generate` | the generator, for `build.rs`          | syn and a few |
| neither    | nothing                                | nothing       |

## build.rs

```rust
use tauri_7otion_bindings::generate::{Config, Ts};

fn main() {
    Config::new("src", "../src/lib/native/generated")
        .type_as("AppError", Ts::String)
        .build();
    tauri_build::build();
}
```

`Config::new` takes the crate's `src` folder and the folder the TypeScript
goes to, both relative to `src-tauri`. `build()`:

- tells cargo to run the script again when anything in `src` changes;
- writes the handler to `$OUT_DIR/handler.rs`, unless `.handler(path)` named
  another file;
- turns each error into a `cargo::error` line, which fails the build and
  shows the message alone.

The rest of `Config`:

| method                               | for                                                                     |
| ------------------------------------ | ----------------------------------------------------------------------- |
| `.type_as(name, ts)`                 | a type of the app whose JSON is written by hand, or that a macro makes  |
| `.extern_type(path, ts)`             | a type of another crate, by its full path: `("url::Url", Ts::String)`   |
| `.extern_container(path, container)` | a generic type of another crate read as a std one (`Container::Map`)    |
| `.injected(path)`                    | a command argument Tauri gives, beyond `AppHandle`, `State`, `Window`… |
| `.handler(path)`                     | where the handler goes                                                  |

`type_as` takes the type's name, or its path from the crate root
(`"error::AppError"`) when the name alone is ambiguous. A type a macro makes
belongs to the module that invokes the macro. A `Ts` is a tree:
`Ts::String`, `Ts::array(Ts::Number)`, ``Ts::Verbatim("`#${string}`".into())``
for anything else.

Outside a build script, `generate::generate(&config)` returns a `Report` (what
was read, the files written and removed) or `Errors`, and `generate::read`
reads without writing.

## main.rs

```rust
tauri::Builder::default()
    .invoke_handler(include!(concat!(env!("OUT_DIR"), "/handler.rs")))
```

The handler names each command by its path from the crate root,
`crate::jobs::cancel_job`. The `include!` must therefore sit in the crate whose
`src` the generator read, and every module holding a command must be declared
in it. An app that keeps its commands in `lib.rs` and builds in `main.rs`
calls a function of the library that does the `include!`.

## The frontend

The output folder holds one file per first-level module, `json.ts` when any
type holds a `serde_json::Value`, and `index.ts`:

```ts
import { cancelJob, onJobProgress, type JobProgress } from './generated';
```

The generator owns that folder's files and writes them in its own style. Keep
the formatter and the linter out of it:

```
# .prettierignore
src/lib/native/generated
```

```js
// eslint.config.js
export default [{ ignores: ['src/lib/native/generated/**'] }, …];
```

A file with a name the generator writes, `index.ts` included, is overwritten. Any
other is left alone unless its first line is the generator's header: a generated
file whose module is gone is removed.
