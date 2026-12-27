# Translation

## Types

| Rust                                                       | TypeScript                                     |
| ---------------------------------------------------------- | ---------------------------------------------- |
| integers, floats, `NonZero*`                               | `number`                                       |
| `bool`                                                     | `boolean`                                      |
| `String`, `&str`, `char`, `PathBuf`, `Path`                | `string`                                       |
| `Option<T>`                                                | `T \| null`                                    |
| `Vec<T>`, slices, `VecDeque`, sets                         | `T[]`; `readonly T[]` as a command's argument  |
| `[T; N]`, `N` from 1 to 8 written as a number              | `[T, T, …]`, `N` items; `readonly [T, T, …]` as a command's argument |
| any other `[T; N]`                                         | `T[]`, as `Vec<T>`                             |
| `HashMap<K, V>`, `BTreeMap<K, V>`                          | `Record<string, V>`; `Record<K, V>` for a type of the app as key |
| tuples                                                     | `[A, B]`; `readonly [A, B]` as a command's argument |
| `()`                                                       | `void` as a command's return, `null` elsewhere |
| `serde_json::Value`                                        | `Json`, from `json.ts`; `Option<Value>` too    |
| `serde_json::Map`                                          | `Record<string, Json>`                         |
| `Box`, `Arc`, `Rc`, `Cow`, `&T`                            | the inner type                                 |
| `Result<T, E>` as a command's return                       | `Promise<T>`, rejecting with `E`               |
| a `type` alias                                             | what it names, its parameters filled in        |
| a struct with named fields                                 | `export type Name = { key: T }`                |
| a newtype struct, `#[serde(transparent)]`                  | `export type Name = T`                         |
| a tuple struct                                             | `export type Name = [A, B]`                    |
| a unit struct                                              | `export type Name = null`                      |
| `#[serde(try_from = "X")]` or `from` (read), `into` (written) | `export type Name = X`                      |
| an enum of unit variants                                   | `'a' \| 'b'`                                   |
| an enum with data                                          | `'Unit' \| { Variant: T }`                     |
| `#[serde(tag = "t")]`                                      | `{ t: 'variant'; …fields }`, a newtype variant joined with `&` |
| `#[serde(tag = "t", content = "c")]`                       | `{ t: 'variant'; c: T }`                       |
| a newtype variant with `#[serde(untagged)]`                | its `T` in the union, with any tagging; `(string & {})` for a `String` |
| `#[serde(untagged)]` on an enum                            | as if on every variant                         |
| `#[serde(other)]` on a unit variant                        | the variant's own name                         |
| `rename`, `rename_all`, `rename_all_fields`, `skip`        | honoured                                       |
| `default` on a field, or on the struct, of a type read     | `key?: T`                                      |
| `skip_serializing_if` on a field of a type written         | `key?: T`                                      |
| a hand-written `Serialize` or `Deserialize`                | what `Config::type_as` gives                   |
| a type of another crate                                    | what `Config::extern_type` gives               |

serde writes `[T; N]` as exactly `N` items, so a short array keeps its length as
a tuple. Past 8 items (`TUPLE_ARRAY_MAX`) a tuple is harder to read than it is
useful, an empty one is `[]` either way, and a length given by a `const` or a
generic is not evaluated, so those stay lists.

An untagged variant is written as its value alone, and a value that no tagged
variant reads is read into it:

```rust
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FailureKind {
    Error,
    Timeout,
    #[serde(untagged)]
    Other(String),
}
```

```ts
export type FailureKind = 'error' | 'timeout' | (string & {});
```

`(string & {})` takes any string, as `string` does, but keeps editors offering
the names. The variant's `rename` has no effect, as in serde. Only a newtype
variant may be untagged; `untagged` on the enum untags every variant, so each
must be a newtype.

`other` lets Rust read any unknown name into its variant, which it writes under
its own name. The webview has no reason to send a name Rust does not know, so
the union lists the names alone, the same both ways.

Accepted and without effect on the JSON: `alias`, `bound`, `borrow`, `crate`,
`deny_unknown_fields`, `expecting`. Everything else serde offers
stops the build; [Errors](errors.md) says what to do instead.

A type is read when it reaches a command's argument, and written when it
reaches a command's return or an event's payload; the types it holds inherit
the direction. A type crossing both ways must look the same both ways.

## Commands

A command is a function with `#[tauri::command]`, or with `#[command]` imported
from `tauri`. Its TypeScript function is the camelCase of its name, and its
parameters are the camelCase of its arguments, in order. The keys sent are the
ones Rust expects: camelCase by default, the Rust names with
`rename_all = "snake_case"`.

```ts
export function cancelJob(jobId: number): Promise<boolean> {
	return invoke<boolean>('cancel_job', { job_id: jobId });
}
```

`AppHandle`, `State`, `Window`, `WebviewWindow` and `Webview` are given by
Tauri and left out; `Config::injected` adds more. A name JavaScript reserves
takes `_` after it: an argument `default` is the parameter `default_`.

## Raw bytes

A `Vec<u8>` argument crosses as a JSON list of numbers, too slow for a file. A
command that takes one has a `WithBytes<T>` instead, from the feature `bytes`:
the bytes as they are, and a value of any type beside them.

```rust
use tauri_7otion_bindings::WithBytes;

#[derive(Deserialize)]
pub struct Scan {
    pub folder: PathBuf,
    pub name: String,
}

#[tauri::command]
pub async fn save_scan(scan: WithBytes<Scan>) -> Result<String, AppError> {
    let WithBytes { value, bytes } = scan;
    …
}
```

```ts
export function saveScan(scan: Scan, bytes: Uint8Array): Promise<string> {
	return invoke<string>('save_scan', bytes, {
		headers: { argument: encodeURIComponent(JSON.stringify(scan)) },
	});
}
```

- Tauri sends either JSON or bytes, so a `WithBytes` is the only argument the
  webview sends; what Tauri gives, such as `AppHandle`, may stand beside it.
- The value travels in a header. Keep it small, a name or a path and not a text.
- `bytes` is the parameter of the bytes, so the argument needs another name.

## Names and files

- A type keeps its Rust name. Two wire types with one name stop the build, as
  do two commands with one name and two exports with one TypeScript name.
- Each first-level module gives one file: `player.rs`, `player/mod.rs` and
  everything under them give `player.ts`. Items in the crate root give
  `root.ts`. A type is written in the file of the module that defines it,
  wherever it is re-exported.
- `json.ts` holds `Json` when anything uses it; `index.ts` exports every file.
- Inside a file, the types come first, then the command functions, then the
  event listeners, each group in source order. A doc comment becomes a JSDoc
  comment.
- A type is written only when a command's arguments or return, an event's
  payload or another written type refers to it. What a command rejects with
  is not typed in TypeScript, so a type reached only that way is left out.
- Tabs, single quotes, semicolons, one field per line; a list longer than 100
  columns is broken one item per line.
- The first line of each file says it is generated and from which module.

## How the source is read

The generator starts at `lib.rs`, or at `main.rs` without one, and follows the
`mod` items: `a.rs`, `a/mod.rs`, inline `mod a { … }` and `#[path]`. Modules
under `#[cfg(test)]` are skipped; a module under any other `#[cfg]` is read
when its file exists. A name is resolved through the module's items, its `use`
items (`crate::`, `super::`, `self::`, `as`, groups, globs) and the prelude, the
way the compiler resolves it, but without running a macro or evaluating a
`#[cfg]`.

A glob of another crate brings the names the generator knows there: commands,
events, `WithBytes`, the arguments Tauri gives, and what `Config` names.
