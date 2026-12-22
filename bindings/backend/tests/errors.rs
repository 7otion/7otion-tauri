#![cfg(feature = "generate")]

mod common;

use common::{at, ty, ty_in, wire};
use tauri_7otion_bindings::generate::Error;
use tauri_7otion_bindings::generate::model::Use;

fn serde_refusal(code: &str, name: &str, used: Use) -> (String, String, usize) {
    match wire(code, name, used) {
        Err(Error::Serde {
            attribute, on, at, ..
        }) => (attribute, on, at.line),
        Err(other) => panic!("another error: {other}"),
        Ok(_) => panic!("no error"),
    }
}

#[test]
fn flatten_is_refused_with_the_field() {
    let code = r#"
        #[derive(Serialize)]
        struct Outer {
            a: u8,
            #[serde(flatten)]
            inner: Inner,
        }
    "#;
    assert_eq!(
        serde_refusal(code, "Outer", Use::OUTPUT),
        ("flatten".into(), "Outer.inner".into(), 5)
    );
}

#[test]
fn an_untagged_enum_refuses_a_variant_that_is_not_a_newtype() {
    let code = r#"
        #[derive(Serialize)]
        #[serde(untagged)]
        enum Merge { Joined(String), Pair(String, String) }
    "#;
    assert_eq!(
        serde_refusal(code, "Merge", Use::OUTPUT),
        ("untagged".into(), "Merge::Pair".into(), 4)
    );
}

#[test]
fn an_untagged_variant_that_holds_other_than_one_value_is_refused() {
    for variant in ["B", "B(u8, u8)", "B { b: u8 }", "B()"] {
        let code = format!(
            r#"
            #[derive(Serialize)]
            enum Merge {{ A, #[serde(untagged)] {variant} }}
            "#
        );
        assert_eq!(
            serde_refusal(&code, "Merge", Use::OUTPUT),
            ("untagged".into(), "Merge::B".into(), 3),
            "{variant}"
        );
    }
    let code = "#[derive(Serialize)] enum Merge { A, #[serde(untagged)] B }";
    let text = wire(code, "Merge", Use::OUTPUT).unwrap_err().to_string();
    assert!(
        text.starts_with("src/lib.rs:1: #[serde(untagged)] on Merge::B"),
        "{text}"
    );
    assert!(text.contains("newtype variant"), "{text}");
}

#[test]
fn with_and_its_halves_are_refused() {
    for attribute in ["with", "serialize_with", "deserialize_with"] {
        let code = format!(
            r#"
            #[derive(Serialize)]
            struct Timed {{ #[serde({attribute} = "seconds")] at: u64 }}
            "#
        );
        assert_eq!(
            serde_refusal(&code, "Timed", Use::OUTPUT),
            (attribute.into(), "Timed.at".into(), 3)
        );
    }
}

#[test]
fn one_sided_skips_and_renames_are_refused() {
    for attribute in ["skip_serializing", "skip_deserializing"] {
        let code = format!("#[derive(Serialize)] struct A {{ #[serde({attribute})] b: u8 }}");
        assert_eq!(serde_refusal(&code, "A", Use::OUTPUT).0, attribute);
    }
    let code = r#"#[derive(Serialize)] struct A { #[serde(rename(serialize = "x"))] b: u8 }"#;
    assert_eq!(serde_refusal(code, "A", Use::OUTPUT).0, "rename");
}

#[test]
fn an_unknown_serde_attribute_is_refused() {
    let code = r#"#[derive(Serialize)] #[serde(remote = "Other")] struct A { b: u8 }"#;
    assert_eq!(serde_refusal(code, "A", Use::OUTPUT).0, "remote");
}

#[test]
fn a_generic_wire_type_is_refused() {
    let code = r#"
        #[derive(Serialize)]
        struct Page<T> { items: Vec<T> }
    "#;
    assert!(matches!(
        wire(code, "Page", Use::OUTPUT),
        Err(Error::Generic { name, at: place }) if name == "Page" && place == at(3)
    ));
    assert!(matches!(
        ty_in(code, "Page<u8>"),
        Err(Error::Generic { name, .. }) if name == "Page"
    ));
}

#[test]
fn a_lifetime_is_not_a_generic() {
    let code = r#"
        #[derive(Serialize)]
        struct View<'a> { name: &'a str }
    "#;
    assert!(wire(code, "View", Use::OUTPUT).is_ok());
}

#[test]
fn a_hand_written_serialize_needs_type_as() {
    let code = r#"
        #[derive(Debug)]
        enum AppError { Custom(String) }

        impl serde::Serialize for AppError {
            fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> { todo!() }
        }
    "#;
    match wire(code, "AppError", Use::OUTPUT) {
        Err(Error::HandWritten {
            name,
            trait_name,
            impl_at,
            at: place,
        }) => {
            assert_eq!(name, "AppError");
            assert_eq!(trait_name, "Serialize");
            assert_eq!(place, at(3));
            assert_eq!(impl_at, at(5));
        }
        other => panic!("{:?}", other.map(|_| ())),
    }
}

#[test]
fn a_type_without_the_derive_its_direction_needs_is_refused() {
    let code = "#[derive(Deserialize)] struct Only { a: u8 }";
    assert!(wire(code, "Only", Use::INPUT).is_ok());
    assert!(matches!(
        wire(code, "Only", Use::OUTPUT),
        Err(Error::NoSerde {
            trait_name: "Serialize",
            ..
        })
    ));
}

#[test]
fn a_type_read_and_written_differently_is_refused() {
    let code = r#"
        #[derive(Serialize, Deserialize)]
        #[serde(try_from = "String")]
        struct Path { parts: Vec<String> }
    "#;
    assert!(wire(code, "Path", Use::INPUT).is_ok());
    assert!(wire(code, "Path", Use::OUTPUT).is_ok());
    assert!(matches!(
        wire(code, "Path", Use::BOTH),
        Err(Error::Directions { .. })
    ));
}

#[test]
fn a_union_is_refused() {
    let code = "#[derive(Serialize)] union Bits { a: u32, b: f32 }";
    assert!(matches!(
        wire(code, "Bits", Use::OUTPUT),
        Err(Error::Shape { .. })
    ));
}

#[test]
fn a_tuple_variant_cannot_be_tagged_internally() {
    let code = r#"
        #[derive(Serialize)]
        #[serde(tag = "t")]
        enum A { B(u8, u8) }
    "#;
    assert!(matches!(
        wire(code, "A", Use::OUTPUT),
        Err(Error::Shape { at: place, .. }) if place == at(4)
    ));
    let code = r#"
        #[derive(Serialize)]
        #[serde(tag = "t")]
        enum A { B(u8) }
    "#;
    assert!(matches!(
        wire(code, "A", Use::OUTPUT),
        Err(Error::Shape { .. })
    ));
}

#[test]
fn a_foreign_type_without_config_is_refused() {
    assert!(matches!(
        ty("std::time::Duration"),
        Err(Error::Foreign { path, .. }) if path == "std::time::Duration"
    ));
}

#[test]
fn an_unknown_name_is_refused() {
    assert!(matches!(
        ty("Missing"),
        Err(Error::Unresolved { name, .. }) if name == "Missing"
    ));
}

#[test]
fn a_result_outside_a_return_is_refused() {
    assert!(matches!(
        ty("Vec<Result<u8, String>>"),
        Err(Error::Type { .. })
    ));
}

#[test]
fn types_that_are_not_data_are_refused() {
    for name in [
        "fn(u8) -> u8",
        "impl Fn()",
        "Box<dyn Send>",
        "*const u8",
        "!",
        "ty!()",
        "<Vec<u8> as IntoIterator>::Item",
    ] {
        assert!(
            matches!(ty(name), Err(Error::Type { .. })),
            "{name}: {:?}",
            ty(name).map(|_| ())
        );
    }
}

#[test]
fn a_map_keyed_by_a_list_is_refused() {
    assert!(matches!(
        ty_in("use std::collections::HashMap;", "HashMap<Vec<u8>, u8>"),
        Err(Error::Type { .. })
    ));
}

#[test]
fn a_container_with_the_wrong_number_of_arguments_is_refused() {
    assert!(matches!(ty("Vec<u8, u8>"), Err(Error::Type { .. })));
}

#[test]
fn a_message_names_the_place_and_what_to_do() {
    let error = ty("std::time::Duration").unwrap_err();
    let text = error.to_string();
    assert!(text.starts_with("src/lib.rs:1: "), "{text}");
    assert!(text.contains("Config::extern_type"), "{text}");
    let error = ty("Vec<Result<u8, String>>").unwrap_err();
    assert!(
        error.to_string().contains("`Result<u8, String>`"),
        "{error}"
    );
}
