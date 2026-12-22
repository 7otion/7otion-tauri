use std::marker::PhantomData;

use serde::Serialize;
use tauri::{Emitter, Runtime};

/// An event Rust sends to the webview, with the type of its payload. The generator writes an
/// `onName` listener for each `const` of this type.
pub struct Event<T> {
    name: &'static str,
    payload: PhantomData<fn(T)>,
}

impl<T> Event<T> {
    pub const fn new(name: &'static str) -> Self {
        Self {
            name,
            payload: PhantomData,
        }
    }

    pub const fn name(&self) -> &'static str {
        self.name
    }
}

impl<T: Serialize> Event<T> {
    /// Sends the event to every listener, from an `AppHandle`, a window or a webview.
    pub fn emit<R: Runtime>(&self, target: &impl Emitter<R>, payload: T) -> tauri::Result<()> {
        target.emit(self.name, &payload)
    }
}
