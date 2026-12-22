#![cfg(feature = "generate")]

use tauri_7otion_bindings::generate::serde::Case;

const CASES: &[(&str, &str, &str)] = &[
    ("lowercase", "veryTasty", "very_tasty"),
    ("UPPERCASE", "VERYTASTY", "VERY_TASTY"),
    ("PascalCase", "VeryTasty", "VeryTasty"),
    ("camelCase", "veryTasty", "veryTasty"),
    ("snake_case", "very_tasty", "very_tasty"),
    ("SCREAMING_SNAKE_CASE", "VERY_TASTY", "VERY_TASTY"),
    ("kebab-case", "very-tasty", "very-tasty"),
    ("SCREAMING-KEBAB-CASE", "VERY-TASTY", "VERY-TASTY"),
];

#[test]
fn variants_are_renamed_as_serde_renames_them() {
    for (name, variant, _) in CASES {
        let case = Case::parse(name).unwrap();
        let expected = if *name == "lowercase" {
            "verytasty"
        } else {
            variant
        };
        assert_eq!(case.variant("VeryTasty"), expected, "{name}");
    }
}

#[test]
fn fields_are_renamed_as_serde_renames_them() {
    for (name, _, field) in CASES {
        let case = Case::parse(name).unwrap();
        let expected = match *name {
            "PascalCase" => "VeryTasty",
            "camelCase" => "veryTasty",
            _ => field,
        };
        assert_eq!(case.field("very_tasty"), expected, "{name}");
    }
}

#[test]
fn an_unknown_case_is_none() {
    assert_eq!(Case::parse("Title Case"), None);
}

#[test]
fn digits_and_single_letters_follow_serde() {
    assert_eq!(Case::Snake.variant("H264Main"), "h264_main");
    assert_eq!(Case::Camel.field("level_2_name"), "level2Name");
    assert_eq!(Case::Snake.variant("A"), "a");
}
