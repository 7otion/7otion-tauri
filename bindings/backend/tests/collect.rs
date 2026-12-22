#![cfg(feature = "generate")]

mod common;

use common::{place, read};
use tauri_7otion_bindings::generate::model::{Shape, Ts, TypeRef, Use};
use tauri_7otion_bindings::generate::{Error, Errors};

#[test]
fn every_command_is_collected_in_source_order() {
    let api = read("nested").unwrap();
    let paths: Vec<_> = api.commands.iter().map(|c| c.path()).collect();
    assert_eq!(paths, ["crate::probe", "crate::library::shelve"]);
    assert_eq!(api.commands[1].module, ["library"]);
}

#[test]
fn wire_types_are_in_source_order() {
    let api = read("nested").unwrap();
    let names: Vec<_> = api.types.iter().map(|w| w.type_ref().path()).collect();
    assert_eq!(
        names,
        [
            "library::Kind",
            "library::shelf::Shelf",
            "media::probe::Probe",
            "media::codecs::Codec"
        ]
    );
}

#[test]
fn a_type_reachable_only_through_a_list_of_options_is_collected() {
    let api = read("reach").unwrap();
    let names: Vec<_> = api.types.iter().map(|w| w.name.as_str()).collect();
    assert_eq!(names, ["Page", "Row", "Cell", "Query"]);
    let row = api.types.iter().find(|w| w.name == "Row").unwrap();
    let Shape::Struct(fields) = &row.shape else {
        panic!("a struct")
    };
    assert_eq!(
        fields[0].ty,
        Ts::record(Ts::String, Ts::Named(TypeRef::new(&[], "Cell")))
    );
}

#[test]
fn a_type_takes_the_directions_of_every_path_to_it() {
    let api = read("reach").unwrap();
    let used = |name: &str| api.types.iter().find(|w| w.name == name).unwrap().used;
    assert_eq!(used("Page"), Use::OUTPUT);
    assert_eq!(used("Query"), Use::INPUT);
    assert_eq!(used("Cell"), Use::BOTH);
    let cell = api.types.iter().find(|w| w.name == "Cell").unwrap();
    assert_eq!(cell.shape, Shape::Alias(Ts::String));
}

#[test]
fn directions_meet_across_commands() {
    let api = read("directions").unwrap();
    let settings = api.types.iter().find(|w| w.name == "Settings").unwrap();
    assert_eq!(settings.used, Use::BOTH);
    let Shape::Struct(fields) = &settings.shape else {
        panic!("a struct")
    };
    assert_eq!(fields[0].key, "volumeLevel");
    assert!(fields[0].optional);
    let inner = api.types.iter().find(|w| w.name == "Inner").unwrap();
    assert_eq!(inner.used, Use::BOTH);
    let checked = api.types.iter().find(|w| w.name == "Checked").unwrap();
    assert_eq!(
        (checked.used, &checked.shape),
        (Use::INPUT, &Shape::Alias(Ts::String))
    );
}

#[test]
fn two_wire_types_with_one_name_are_refused_with_both_places() {
    let Errors(errors) = read("collision").unwrap_err();
    let [
        Error::Collision {
            what,
            name,
            first,
            second,
        },
    ] = &errors[..]
    else {
        panic!("{errors:?}")
    };
    assert_eq!((*what, name.as_str()), ("type", "Found"));
    assert_eq!(place(first), "a.rs:2");
    assert_eq!(place(second), "b.rs:2");
    let text = errors[0].to_string();
    assert!(text.contains("a.rs:2") && text.contains("b.rs:2"), "{text}");
}

#[test]
fn events_are_collected_with_their_payloads() {
    let api = read("events").unwrap();
    assert_eq!(api.events.len(), 2);
    let pace = &api.events[0];
    assert_eq!(pace.constant, "JOB_PACE");
    assert_eq!(pace.name, "job-pace");
    assert_eq!(pace.payload, Ts::Named(TypeRef::new(&["jobs"], "Pace")));
    assert_eq!(
        pace.docs.as_deref(),
        Some("The pace of the job queue changed.")
    );
    assert_eq!(place(&pace.location), "lib.rs:6");
    let done = &api.events[1];
    assert_eq!(
        (done.name.as_str(), &done.module[..]),
        ("job-done", &["jobs".to_owned()][..])
    );
    assert_eq!(done.payload, Ts::Null);
    let pace_type = api.types.iter().find(|w| w.name == "Pace").unwrap();
    assert_eq!(pace_type.used, Use::OUTPUT);
}

#[test]
fn an_event_name_must_be_written_out() {
    let Errors(errors) = read("event_value").unwrap_err();
    let [Error::Event { at, name, .. }] = &errors[..] else {
        panic!("{errors:?}")
    };
    assert_eq!(
        (place(at).as_str(), name.as_str()),
        ("lib.rs:5", "COMPUTED")
    );
}

#[test]
fn two_commands_with_one_name_are_refused() {
    let Errors(errors) = read("command_twice").unwrap_err();
    let [
        Error::Collision {
            what,
            first,
            second,
            ..
        },
    ] = &errors[..]
    else {
        panic!("{errors:?}")
    };
    assert_eq!(*what, "command");
    assert_eq!(
        (place(first).as_str(), place(second).as_str()),
        ("lib.rs:3", "lib.rs:8")
    );
}
