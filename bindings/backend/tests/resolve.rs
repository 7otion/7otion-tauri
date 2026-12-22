#![cfg(feature = "generate")]

mod common;

use common::{place, read, read_with};
use tauri_7otion_bindings::generate::model::{Shape, Ts, TypeRef, Use};
use tauri_7otion_bindings::generate::{Error, Errors};

fn named(path: &[&str], name: &str) -> Ts {
    Ts::Named(TypeRef::new(path, name))
}

#[test]
fn names_resolve_through_crate_super_self_renames_and_groups() {
    let api = read("nested").unwrap();
    let probe = &api.commands[0];
    assert_eq!(probe.returns, named(&["media", "probe"], "Probe"));
    let shelve = &api.commands[1];
    assert_eq!(shelve.args[0].ty, named(&["library"], "Kind"));
    assert_eq!(shelve.returns, named(&["library", "shelf"], "Shelf"));

    let find = |name: &str| api.types.iter().find(|wire| wire.name == name).unwrap();
    let Shape::Struct(fields) = &find("Probe").shape else {
        panic!("a struct")
    };
    assert_eq!(fields[0].ty, named(&["media", "codecs"], "Codec"));
    assert_eq!(fields[1].ty, named(&["library", "shelf"], "Shelf"));
    assert_eq!(fields[2].ty, named(&["library"], "Kind"));
    assert_eq!(
        find("Shelf").shape,
        Shape::Struct(vec![tauri_7otion_bindings::generate::model::Field {
            name: "size".into(),
            key: "size".into(),
            ty: Ts::Number,
            optional: false,
            docs: None,
        }])
    );
}

#[test]
fn re_exports_and_globs_reach_the_definition() {
    let api = read("reexport").unwrap();
    assert_eq!(
        api.commands[0].returns,
        Ts::array(named(&["model", "entry"], "Entry"))
    );
    assert_eq!(
        api.commands[1].returns,
        Ts::record(Ts::String, named(&["model", "entry"], "Tag"))
    );
    let names: Vec<_> = api.types.iter().map(|wire| wire.name.as_str()).collect();
    assert_eq!(names, ["Entry", "Tag"]);
}

#[test]
fn aliases_resolve_in_their_own_module() {
    let api = read_with("aliases", |config| {
        config.type_as("error::Failure", Ts::String)
    })
    .unwrap();
    let ids = Ts::array(Ts::nullable(named(&["ids"], "Id")));
    let command = &api.commands[0];
    assert_eq!(command.args[0].ty, ids);
    assert_eq!(command.args[1].ty, Ts::Json);
    assert_eq!(command.returns, ids);
    assert_eq!(command.rejects, Some(named(&["error"], "Failure")));
    let failure = api.types.iter().find(|w| w.name == "Failure").unwrap();
    assert_eq!(failure.shape, Shape::Alias(Ts::String));
    let id = api.types.iter().find(|w| w.name == "Id").unwrap();
    assert_eq!(id.shape, Shape::Alias(Ts::Number));
    assert_eq!(id.used, Use::BOTH);
}

#[test]
fn a_hand_written_serialize_is_found_in_the_source() {
    let Errors(errors) = read("aliases").unwrap_err();
    let [Error::HandWritten { at, impl_at, .. }] = &errors[..] else {
        panic!("{errors:?}")
    };
    assert_eq!(place(at), "error.rs:2");
    assert_eq!(place(impl_at), "error.rs:4");
}

#[test]
fn an_unknown_name_is_named_with_its_place() {
    let Errors(errors) = read("unresolved").unwrap_err();
    assert_eq!(errors.len(), 2, "{errors:?}");
    let Error::Unresolved {
        at, name, macros, ..
    } = &errors[0]
    else {
        panic!("{}", errors[0])
    };
    assert_eq!(
        (place(at).as_str(), name.as_str()),
        ("lib.rs:11", "Missing")
    );
    assert!(*macros);
    let text = errors[1].to_string();
    assert!(text.contains("lib.rs:14: Thing names no type"), "{text}");
    assert!(text.contains("Config::type_as"), "{text}");
}

#[test]
fn a_type_a_macro_makes_is_given_by_type_as() {
    let Errors(errors) =
        read_with("unresolved", |config| config.type_as("Thing", Ts::Null)).unwrap_err();
    assert!(matches!(&errors[..], [Error::Unresolved { name, .. }] if name == "Missing"));
}
