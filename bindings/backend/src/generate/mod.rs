//! Reads an app's Rust source and writes the TypeScript for its commands, their types and its
//! events. Called from the app's `build.rs`.

mod collect;
mod emit;
pub mod error;
pub mod model;
pub mod resolve;
pub mod serde;
pub mod source;
pub mod types;

use std::path::PathBuf;

pub use error::{Error, Errors};
pub use model::Ts;

/// What one run read, and what it changed on disk.
#[derive(Debug, Default)]
pub struct Report {
    pub api: model::Api,
    /// Files written because their text changed, the handler included.
    pub written: Vec<PathBuf>,
    /// Generated files that no longer have a source.
    pub removed: Vec<PathBuf>,
}

/// Reads the source `config` names, and writes its TypeScript and its handler. Nothing is
/// written when the source has an error.
pub fn generate(config: &Config) -> Result<Report, Errors> {
    let api = read(config)?;
    let output = emit::render(&api)?;
    let changes = emit::write(config, &output)?;
    Ok(Report {
        api,
        written: changes.written,
        removed: changes.removed,
    })
}

/// Every command and event in the source `config` names, and every wire type they reach.
pub fn read(config: &Config) -> Result<model::Api, Errors> {
    collect::collect(config)
}

/// What a type from another crate becomes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Extern {
    /// This TypeScript, whatever its type arguments.
    Type(Ts),
    Container(Container),
}

/// A generic type from another crate, translated through its type arguments.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Container {
    /// `T | null`.
    Option,
    /// `T[]`.
    List,
    /// `Record<K, V>`; a third argument, the hasher, is ignored.
    Map,
    /// The one type argument itself: `Box`, `Arc`, `Cow`.
    Transparent,
    /// Allowed only as a command's return: resolves with the first, rejects with the second.
    Result,
}

/// Where the generator reads and writes, and what it cannot work out from the source.
#[derive(Debug, Clone)]
pub struct Config {
    pub(crate) source: PathBuf,
    pub(crate) out: PathBuf,
    pub(crate) handler: Option<PathBuf>,
    pub(crate) injected: Vec<String>,
    pub(crate) externs: Vec<(String, Extern)>,
    pub(crate) type_as: Vec<(String, Ts)>,
}

/// The arguments Tauri gives a command itself, which the webview never sends.
const INJECTED: &[&str] = &[
    "tauri::AppHandle",
    "tauri::State",
    "tauri::Window",
    "tauri::WebviewWindow",
    "tauri::Webview",
    "tauri::app::AppHandle",
    "tauri::window::Window",
    "tauri::webview::WebviewWindow",
    "tauri::webview::Webview",
];

const LISTS: &[&str] = &[
    "std::vec::Vec",
    "std::collections::VecDeque",
    "std::collections::vec_deque::VecDeque",
    "std::collections::LinkedList",
    "std::collections::linked_list::LinkedList",
    "std::collections::HashSet",
    "std::collections::hash_set::HashSet",
    "std::collections::BTreeSet",
    "std::collections::btree_set::BTreeSet",
    "std::collections::BinaryHeap",
    "std::collections::binary_heap::BinaryHeap",
];

const MAPS: &[&str] = &[
    "std::collections::HashMap",
    "std::collections::hash_map::HashMap",
    "std::collections::BTreeMap",
    "std::collections::btree_map::BTreeMap",
];

const TRANSPARENT: &[&str] = &[
    "std::boxed::Box",
    "std::rc::Rc",
    "std::sync::Arc",
    "std::borrow::Cow",
];

const STRINGS: &[&str] = &[
    "std::string::String",
    "std::path::PathBuf",
    "std::path::Path",
];

/// serde writes these as the numbers of their platform's encoding, under its name.
const PLATFORM_STRINGS: &[&str] = &["std::ffi::OsString", "std::ffi::OsStr"];

const NUMBERS: &[&str] = &[
    "std::num::NonZeroU8",
    "std::num::NonZeroU16",
    "std::num::NonZeroU32",
    "std::num::NonZeroU64",
    "std::num::NonZeroU128",
    "std::num::NonZeroUsize",
    "std::num::NonZeroI8",
    "std::num::NonZeroI16",
    "std::num::NonZeroI32",
    "std::num::NonZeroI64",
    "std::num::NonZeroI128",
    "std::num::NonZeroIsize",
];

impl Config {
    /// `source` is the crate's `src` folder; `out` the folder the TypeScript goes to.
    pub fn new(source: impl Into<PathBuf>, out: impl Into<PathBuf>) -> Self {
        let mut externs = Vec::new();
        let mut add = |paths: &[&str], to: Extern| {
            for path in paths {
                externs.push((path.to_string(), to.clone()));
            }
        };
        add(LISTS, Extern::Container(Container::List));
        add(MAPS, Extern::Container(Container::Map));
        add(TRANSPARENT, Extern::Container(Container::Transparent));
        add(
            &["std::option::Option"],
            Extern::Container(Container::Option),
        );
        add(
            &["std::result::Result"],
            Extern::Container(Container::Result),
        );
        add(STRINGS, Extern::Type(Ts::String));
        add(NUMBERS, Extern::Type(Ts::Number));
        add(
            &["serde_json::Value", "serde_json::value::Value"],
            Extern::Type(Ts::Json),
        );
        add(
            &["serde_json::Map", "serde_json::map::Map"],
            Extern::Type(Ts::record(Ts::String, Ts::Json)),
        );
        Self {
            source: source.into(),
            out: out.into(),
            handler: None,
            injected: INJECTED.iter().map(|path| path.to_string()).collect(),
            externs,
            type_as: Vec::new(),
        }
    }

    /// The file that receives `tauri::generate_handler![…]` with every command.
    pub fn handler(mut self, path: impl Into<PathBuf>) -> Self {
        self.handler = Some(path.into());
        self
    }

    /// A command argument of this type, from another crate, is given by Tauri and not sent.
    pub fn injected(mut self, path: &str) -> Self {
        self.injected.push(normalize(path));
        self
    }

    /// What a type from another crate is in TypeScript, by its full path.
    pub fn extern_type(mut self, path: &str, ts: Ts) -> Self {
        self.externs.push((normalize(path), Extern::Type(ts)));
        self
    }

    /// A generic type from another crate, by its full path, read as one of the std containers.
    pub fn extern_container(mut self, path: &str, container: Container) -> Self {
        self.externs
            .push((normalize(path), Extern::Container(container)));
        self
    }

    /// A type of the app, by its name or its path from the crate root, written as `ts`: one
    /// whose JSON a hand-written `Serialize` or `Deserialize` decides, or one a macro defines.
    pub fn type_as(mut self, name: &str, ts: Ts) -> Self {
        self.type_as.push((normalize(name), ts));
        self
    }

    /// Generates from an app's `build.rs`. Cargo runs the script again when the source folder
    /// changes; the handler goes to `$OUT_DIR/handler.rs` unless `handler` named a file; each
    /// error becomes a `cargo::error` line, which fails the build.
    pub fn build(self) {
        println!("cargo::rerun-if-changed={}", self.source.display());
        let config = match (&self.handler, std::env::var_os("OUT_DIR")) {
            (None, Some(dir)) => self.handler(PathBuf::from(dir).join("handler.rs")),
            _ => self,
        };
        if let Err(errors) = generate(&config) {
            for error in errors.0 {
                for line in error.to_string().lines() {
                    println!("cargo::error={line}");
                }
            }
        }
    }

    pub fn source(&self) -> &PathBuf {
        &self.source
    }

    pub fn out(&self) -> &PathBuf {
        &self.out
    }

    pub(crate) fn is_injected(&self, path: &str) -> bool {
        self.injected.iter().any(|injected| injected == path)
    }

    pub(crate) fn extern_of(&self, path: &str) -> Option<&Extern> {
        self.externs
            .iter()
            .rev()
            .find(|(known, _)| known == path)
            .map(|(_, to)| to)
    }

    pub(crate) fn type_as_of(&self, module: &[String], name: &str) -> Option<&Ts> {
        let path = module
            .iter()
            .map(String::as_str)
            .chain([name])
            .collect::<Vec<_>>()
            .join("::");
        self.type_as
            .iter()
            .rev()
            .find(|(key, _)| *key == path || *key == name)
            .map(|(_, ts)| ts)
    }
}

/// A path as the generator compares them: no leading `::` or `crate::`, and `core` and `alloc`
/// read as `std`.
pub(crate) fn normalize(path: &str) -> String {
    let path = path.trim().trim_start_matches("::");
    let path = path.strip_prefix("crate::").unwrap_or(path);
    for root in ["core::", "alloc::"] {
        if let Some(rest) = path.strip_prefix(root) {
            return format!("std::{rest}");
        }
    }
    path.to_owned()
}
