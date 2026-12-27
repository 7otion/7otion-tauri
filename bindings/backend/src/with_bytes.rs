use std::borrow::Cow;

use percent_encoding::percent_decode;
use serde::Deserialize;
use serde::de::{DeserializeOwned, Error};
use tauri::Runtime;
use tauri::http::HeaderMap;
use tauri::ipc::{CommandArg, CommandItem, InvokeBody, InvokeError};

use crate::ARGUMENT_HEADER;

/// The argument of a command that takes raw bytes, such as a file's, with a value beside them.
/// The generated function takes both, the bytes as a `Uint8Array` that is not turned into JSON.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WithBytes<T> {
    pub value: T,
    pub bytes: Vec<u8>,
}

impl<T: DeserializeOwned> WithBytes<T> {
    fn read(headers: &HeaderMap, body: &InvokeBody) -> serde_json::Result<Self> {
        let value = headers.get(ARGUMENT_HEADER).ok_or_else(|| {
            serde_json::Error::custom("nothing came beside the bytes: call the generated function")
        })?;
        let json = Cow::from(percent_decode(value.as_bytes()));
        Ok(Self {
            value: serde_json::from_slice(&json)?,
            bytes: match body {
                InvokeBody::Raw(bytes) => bytes.clone(),
                // How Tauri sends them where the webview blocks its custom protocol.
                InvokeBody::Json(list) => Vec::deserialize(list)?,
            },
        })
    }
}

impl<'de, T: DeserializeOwned, R: Runtime> CommandArg<'de, R> for WithBytes<T> {
    fn from_command(command: CommandItem<'de, R>) -> Result<Self, InvokeError> {
        Self::read(command.message.headers(), command.message.payload())
            .map_err(|error| tauri::Error::InvalidArgs(command.name, command.key, error).into())
    }
}
