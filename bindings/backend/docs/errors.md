# Errors

The generator writes nothing while the source has an error. It reports every
error it found, each as `file:line: what: what to do`, and from `build()` each
fails the build as a `cargo::error`.

## Reading the source

| error                                         | fix                                                                                   |
| --------------------------------------------- | ------------------------------------------------------------------------------------- |
| holds neither lib.rs nor main.rs              | give `Config::new` the crate's `src` folder                                           |
| module `x` has no file                        | add `x.rs` or `x/mod.rs`, or put `#[cfg]` on a module that is not always built        |
| module `x` is both `x.rs` and `x/mod.rs`      | remove one                                                                            |
| `#[path]` inside an inline module             | give the module its own file                                                          |
| the file must parse as Rust                   | fix the syntax                                                                        |
| `X` names no type, module or import           | import it; a type of another crate goes in `Config::extern_type`, one a macro makes in `Config::type_as` |

## Types

| error                                                    | fix                                                                              |
| -------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `#[serde(flatten)]`                                      | write the fields out                                                             |
| `#[serde(untagged)]` on a variant that is not a newtype, or on an enum with one | give the variant one field, or tag it                     |
| `with`, `serialize_with`, `deserialize_with`             | give the field a type that serializes as wanted                                  |
| `skip_serializing` or `skip_deserializing` alone         | use `skip`, or neither                                                           |
| a `rename` that differs between the two directions       | give one name for both                                                           |
| any other serde attribute it does not know               | remove it, or describe the type with `Config::type_as`                           |
| `X` has type parameters                                  | give the wire type concrete field types                                          |
| `` `T` `` cannot cross to TypeScript                     | the message says why: a trait, a function, a raw pointer, a macro in type position, a map keyed by something other than a string, a number or a type of the app, or a `Result` that is not what a command returns |
| `OsString` crosses as numbers                            | use a `String` or a `PathBuf`                                                    |
| `` `path` `` comes from another crate                    | `Config::extern_type`, or `Config::extern_container` for a generic one           |
| `X` implements `Serialize` by hand                       | `Config::type_as("X", …)` with the TypeScript it writes                          |
| `X` crosses into (out of) Rust but does not derive …     | derive `Deserialize` (`Serialize`), or `Config::type_as`                         |
| `X` reads in another shape than it writes                | make `from` and `into` agree, or give each direction its own type                |
| a union, a tag on a struct, a tuple variant tagged internally, `content` without `tag` | change the type as the message says                     |

## Commands and events

| error                                              | fix                                                               |
| -------------------------------------------------- | ----------------------------------------------------------------- |
| a command with `self`                              | make it a free function                                           |
| an argument without a plain name                   | name it; the name is the key the webview sends                    |
| `rename_all` other than camelCase or snake_case    | use one of those two, as Tauri does                               |
| a type parameter as an argument                    | use a concrete type                                               |
| another argument beside a `WithBytes`              | put them all into the type it holds                               |
| a `WithBytes` argument named `bytes`               | name it otherwise; the raw bytes are that parameter in TypeScript |
| `WithBytes` without the type of its value          | `WithBytes<Scan>`                                                 |
| an event's name is not written out                 | write `Event::new("name")` with a string literal                  |
| `Event` without its payload type                   | `Event<Payload>`                                                  |

## Names and files

| error                                                     | fix                                                    |
| --------------------------------------------------------- | ------------------------------------------------------ |
| two types (commands, events) with one name                | rename one; the message names both places              |
| two exports with one TypeScript name                      | rename the command, the event or the type              |
| a type named `Json` while `serde_json::Value` is used     | rename the type                                        |
| module `index` (`json`, `root`) would be written to `….ts` | rename the module                                     |
