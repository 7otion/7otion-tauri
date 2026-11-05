use serde::{Serialize, Serializer};

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error(transparent)]
    Io(#[from] std::io::Error),

    #[error(transparent)]
    Tauri(#[from] tauri::Error),

    #[error("the file is not valid TOML: {0}")]
    Toml(String),

    #[error(transparent)]
    Json(#[from] serde_json::Error),

    #[error(transparent)]
    Trash(#[from] trash::Error),

    #[error("the file has no valid language.id")]
    NoLanguageId,

    #[error("{0} is not a valid language id")]
    InvalidLanguageId(String),

    #[error("the app gave no template: call Builder::template with its English file")]
    NoTemplate,
}

pub type Result<T> = std::result::Result<T, Error>;

impl From<toml::de::Error> for Error {
    fn from(error: toml::de::Error) -> Self {
        let place = error
            .span()
            .map(|span| format!(" (at byte {})", span.start))
            .unwrap_or_default();
        Self::Toml(format!("{}{place}", error.message()))
    }
}

impl Serialize for Error {
    fn serialize<S: Serializer>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}
