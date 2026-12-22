use std::fmt;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use super::model::Location;

/// Why the generator stopped. Each says where, and what to change.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{}: {source}", path.display())]
    Io {
        path: PathBuf,
        source: std::io::Error,
    },

    #[error("{at}: {message}: the file must parse as Rust")]
    Parse { at: Location, message: String },

    #[error("{}: holds neither lib.rs nor main.rs: give Config the crate's src folder", dir.display())]
    NoRoot { dir: PathBuf },

    #[error(
        "{at}: module {name} has no file at {}: add the file, or put #[cfg] on a module that is not always built",
        .tried.iter().map(|path| path.display().to_string()).collect::<Vec<_>>().join(" or ")
    )]
    ModuleMissing {
        at: Location,
        name: String,
        tried: Vec<PathBuf>,
    },

    #[error("{at}: module {name} is both {} and {}: remove one", first.display(), second.display())]
    ModuleTwice {
        at: Location,
        name: String,
        first: Arc<Path>,
        second: Arc<Path>,
    },

    #[error("{at}: #[path] inside an inline module is not read: give the module its own file")]
    PathInInlineModule { at: Location },

    #[error("{at}: #[serde({attribute})] on {on} has no TypeScript form: {help}")]
    Serde {
        at: Location,
        attribute: String,
        on: String,
        help: &'static str,
    },

    #[error(
        "{at}: {name} has type parameters, which TypeScript would have to guess: \
         give the wire type concrete field types"
    )]
    Generic { at: Location, name: String },

    #[error("{at}: `{ty}` cannot cross to TypeScript: {help}")]
    Type {
        at: Location,
        ty: String,
        help: &'static str,
    },

    #[error(
        "{at}: `{path}` comes from another crate and has no TypeScript: \
         give it one with Config::extern_type"
    )]
    Foreign { at: Location, path: String },

    #[error("{at}: {name} names no type, module or import in {module}{}", hint(*.macros))]
    Unresolved {
        at: Location,
        name: String,
        module: String,
        /// The module invokes macros at its top level, which may define the name.
        macros: bool,
    },

    #[error(
        "{at}: {name} implements {trait_name} by hand at {impl_at}: \
         name it in Config::type_as with the TypeScript it reads or writes"
    )]
    HandWritten {
        at: Location,
        name: String,
        trait_name: &'static str,
        impl_at: Location,
    },

    #[error(
        "{at}: {name} crosses {direction} but does not derive {trait_name}: \
         derive it, or name the type in Config::type_as"
    )]
    NoSerde {
        at: Location,
        name: String,
        direction: &'static str,
        trait_name: &'static str,
    },

    #[error(
        "{at}: {name} reads from the webview in another shape than it writes to it, and \
         TypeScript has one type for it: make them the same, or give each direction its own type"
    )]
    Directions { at: Location, name: String },

    #[error("{at}: {name}: {help}")]
    Shape {
        at: Location,
        name: String,
        help: &'static str,
    },

    #[error("{at}: command {name}: {help}")]
    Command {
        at: Location,
        name: String,
        help: &'static str,
    },

    #[error("{at}: event {name}: {help}")]
    Event {
        at: Location,
        name: String,
        help: &'static str,
    },

    #[error(
        "{at}: module {name} would be written to {name}.ts, a file the generator writes for \
         itself: rename the module"
    )]
    ReservedFile { at: Location, name: String },

    #[error(
        "{first}: {what} {name} is also defined at {second}: rename one, \
         TypeScript needs one name per {what}"
    )]
    Collision {
        what: &'static str,
        name: String,
        first: Location,
        second: Location,
    },
}

fn hint(macros: bool) -> &'static str {
    if macros {
        ": import it, or if a macro there defines it, name it in Config::type_as"
    } else {
        ": import it, or if it comes from another crate, give it with Config::extern_type"
    }
}

impl Error {
    /// The first place the error names.
    pub fn location(&self) -> Option<&Location> {
        match self {
            Self::Io { .. } | Self::NoRoot { .. } => None,
            Self::Collision { first, .. } => Some(first),
            Self::Parse { at, .. }
            | Self::ModuleMissing { at, .. }
            | Self::ModuleTwice { at, .. }
            | Self::PathInInlineModule { at }
            | Self::Serde { at, .. }
            | Self::Generic { at, .. }
            | Self::Type { at, .. }
            | Self::Foreign { at, .. }
            | Self::Unresolved { at, .. }
            | Self::HandWritten { at, .. }
            | Self::NoSerde { at, .. }
            | Self::Directions { at, .. }
            | Self::Shape { at, .. }
            | Self::Command { at, .. }
            | Self::Event { at, .. }
            | Self::ReservedFile { at, .. } => Some(at),
        }
    }
}

/// Every error one run found, in source order.
#[derive(Debug)]
pub struct Errors(pub Vec<Error>);

impl fmt::Display for Errors {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        for (index, error) in self.0.iter().enumerate() {
            if index > 0 {
                writeln!(f)?;
            }
            write!(f, "{error}")?;
        }
        Ok(())
    }
}

impl std::error::Error for Errors {}

impl From<Error> for Errors {
    fn from(error: Error) -> Self {
        Self(vec![error])
    }
}
