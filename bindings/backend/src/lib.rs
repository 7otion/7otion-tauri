//! TypeScript for a Tauri app's commands, the types they carry and its events, read from the
//! app's Rust source without annotations.

#[cfg(feature = "event")]
mod event;
#[cfg(feature = "generate")]
pub mod generate;
#[cfg(feature = "bytes")]
mod with_bytes;

#[cfg(feature = "event")]
pub use event::Event;
#[cfg(feature = "bytes")]
pub use with_bytes::WithBytes;

/// Carries the value of a `WithBytes`, as JSON in percent-encoding since a header is ASCII.
#[cfg(any(feature = "bytes", feature = "generate"))]
const ARGUMENT_HEADER: &str = "argument";
