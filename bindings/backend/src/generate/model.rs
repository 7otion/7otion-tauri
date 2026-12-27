//! What the generator reads from an app: its commands, the types they carry and its events.

use std::fmt;
use std::path::Path;
use std::sync::Arc;

use heck::ToLowerCamelCase;

/// The TypeScript parameter the raw bytes of a `WithBytes` get.
pub const BYTES_PARAMETER: &str = "bytes";

/// A line of a source file.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Location {
    pub file: Arc<Path>,
    /// Counted from 1.
    pub line: usize,
}

impl fmt::Display for Location {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}:{}", self.file.display(), self.line)
    }
}

/// A type of the app, by the module that defines it and its name.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct TypeRef {
    /// From the crate root; empty for the root itself.
    pub module: Vec<String>,
    pub name: String,
}

impl TypeRef {
    pub fn new(module: &[&str], name: &str) -> Self {
        Self {
            module: module.iter().map(|segment| segment.to_string()).collect(),
            name: name.to_owned(),
        }
    }

    /// `a::b::Name`, from the crate root.
    pub fn path(&self) -> String {
        join(&self.module, &self.name)
    }
}

impl fmt::Display for TypeRef {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.path())
    }
}

/// A TypeScript type.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Ts {
    Number,
    Boolean,
    String,
    Null,
    /// What a command that returns `()` resolves to.
    Void,
    /// Any JSON value, a type the output declares once.
    Json,
    /// `T | null`.
    Nullable(Box<Ts>),
    /// `T[]`.
    Array(Box<Ts>),
    /// `[A, B]`.
    Tuple(Vec<Ts>),
    /// `Record<K, V>`; the key is `String` or a type of the app.
    Record(Box<Ts>, Box<Ts>),
    /// A wire type, by its definition.
    Named(TypeRef),
    /// TypeScript given as text in `Config`.
    Verbatim(String),
}

impl Ts {
    pub fn nullable(inner: Ts) -> Self {
        Self::Nullable(Box::new(inner))
    }

    pub fn array(inner: Ts) -> Self {
        Self::Array(Box::new(inner))
    }

    pub fn record(key: Ts, value: Ts) -> Self {
        Self::Record(Box::new(key), Box::new(value))
    }

    pub fn named(module: &[&str], name: &str) -> Self {
        Self::Named(TypeRef::new(module, name))
    }
}

/// Which way a type crosses: into Rust as an argument, or out of it as a return or a payload.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Direction {
    Input,
    Output,
}

/// The directions a type crosses in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Use {
    pub input: bool,
    pub output: bool,
}

impl Use {
    pub const INPUT: Use = Use {
        input: true,
        output: false,
    };
    pub const OUTPUT: Use = Use {
        input: false,
        output: true,
    };
    pub const BOTH: Use = Use {
        input: true,
        output: true,
    };

    pub fn union(self, other: Use) -> Use {
        Use {
            input: self.input || other.input,
            output: self.output || other.output,
        }
    }

    pub fn contains(self, other: Use) -> bool {
        self.union(other) == self
    }

    pub fn directions(self) -> impl Iterator<Item = Direction> {
        [
            self.input.then_some(Direction::Input),
            self.output.then_some(Direction::Output),
        ]
        .into_iter()
        .flatten()
    }
}

impl From<Direction> for Use {
    fn from(direction: Direction) -> Self {
        match direction {
            Direction::Input => Use::INPUT,
            Direction::Output => Use::OUTPUT,
        }
    }
}

/// A type of the app that crosses between Rust and the webview.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WireType {
    /// The Rust name, which TypeScript keeps.
    pub name: String,
    pub module: Vec<String>,
    pub location: Location,
    pub docs: Option<String>,
    pub used: Use,
    pub shape: Shape,
}

impl WireType {
    pub fn type_ref(&self) -> TypeRef {
        TypeRef {
            module: self.module.clone(),
            name: self.name.clone(),
        }
    }
}

/// What a wire type looks like in JSON.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Shape {
    /// An object: `{ key: T }`.
    Struct(Vec<Field>),
    /// Another type under this name: a newtype or tuple struct, `transparent`, `from`,
    /// `try_from`, `into`, or `Config::type_as`.
    Alias(Ts),
    Enum(Enum),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Field {
    /// The Rust name.
    pub name: String,
    /// The JSON key.
    pub key: String,
    pub ty: Ts,
    /// `key?: T`: a `default` field read from the webview, or a `skip_serializing_if` field
    /// written to it.
    pub optional: bool,
    pub docs: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Enum {
    pub tagging: Tagging,
    pub variants: Vec<Variant>,
}

/// How serde marks the variant in JSON.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Tagging {
    /// A unit variant is `"Key"`, any other `{ "Key": data }`.
    External,
    /// `{ "tag": "Key", ...fields }`.
    Internal { tag: String },
    /// `{ "tag": "Key", "content": data }`.
    Adjacent { tag: String, content: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Variant {
    /// The Rust name.
    pub name: String,
    /// The name in JSON.
    pub key: String,
    pub data: VariantData,
    pub docs: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VariantData {
    Unit,
    Newtype(Ts),
    Tuple(Vec<Ts>),
    Struct(Vec<Field>),
    /// A newtype variant with `#[serde(untagged)]`: its value alone, under no name or tag.
    Untagged(Ts),
}

/// A function with `#[tauri::command]`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Command {
    /// The Rust name, which is also the name `invoke` takes.
    pub name: String,
    pub module: Vec<String>,
    pub location: Location,
    pub docs: Option<String>,
    /// Without the arguments Tauri injects.
    pub args: Vec<Arg>,
    /// Whether raw bytes come with its one argument, a `WithBytes`.
    pub with_bytes: bool,
    /// What the promise resolves to.
    pub returns: Ts,
    /// What the promise rejects with, for a command that returns a `Result`.
    pub rejects: Option<Ts>,
}

impl Command {
    /// `crate::a::b::name`, as `tauri::generate_handler!` takes it.
    pub fn path(&self) -> String {
        format!("crate::{}", join(&self.module, &self.name))
    }

    /// The name of the TypeScript function.
    pub fn function(&self) -> String {
        self.name.to_lower_camel_case()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Arg {
    /// The Rust name.
    pub name: String,
    /// The key `invoke` sends it under.
    pub key: String,
    pub ty: Ts,
}

impl Arg {
    /// The name of the TypeScript parameter.
    pub fn parameter(&self) -> String {
        self.name.to_lower_camel_case()
    }
}

/// `const NAME: Event<Payload> = Event::new("name");`
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EventDecl {
    /// The Rust name of the constant.
    pub constant: String,
    /// The name it is emitted under.
    pub name: String,
    pub payload: Ts,
    pub module: Vec<String>,
    pub location: Location,
    pub docs: Option<String>,
}

/// Everything the generator read from one app.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Api {
    /// Every module path, in source order: each before the modules it declares.
    pub modules: Vec<Vec<String>>,
    /// In source order.
    pub commands: Vec<Command>,
    /// In source order.
    pub types: Vec<WireType>,
    /// In source order.
    pub events: Vec<EventDecl>,
}

fn join(module: &[String], name: &str) -> String {
    module
        .iter()
        .map(String::as_str)
        .chain([name])
        .collect::<Vec<_>>()
        .join("::")
}
