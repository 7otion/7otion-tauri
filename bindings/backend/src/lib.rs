//! TypeScript for a Tauri app's commands, the types they carry and its events, read from the
//! app's Rust source without annotations.

#[cfg(feature = "event")]
mod event;
#[cfg(feature = "generate")]
pub mod generate;

#[cfg(feature = "event")]
pub use event::Event;
