//! Rust types to TypeScript types, and items to commands and wire types.

mod command;
mod shape;
mod translate;

use std::path::Path;
use std::sync::Arc;

use quote::ToTokens;
use syn::spanned::Spanned;
use syn::{Item, Type};

use super::error::Error;
use super::model::{Location, Ts, TypeRef, Use};

/// Names every module sees without importing them, with the path they stand for.
pub const PRELUDE: &[(&str, &str)] = &[
    ("Vec", "std::vec::Vec"),
    ("Option", "std::option::Option"),
    ("Result", "std::result::Result"),
    ("String", "std::string::String"),
    ("Box", "std::boxed::Box"),
];

/// The types of the app an item holds, and the directions each crosses in.
pub type Reached = Vec<(TypeRef, Use)>;

/// What a path names, seen from a module.
#[derive(Clone)]
pub enum Found {
    /// A struct or enum of the app.
    Item(TypeRef),
    /// A `type` item of the app.
    Alias(Box<Alias>),
    /// An item of another crate, by its full path as `Config` keys them.
    Foreign(String),
}

/// `type Name<P> = T;`
#[derive(Clone)]
pub struct Alias {
    pub module: Vec<String>,
    pub file: Arc<Path>,
    /// The type parameters, in order.
    pub params: Vec<String>,
    pub ty: Type,
}

/// Finds what a path names, from the `use` items and the modules of the app.
pub trait Lookup {
    fn find(&self, module: &[String], path: &syn::Path, at: &Location) -> Result<Found, Error>;
}

/// The module a type is written in, and the type parameters bound while reading an alias.
#[derive(Clone)]
pub struct Scope {
    pub module: Vec<String>,
    pub file: Arc<Path>,
    params: Vec<(String, Ts)>,
    /// Type parameters of a command, which no argument may use.
    unbound: Vec<String>,
}

impl Scope {
    pub fn new(module: Vec<String>, file: impl Into<Arc<Path>>) -> Self {
        Self {
            module,
            file: file.into(),
            params: Vec::new(),
            unbound: Vec::new(),
        }
    }

    pub fn at(&self, node: &impl Spanned) -> Location {
        location(&self.file, node)
    }
}

pub fn location(file: &Arc<Path>, node: &impl Spanned) -> Location {
    Location {
        file: file.clone(),
        line: node.span().start().line,
    }
}

/// A struct or enum of the app, and what the reader learned about it.
#[derive(Clone)]
pub struct TypeDef {
    pub item: Item,
    pub module: Vec<String>,
    pub file: Arc<Path>,
    /// Where a hand-written `impl Serialize` is.
    pub serialize_impl: Option<Location>,
    /// Where a hand-written `impl Deserialize` is.
    pub deserialize_impl: Option<Location>,
}

impl TypeDef {
    pub fn new(item: Item, module: Vec<String>, file: impl Into<Arc<Path>>) -> Self {
        Self {
            item,
            module,
            file: file.into(),
            serialize_impl: None,
            deserialize_impl: None,
        }
    }

    pub fn name(&self) -> String {
        match &self.item {
            Item::Struct(item) => item.ident.to_string(),
            Item::Enum(item) => item.ident.to_string(),
            Item::Union(item) => item.ident.to_string(),
            _ => String::new(),
        }
    }

    pub fn type_ref(&self) -> TypeRef {
        TypeRef {
            module: self.module.clone(),
            name: self.name(),
        }
    }

    pub fn location(&self) -> Location {
        match &self.item {
            Item::Struct(item) => location(&self.file, &item.ident),
            Item::Enum(item) => location(&self.file, &item.ident),
            Item::Union(item) => location(&self.file, &item.ident),
            other => location(&self.file, other),
        }
    }
}

/// A type as source text, for messages.
pub fn render(node: &impl ToTokens) -> String {
    let text = node.to_token_stream().to_string();
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == ' ' {
            let next = chars.peek().copied();
            let previous = out.chars().last();
            let tight =
                |c: Option<char>| matches!(c, Some('<' | '>' | ':' | '&' | '(' | ')' | '[' | ']'));
            if tight(previous) || tight(next) || next == Some(',') {
                if matches!(previous, Some(',')) {
                    out.push(' ');
                }
                continue;
            }
        }
        out.push(ch);
    }
    out
}

pub use command::command;
pub use shape::wire_type;
pub use translate::{TUPLE_ARRAY_MAX, Translator};
