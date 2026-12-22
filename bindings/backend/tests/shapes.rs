#![cfg(feature = "generate")]

mod common;

use common::{at, config, wire, wire_reached_with, wire_with};
use tauri_7otion_bindings::generate::model::{
    Enum, Field, Shape, Tagging, Ts, TypeRef, Use, Variant, VariantData,
};

fn field(name: &str, key: &str, ty: Ts) -> Field {
    Field {
        name: name.into(),
        key: key.into(),
        ty,
        optional: false,
        docs: None,
    }
}

fn variant(name: &str, key: &str, data: VariantData) -> Variant {
    Variant {
        name: name.into(),
        key: key.into(),
        data,
        docs: None,
    }
}

fn units(names: &[(&str, &str)]) -> Vec<Variant> {
    names
        .iter()
        .map(|(name, key)| variant(name, key, VariantData::Unit))
        .collect()
}

#[test]
fn a_struct_with_named_fields_is_an_object() {
    let code = r#"
        /// One file.
        #[derive(Serialize)]
        struct Probe {
            /// Bytes.
            size: u64,
            name: Option<String>,
        }
    "#;
    let wire = wire(code, "Probe", Use::OUTPUT).unwrap();
    assert_eq!(wire.name, "Probe");
    assert_eq!(wire.location, at(4));
    assert_eq!(wire.docs.as_deref(), Some("One file."));
    assert_eq!(wire.used, Use::OUTPUT);
    let Shape::Struct(fields) = wire.shape else {
        panic!("a struct")
    };
    assert_eq!(fields[0].docs.as_deref(), Some("Bytes."));
    assert_eq!(fields[0].key, "size");
    assert_eq!(fields[1], field("name", "name", Ts::nullable(Ts::String)));
}

#[test]
fn rename_all_and_rename_set_the_keys() {
    let code = r#"
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Found { file_path: String, #[serde(rename = "TITLE")] title: String, r#type: u8 }
    "#;
    assert_eq!(
        wire(code, "Found", Use::OUTPUT).unwrap().shape,
        Shape::Struct(vec![
            field("file_path", "filePath", Ts::String),
            field("title", "TITLE", Ts::String),
            field("type", "type", Ts::Number),
        ])
    );
}

#[test]
fn a_rename_with_the_same_name_both_ways_is_a_rename() {
    let code = r#"
        #[derive(Serialize)]
        struct Found { #[serde(rename(serialize = "x", deserialize = "x"))] y: u8 }
    "#;
    assert_eq!(
        wire(code, "Found", Use::OUTPUT).unwrap().shape,
        Shape::Struct(vec![field("y", "x", Ts::Number)])
    );
}

#[test]
fn skipped_fields_and_variants_are_left_out() {
    let code = r#"
        #[derive(Serialize)]
        struct Held { kept: u8, #[serde(skip)] cache: Vec<u8> }
        #[derive(Serialize)]
        enum Mode { On, #[serde(skip)] Hidden, Off }
    "#;
    assert_eq!(
        wire(code, "Held", Use::OUTPUT).unwrap().shape,
        Shape::Struct(vec![field("kept", "kept", Ts::Number)])
    );
    assert_eq!(
        wire(code, "Mode", Use::OUTPUT).unwrap().shape,
        Shape::Enum(Enum {
            tagging: Tagging::External,
            variants: units(&[("On", "On"), ("Off", "Off")]),
        })
    );
}

#[test]
fn a_skipped_field_of_a_foreign_type_is_never_translated() {
    let code = r#"
        #[derive(Serialize)]
        struct Held { kept: u8, #[serde(skip)] handle: std::process::Child }
    "#;
    assert!(wire(code, "Held", Use::OUTPUT).is_ok());
}

#[test]
fn a_default_field_is_optional_when_read_from_the_webview() {
    let code = r#"
        #[derive(Serialize, Deserialize)]
        struct Request { url: String, #[serde(default)] headers: Vec<String> }
    "#;
    let Shape::Struct(input) = wire(code, "Request", Use::INPUT).unwrap().shape else {
        panic!("a struct")
    };
    assert!(!input[0].optional);
    assert!(input[1].optional);
    let Shape::Struct(output) = wire(code, "Request", Use::OUTPUT).unwrap().shape else {
        panic!("a struct")
    };
    assert!(!output[1].optional);
}

#[test]
fn a_container_default_makes_every_field_optional_as_input() {
    let code = r#"
        #[derive(Deserialize)]
        #[serde(default)]
        struct Options { a: u8, b: bool }
    "#;
    let Shape::Struct(fields) = wire(code, "Options", Use::INPUT).unwrap().shape else {
        panic!("a struct")
    };
    assert!(fields.iter().all(|field| field.optional));
}

#[test]
fn a_field_skipped_when_empty_is_optional_when_written() {
    let code = r#"
        #[derive(Serialize)]
        struct Out { #[serde(skip_serializing_if = "Option::is_none")] note: Option<String> }
    "#;
    let Shape::Struct(fields) = wire(code, "Out", Use::OUTPUT).unwrap().shape else {
        panic!("a struct")
    };
    assert!(fields[0].optional);
}

#[test]
fn try_from_and_from_are_the_type_read() {
    let code = r#"
        #[derive(Deserialize)]
        #[serde(try_from = "String")]
        struct SafePath(PathBuf);
        #[derive(Deserialize)]
        #[serde(from = "u32")]
        struct Seconds { value: u32 }
    "#;
    assert_eq!(
        wire(code, "SafePath", Use::INPUT).unwrap().shape,
        Shape::Alias(Ts::String)
    );
    assert_eq!(
        wire(code, "Seconds", Use::INPUT).unwrap().shape,
        Shape::Alias(Ts::Number)
    );
}

#[test]
fn into_is_the_type_written() {
    let code = r#"
        #[derive(Serialize, Clone)]
        #[serde(into = "String")]
        struct Code { major: u8 }
    "#;
    assert_eq!(
        wire(code, "Code", Use::OUTPUT).unwrap().shape,
        Shape::Alias(Ts::String)
    );
}

#[test]
fn a_type_read_and_written_alike_crosses_both_ways() {
    let code = r#"
        #[derive(Serialize, Deserialize)]
        #[serde(try_from = "String", into = "String")]
        struct Name(String);
    "#;
    let wire = wire(code, "Name", Use::BOTH).unwrap();
    assert_eq!(wire.shape, Shape::Alias(Ts::String));
    assert_eq!(wire.used, Use::BOTH);
}

#[test]
fn newtype_tuple_and_unit_structs() {
    let code = r#"
        #[derive(Serialize)] struct Id(u64);
        #[derive(Serialize)] struct Pair(u8, String);
        #[derive(Serialize)] struct Nothing;
        #[derive(Serialize)] #[serde(transparent)] struct Wrapped { inner: Vec<u8> }
    "#;
    assert_eq!(
        wire(code, "Id", Use::OUTPUT).unwrap().shape,
        Shape::Alias(Ts::Number)
    );
    assert_eq!(
        wire(code, "Pair", Use::OUTPUT).unwrap().shape,
        Shape::Alias(Ts::Tuple(vec![Ts::Number, Ts::String]))
    );
    assert_eq!(
        wire(code, "Nothing", Use::OUTPUT).unwrap().shape,
        Shape::Alias(Ts::Null)
    );
    assert_eq!(
        wire(code, "Wrapped", Use::OUTPUT).unwrap().shape,
        Shape::Alias(Ts::array(Ts::Number))
    );
}

#[test]
fn a_short_fixed_array_is_a_tuple_in_a_field_and_a_newtype() {
    let code = r#"
        #[derive(Serialize)] struct Place([i32; 4]);
        #[derive(Serialize)] struct Window { place: [i32; 4], corners: Option<[Place; 2]> }
    "#;
    let four = Ts::Tuple(vec![Ts::Number; 4]);
    assert_eq!(
        wire(code, "Place", Use::OUTPUT).unwrap().shape,
        Shape::Alias(four.clone())
    );
    assert_eq!(
        wire(code, "Window", Use::OUTPUT).unwrap().shape,
        Shape::Struct(vec![
            field("place", "place", four),
            field(
                "corners",
                "corners",
                Ts::nullable(Ts::Tuple(vec![Ts::named(&[], "Place"); 2]))
            ),
        ])
    );
}

#[test]
fn an_enum_of_unit_variants_is_a_set_of_names() {
    let code = r#"
        #[derive(Deserialize)]
        #[serde(rename_all = "snake_case")]
        enum Sort { DateAdded, Relevance, #[serde(rename = "views")] MostViewed }
    "#;
    assert_eq!(
        wire(code, "Sort", Use::INPUT).unwrap().shape,
        Shape::Enum(Enum {
            tagging: Tagging::External,
            variants: units(&[
                ("DateAdded", "date_added"),
                ("Relevance", "relevance"),
                ("MostViewed", "views")
            ]),
        })
    );
}

#[test]
fn an_untagged_newtype_variant_adds_its_type_to_the_names() {
    let code = r#"
        #[derive(Serialize, Deserialize)]
        #[serde(rename_all = "snake_case")]
        enum FailureKind {
            Error,
            TimedOut,
            #[serde(rename = "no")]
            Refused,
            #[serde(untagged, rename = "ignored")]
            Other(String),
        }
    "#;
    let expected = Shape::Enum(Enum {
        tagging: Tagging::External,
        variants: vec![
            variant("Error", "error", VariantData::Unit),
            variant("TimedOut", "timed_out", VariantData::Unit),
            variant("Refused", "no", VariantData::Unit),
            variant("Other", "ignored", VariantData::Untagged(Ts::String)),
        ],
    });
    for used in [Use::INPUT, Use::OUTPUT, Use::BOTH] {
        assert_eq!(wire(code, "FailureKind", used).unwrap().shape, expected);
    }
}

#[test]
fn untagged_on_the_enum_is_untagged_on_every_variant() {
    let whole = r#"
        #[derive(Serialize, Deserialize)]
        #[serde(untagged)]
        enum Size { Bytes(u64), Named(String) }
    "#;
    let each = r#"
        #[derive(Serialize, Deserialize)]
        enum Size { #[serde(untagged)] Bytes(u64), #[serde(untagged)] Named(String) }
    "#;
    let expected = Shape::Enum(Enum {
        tagging: Tagging::External,
        variants: vec![
            variant("Bytes", "Bytes", VariantData::Untagged(Ts::Number)),
            variant("Named", "Named", VariantData::Untagged(Ts::String)),
        ],
    });
    for code in [whole, each] {
        assert_eq!(wire(code, "Size", Use::BOTH).unwrap().shape, expected);
    }
}

#[test]
fn untagged_variants_follow_tagged_variants_with_data() {
    let code = r#"
        #[derive(Serialize)] struct Detail { code: u16 }
        #[derive(Serialize)]
        #[serde(tag = "kind")]
        enum Reply {
            Ok,
            Failed { reason: String },
            #[serde(untagged)]
            Code(u16),
            #[serde(untagged)]
            Raw(Detail),
        }
    "#;
    let (wire, reached) = wire_reached_with(&config(), code, "Reply", Use::OUTPUT).unwrap();
    assert_eq!(
        wire.shape,
        Shape::Enum(Enum {
            tagging: Tagging::Internal { tag: "kind".into() },
            variants: vec![
                variant("Ok", "Ok", VariantData::Unit),
                variant(
                    "Failed",
                    "Failed",
                    VariantData::Struct(vec![field("reason", "reason", Ts::String)])
                ),
                variant("Code", "Code", VariantData::Untagged(Ts::Number)),
                variant(
                    "Raw",
                    "Raw",
                    VariantData::Untagged(Ts::named(&[], "Detail"))
                ),
            ],
        })
    );
    assert_eq!(reached, vec![(TypeRef::new(&[], "Detail"), Use::OUTPUT)]);
}

#[test]
fn other_is_the_variant_under_its_own_name() {
    let code = r#"
        #[derive(Serialize, Deserialize)]
        #[serde(rename_all = "lowercase")]
        enum Codec { Hevc, Av1, #[serde(other)] Unknown }
    "#;
    assert_eq!(
        wire(code, "Codec", Use::BOTH).unwrap().shape,
        Shape::Enum(Enum {
            tagging: Tagging::External,
            variants: units(&[("Hevc", "hevc"), ("Av1", "av1"), ("Unknown", "unknown")]),
        })
    );
}

#[test]
fn an_internally_tagged_enum() {
    let code = r#"
        #[derive(Serialize)]
        struct Opened { path: String }
        #[derive(Serialize)]
        #[serde(tag = "state", rename_all = "snake_case")]
        enum Play {
            Idle,
            Playing { position: f64, #[serde(rename = "len")] length: f64 },
            Opened(Opened),
        }
    "#;
    let (wire, reached) = wire_reached_with(&config(), code, "Play", Use::OUTPUT).unwrap();
    assert_eq!(
        wire.shape,
        Shape::Enum(Enum {
            tagging: Tagging::Internal {
                tag: "state".into()
            },
            variants: vec![
                variant("Idle", "idle", VariantData::Unit),
                variant(
                    "Playing",
                    "playing",
                    VariantData::Struct(vec![
                        field("position", "position", Ts::Number),
                        field("length", "len", Ts::Number),
                    ])
                ),
                variant(
                    "Opened",
                    "opened",
                    VariantData::Newtype(Ts::named(&[], "Opened"))
                ),
            ],
        })
    );
    assert_eq!(reached, vec![(TypeRef::new(&[], "Opened"), Use::OUTPUT)]);
}

#[test]
fn an_adjacently_tagged_enum() {
    let code = r#"
        #[derive(Serialize)]
        #[serde(tag = "kind", content = "data")]
        enum Message { Text(String), Pair(u8, u8), Ping }
    "#;
    assert_eq!(
        wire(code, "Message", Use::OUTPUT).unwrap().shape,
        Shape::Enum(Enum {
            tagging: Tagging::Adjacent {
                tag: "kind".into(),
                content: "data".into()
            },
            variants: vec![
                variant("Text", "Text", VariantData::Newtype(Ts::String)),
                variant(
                    "Pair",
                    "Pair",
                    VariantData::Tuple(vec![Ts::Number, Ts::Number])
                ),
                variant("Ping", "Ping", VariantData::Unit),
            ],
        })
    );
}

#[test]
fn an_externally_tagged_enum_with_data() {
    let code = r#"
        #[derive(Serialize)]
        #[serde(rename_all = "lowercase", rename_all_fields = "camelCase")]
        enum Event { Started, Moved { new_place: u32 }, Failed(String) }
    "#;
    assert_eq!(
        wire(code, "Event", Use::OUTPUT).unwrap().shape,
        Shape::Enum(Enum {
            tagging: Tagging::External,
            variants: vec![
                variant("Started", "started", VariantData::Unit),
                variant(
                    "Moved",
                    "moved",
                    VariantData::Struct(vec![field("new_place", "newPlace", Ts::Number)])
                ),
                variant("Failed", "failed", VariantData::Newtype(Ts::String)),
            ],
        })
    );
}

#[test]
fn a_variant_rename_all_names_its_fields() {
    let code = r#"
        #[derive(Serialize)]
        enum Event { #[serde(rename_all = "SCREAMING_SNAKE_CASE")] Moved { new_place: u32 } }
    "#;
    let Shape::Enum(shape) = wire(code, "Event", Use::OUTPUT).unwrap().shape else {
        panic!("an enum")
    };
    assert_eq!(
        shape.variants[0].data,
        VariantData::Struct(vec![field("new_place", "NEW_PLACE", Ts::Number)])
    );
}

#[test]
fn the_types_a_wire_type_holds_cross_its_way() {
    let code = r#"
        #[derive(Serialize, Deserialize)]
        struct Outer { a: Vec<Option<Inner>>, b: Other }
        #[derive(Serialize, Deserialize)] struct Inner;
        #[derive(Serialize, Deserialize)] struct Other;
    "#;
    let (_, reached) = wire_reached_with(&config(), code, "Outer", Use::BOTH).unwrap();
    assert_eq!(
        reached,
        vec![
            (TypeRef::new(&[], "Inner"), Use::INPUT),
            (TypeRef::new(&[], "Other"), Use::INPUT),
            (TypeRef::new(&[], "Inner"), Use::OUTPUT),
            (TypeRef::new(&[], "Other"), Use::OUTPUT),
        ]
    );
}

#[test]
fn type_as_names_a_type_written_by_hand() {
    let code = r#"
        enum AppError { Io(std::io::Error) }
        impl serde::Serialize for AppError {}
    "#;
    let config = config().type_as("AppError", Ts::String);
    let wire = wire_with(&config, code, "AppError", Use::OUTPUT).unwrap();
    assert_eq!(wire.shape, Shape::Alias(Ts::String));
    let config = common::config().type_as("crate::AppError", Ts::Verbatim("`E${number}`".into()));
    assert_eq!(
        wire_with(&config, code, "AppError", Use::OUTPUT)
            .unwrap()
            .shape,
        Shape::Alias(Ts::Verbatim("`E${number}`".into()))
    );
}

#[test]
fn harmless_serde_attributes_are_accepted() {
    let code = r#"
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields, bound(deserialize = "T: Clone"), expecting = "a thing")]
        struct Thing { #[serde(alias = "old")] name: String }
    "#;
    assert!(wire(code, "Thing", Use::INPUT).is_ok());
}
