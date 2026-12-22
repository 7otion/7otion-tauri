#![cfg(feature = "generate")]

mod common;

use common::{file_of, fixture, place, read};
use tauri_7otion_bindings::generate::Error;
use tauri_7otion_bindings::generate::source::Tree;

fn paths(case: &str) -> Vec<(String, String)> {
    let (tree, errors) = Tree::read(&fixture(case));
    assert!(errors.is_empty(), "{errors:?}");
    tree.modules
        .iter()
        .map(|module| {
            (
                module.path.join("::"),
                file_of(&tauri_7otion_bindings::generate::model::Location {
                    file: module.file.clone(),
                    line: 0,
                }),
            )
        })
        .collect()
}

#[test]
fn modules_come_from_files_and_inline_blocks_in_declaration_order() {
    assert_eq!(
        paths("nested"),
        [
            ("", "lib.rs"),
            ("library", "library/mod.rs"),
            ("library::shelf", "library/shelf.rs"),
            ("media", "media.rs"),
            ("media::probe", "media/probe.rs"),
            ("media::codecs", "media.rs"),
        ]
        .map(|(a, b)| (a.to_owned(), b.to_owned()))
    );
}

#[test]
fn main_rs_is_the_root_without_lib_rs() {
    let modules = paths("modules");
    assert_eq!(modules[0], ("".into(), "main.rs".into()));
}

#[test]
fn path_attributes_cfg_modules_and_files_in_inline_modules() {
    assert_eq!(
        paths("modules"),
        [
            ("", "main.rs"),
            ("renamed", "elsewhere/odd.rs"),
            ("inline", "main.rs"),
            ("inline::x", "inline/x.rs"),
        ]
        .map(|(a, b)| (a.to_owned(), b.to_owned()))
    );
}

#[test]
fn only_declared_files_are_read() {
    let api = read("modules").unwrap();
    let names: Vec<_> = api.commands.iter().map(|command| command.path()).collect();
    assert_eq!(names, ["crate::renamed::odd", "crate::inline::x::inner"]);
}

#[test]
fn a_module_without_a_file_names_both_places_tried() {
    let errors = read("missing_module").unwrap_err().0;
    assert_eq!(errors.len(), 1);
    let Error::ModuleMissing { at, name, tried } = &errors[0] else {
        panic!("{}", errors[0])
    };
    assert_eq!(place(at), "lib.rs:2");
    assert_eq!(name, "gone");
    assert!(tried[0].ends_with("gone.rs"));
    assert!(tried[1].ends_with("gone/mod.rs"));
}

#[test]
fn a_module_with_two_files_is_refused() {
    let errors = read("module_twice").unwrap_err().0;
    assert!(matches!(&errors[..], [Error::ModuleTwice { name, .. }] if name == "twice"));
}

#[test]
fn a_file_that_does_not_parse_is_named_with_its_line() {
    let errors = read("parse_error").unwrap_err().0;
    let [Error::Parse { at, .. }] = &errors[..] else {
        panic!("{errors:?}")
    };
    assert_eq!(place(at), "broken.rs:3");
}

#[test]
fn a_folder_without_a_crate_root_is_refused() {
    let errors = read("no_root").unwrap_err().0;
    assert!(matches!(&errors[..], [Error::NoRoot { .. }]));
    assert!(errors[0].to_string().contains("neither lib.rs nor main.rs"));
}
