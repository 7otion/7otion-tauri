#![cfg(feature = "generate")]

mod common;

use common::{returns_in, ty, ty_in, ty_in_with};
use tauri_7otion_bindings::generate::model::Ts;
use tauri_7otion_bindings::generate::types::TUPLE_ARRAY_MAX;
use tauri_7otion_bindings::generate::{Config, Container, Error};

#[test]
fn integers_and_floats_are_numbers() {
    for name in [
        "i8", "i16", "i32", "i64", "i128", "isize", "u8", "u16", "u32", "u64", "u128", "usize",
        "f32", "f64",
    ] {
        assert_eq!(ty(name).unwrap(), Ts::Number, "{name}");
    }
    assert_eq!(ty("std::num::NonZeroU32").unwrap(), Ts::Number);
}

#[test]
fn bool_is_boolean() {
    assert_eq!(ty("bool").unwrap(), Ts::Boolean);
}

#[test]
fn text_and_paths_are_strings() {
    for name in [
        "String",
        "&str",
        "&'static str",
        "char",
        "std::string::String",
    ] {
        assert_eq!(ty(name).unwrap(), Ts::String, "{name}");
    }
    let code = "use std::path::{Path, PathBuf};";
    for name in ["PathBuf", "&Path"] {
        assert_eq!(ty_in(code, name).unwrap(), Ts::String, "{name}");
    }
}

#[test]
fn platform_strings_are_refused() {
    let code = "use std::ffi::OsString;";
    for name in ["OsString", "&std::ffi::OsStr"] {
        assert!(
            matches!(ty_in(code, name), Err(Error::Type { .. })),
            "{name}"
        );
    }
}

#[test]
fn option_is_nullable() {
    assert_eq!(ty("Option<u32>").unwrap(), Ts::nullable(Ts::Number));
    assert_eq!(
        ty("std::option::Option<String>").unwrap(),
        Ts::nullable(Ts::String)
    );
}

#[test]
fn lists_slices_arrays_and_sets_are_arrays() {
    let code = "use std::collections::{HashSet, BTreeSet, VecDeque};";
    for name in [
        "Vec<u8>",
        "&[u8]",
        "HashSet<u8>",
        "BTreeSet<u8>",
        "VecDeque<u8>",
    ] {
        assert_eq!(ty_in(code, name).unwrap(), Ts::array(Ts::Number), "{name}");
    }
}

fn tuple(len: usize, ts: Ts) -> Ts {
    Ts::Tuple(vec![ts; len])
}

#[test]
fn a_short_fixed_array_is_a_tuple() {
    assert_eq!(ty("[i32; 4]").unwrap(), tuple(4, Ts::Number));
    assert_eq!(ty("[bool; 1]").unwrap(), tuple(1, Ts::Boolean));
    assert_eq!(
        ty(&format!("[String; {TUPLE_ARRAY_MAX}]")).unwrap(),
        tuple(TUPLE_ARRAY_MAX, Ts::String)
    );
    assert_eq!(ty("&[u8; 2]").unwrap(), tuple(2, Ts::Number));
}

#[test]
fn a_short_fixed_array_is_a_tuple_inside_other_types() {
    let code = "type Place = [i32; 4];";
    assert_eq!(ty_in(code, "Place").unwrap(), tuple(4, Ts::Number));
    assert_eq!(
        ty_in(code, "Option<Place>").unwrap(),
        Ts::nullable(tuple(4, Ts::Number))
    );
    assert_eq!(
        ty_in(code, "Vec<[f64; 2]>").unwrap(),
        Ts::array(tuple(2, Ts::Number))
    );
    assert_eq!(ty("[[u8; 2]; 3]").unwrap(), tuple(3, tuple(2, Ts::Number)));
}

#[test]
fn a_fixed_array_that_is_long_empty_or_of_unwritten_length_is_a_list() {
    let code = "const HEADER: usize = 4;";
    for name in [
        &format!("[u8; {}]", TUPLE_ARRAY_MAX + 1),
        "[u8; 64]",
        "[u8; 0]",
        "[u8; HEADER]",
        "[u8; N]",
        "[u8; 2 + 2]",
    ] {
        assert_eq!(ty_in(code, name).unwrap(), Ts::array(Ts::Number), "{name}");
    }
}

#[test]
fn string_keyed_maps_are_records() {
    let code = "use std::collections::{HashMap, BTreeMap};";
    assert_eq!(
        ty_in(code, "HashMap<String, bool>").unwrap(),
        Ts::record(Ts::String, Ts::Boolean)
    );
    assert_eq!(
        ty_in(code, "BTreeMap<String, Vec<u8>>").unwrap(),
        Ts::record(Ts::String, Ts::array(Ts::Number))
    );
}

#[test]
fn a_map_keyed_by_numbers_has_string_keys() {
    let code = "use std::collections::HashMap;";
    assert_eq!(
        ty_in(code, "HashMap<u32, bool>").unwrap(),
        Ts::record(Ts::String, Ts::Boolean)
    );
}

#[test]
fn a_map_keyed_by_a_type_of_the_app_keeps_it() {
    let code = "use std::collections::HashMap; #[derive(Serialize)] enum Kind { A }";
    assert_eq!(
        ty_in(code, "HashMap<Kind, u8>").unwrap(),
        Ts::record(Ts::named(&[], "Kind"), Ts::Number)
    );
}

#[test]
fn a_map_with_a_hasher_ignores_it() {
    let code = "use std::collections::HashMap;";
    assert_eq!(
        ty_in(code, "HashMap<String, u8, Hasher>").unwrap(),
        Ts::record(Ts::String, Ts::Number)
    );
}

#[test]
fn tuples_are_tuples() {
    assert_eq!(
        ty("(u8, String, bool)").unwrap(),
        Ts::Tuple(vec![Ts::Number, Ts::String, Ts::Boolean])
    );
}

#[test]
fn unit_is_void_as_a_return_and_null_elsewhere() {
    assert_eq!(returns_in("", "()").unwrap(), (Ts::Void, None));
    assert_eq!(ty("Option<()>").unwrap(), Ts::nullable(Ts::Null));
}

#[test]
fn json_values_are_json() {
    assert_eq!(ty("serde_json::Value").unwrap(), Ts::Json);
    assert_eq!(ty_in("use serde_json::Value;", "Value").unwrap(), Ts::Json);
    assert_eq!(
        ty("serde_json::Map<String, serde_json::Value>").unwrap(),
        Ts::record(Ts::String, Ts::Json)
    );
}

#[test]
fn smart_pointers_are_their_inner_type() {
    let code = "use std::sync::Arc; use std::rc::Rc; use std::borrow::Cow;";
    for name in ["Box<u8>", "Arc<u8>", "Rc<u8>", "Box<Arc<u8>>"] {
        assert_eq!(ty_in(code, name).unwrap(), Ts::Number, "{name}");
    }
    assert_eq!(ty_in(code, "Cow<'static, str>").unwrap(), Ts::String);
    assert_eq!(ty("&&u8").unwrap(), Ts::Number);
}

#[test]
fn a_returned_result_resolves_and_rejects() {
    assert_eq!(
        returns_in("", "Result<Vec<u8>, String>").unwrap(),
        (Ts::array(Ts::Number), Some(Ts::String))
    );
    assert_eq!(returns_in("", "u8").unwrap(), (Ts::Number, None));
}

#[test]
fn a_result_alias_is_seen_through() {
    let code = "type Result<T> = std::result::Result<T, String>;";
    assert_eq!(
        returns_in(code, "Result<bool>").unwrap(),
        (Ts::Boolean, Some(Ts::String))
    );
}

#[test]
fn an_alias_is_its_target() {
    let code = "type Ids = Vec<u64>; type Pair<A, B> = (A, B);";
    assert_eq!(ty_in(code, "Ids").unwrap(), Ts::array(Ts::Number));
    assert_eq!(
        ty_in(code, "Pair<bool, Ids>").unwrap(),
        Ts::Tuple(vec![Ts::Boolean, Ts::array(Ts::Number)])
    );
}

#[test]
fn a_type_of_the_app_is_named() {
    let code = "#[derive(Serialize)] struct Entry { id: u64 }";
    assert_eq!(
        ty_in(code, "Vec<Option<Entry>>").unwrap(),
        Ts::array(Ts::nullable(Ts::named(&[], "Entry")))
    );
    assert_eq!(
        ty_in(code, "crate::Entry").unwrap(),
        Ts::named(&[], "Entry")
    );
}

#[test]
fn a_foreign_type_takes_what_config_gives() {
    let config = Config::new("src", "out")
        .extern_type("url::Url", Ts::String)
        .extern_container("indexmap::IndexMap", Container::Map);
    assert_eq!(
        ty_in_with(&config, "use url::Url;", "Url").unwrap(),
        Ts::String
    );
    assert_eq!(
        ty_in_with(&config, "", "indexmap::IndexMap<String, u8>").unwrap(),
        Ts::record(Ts::String, Ts::Number)
    );
}

#[test]
fn core_and_alloc_read_as_std() {
    assert_eq!(
        ty("core::option::Option<u8>").unwrap(),
        Ts::nullable(Ts::Number)
    );
    assert_eq!(ty("alloc::vec::Vec<u8>").unwrap(), Ts::array(Ts::Number));
}

#[test]
fn a_result_of_unit_resolves_with_void() {
    assert_eq!(
        returns_in("", "Result<(), String>").unwrap(),
        (Ts::Void, Some(Ts::String))
    );
}
