use std::fmt;
use std::fs;
use std::path::Path;

use crate::error::{Error, Result};
use crate::paths::has_extension;

const MAX_ID_LENGTH: usize = 32;
const LANGUAGE_EXTENSION: &str = "toml";

#[derive(Debug, PartialEq)]
pub(crate) struct LanguageId(String);

pub(crate) struct LanguagePack {
    id: LanguageId,
    pub(crate) table: serde_json::Value,
}

impl LanguagePack {
    pub(crate) fn read(path: &Path) -> Result<Self> {
        let table: toml::Table = toml::from_str(&fs::read_to_string(path)?)?;
        let id = table
            .get("language")
            .and_then(|language| language.get("id"))
            .and_then(|id| id.as_str())
            .ok_or(Error::NoLanguageId)
            .and_then(|id| LanguageId::try_from(id.to_owned()))?;
        Ok(Self {
            id,
            table: serde_json::to_value(table)?,
        })
    }

    pub(crate) fn file_name(&self) -> String {
        format!("{}.{LANGUAGE_EXTENSION}", self.id)
    }
}

impl TryFrom<String> for LanguageId {
    type Error = Error;

    fn try_from(id: String) -> Result<Self> {
        let is_valid = !id.is_empty()
            && id.len() <= MAX_ID_LENGTH
            && id
                .chars()
                .all(|letter| letter.is_ascii_alphanumeric() || letter == '-' || letter == '_');
        if !is_valid {
            return Err(Error::InvalidLanguageId(id));
        }
        Ok(Self(id))
    }
}

impl fmt::Display for LanguageId {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

pub(crate) fn list(folder: &Path) -> Result<Vec<serde_json::Value>> {
    let mut packs = Vec::new();
    for entry in fs::read_dir(folder)? {
        let file = entry?.path();
        if !has_extension(&file, LANGUAGE_EXTENSION) {
            continue;
        }
        match LanguagePack::read(&file) {
            Ok(pack) => packs.push(pack.table),
            Err(error) => {
                tracing::warn!(file = %file.display(), "skipped a language file: {error}")
            }
        }
    }
    Ok(packs)
}

pub(crate) fn install(path: &Path, folder: &Path) -> Result<()> {
    let pack = LanguagePack::read(path)?;
    let installed = folder.join(pack.file_name());
    if installed.exists() {
        if installed.canonicalize()? == path.canonicalize()? {
            return Ok(());
        }
        trash::delete(&installed)?;
    }
    fs::copy(path, &installed)?;
    Ok(())
}
