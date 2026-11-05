use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use crate::error::Error;
use crate::pack::{self, LanguageId, LanguagePack};

static FOLDERS: AtomicU32 = AtomicU32::new(0);

struct TempFolder(PathBuf);

impl TempFolder {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!(
            "7otion-localization-{}-{}",
            std::process::id(),
            FOLDERS.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }

    fn write(&self, name: &str, text: &str) -> PathBuf {
        let path = self.0.join(name);
        fs::write(&path, text).unwrap();
        path
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempFolder {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

const RUSSIAN: &str =
    "[language]\nid = \"ru\"\nname = \"Русский\"\nlocale = \"ru\"\n\n[menu]\nquit = \"Выйти\"\n";

#[test]
fn language_ids_are_short_and_plain() {
    for id in ["ru", "pt-BR", "zh_Hant", &"a".repeat(32)] {
        assert!(LanguageId::try_from(id.to_owned()).is_ok(), "{id}");
    }
    for id in ["", "e n", "../ru", "ru.toml", &"a".repeat(33)] {
        assert!(
            matches!(
                LanguageId::try_from(id.to_owned()),
                Err(Error::InvalidLanguageId(_))
            ),
            "{id}"
        );
    }
}

#[test]
fn a_pack_reads_its_id_and_table() {
    let folder = TempFolder::new();
    let pack = LanguagePack::read(&folder.write("any-name.toml", RUSSIAN)).unwrap();
    assert_eq!(pack.file_name(), "ru.toml");
    assert_eq!(pack.table["menu"]["quit"], "Выйти");
}

#[test]
fn a_file_without_a_language_id_is_refused() {
    let folder = TempFolder::new();
    let path = folder.write("x.toml", "[menu]\nquit = \"Quit\"\n");
    assert!(matches!(
        LanguagePack::read(&path),
        Err(Error::NoLanguageId)
    ));
}

#[test]
fn a_toml_error_does_not_echo_the_file() {
    let folder = TempFolder::new();
    let path = folder.write("x.toml", "secret = \"opens here\nnever closed");
    let message = LanguagePack::read(&path).err().unwrap().to_string();
    assert!(
        message.starts_with("the file is not valid TOML"),
        "{message}"
    );
    assert!(!message.contains("secret"), "{message}");
    assert!(!message.contains("opens here"), "{message}");
}

#[test]
fn listing_skips_other_files_and_broken_packs() {
    let folder = TempFolder::new();
    folder.write("ru.toml", RUSSIAN);
    folder.write("notes.txt", "not a pack");
    folder.write("broken.toml", "[menu]\nquit = \"Quit\"\n");
    let packs = pack::list(folder.path()).unwrap();
    assert_eq!(packs.len(), 1);
    assert_eq!(packs[0]["language"]["id"], "ru");
}

#[test]
fn installing_copies_the_file_under_its_id() {
    let source = TempFolder::new();
    let languages = TempFolder::new();
    let path = source.write("my translation.toml", RUSSIAN);
    pack::install(&path, languages.path()).unwrap();
    assert_eq!(
        fs::read_to_string(languages.path().join("ru.toml")).unwrap(),
        RUSSIAN
    );
    assert!(path.exists());
}

#[test]
fn installing_the_installed_file_keeps_it() {
    let languages = TempFolder::new();
    let installed = languages.write("ru.toml", RUSSIAN);
    pack::install(&installed, languages.path()).unwrap();
    assert_eq!(fs::read_to_string(&installed).unwrap(), RUSSIAN);
}
