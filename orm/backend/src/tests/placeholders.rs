//! Which param each placeholder of a statement takes.

use serde_json::{Value as JsonValue, json};

use super::{TempDirectory, open, run};
use crate::Code;

/// Runs `sql` with `params` on a file of its own: its columns and rows, or its error's code and message.
fn answer(
    name: &str,
    sql: &str,
    params: Vec<JsonValue>,
) -> Result<(Vec<String>, Vec<Vec<JsonValue>>), (Code, String)> {
    let directory = TempDirectory::new(name);
    run(async {
        let (handle, database) = open(&directory.databases(), None).await;
        match database.run(handle, sql, params, None).await {
            Ok(answer) => Ok((answer.columns, answer.rows)),
            Err(failure) => Err((failure.error.code(), failure.error.to_string())),
        }
    })
}

#[test]
fn a_plain_placeholder_comes_after_the_largest_number_before_it() {
    let one_two_three = || vec![json!("one"), json!("two"), json!("three")];
    let cases = [
        ("SELECT ?1, ?", json!(["one", "two"]), 2),
        ("SELECT ?1, ?1, ?", json!(["one", "one", "two"]), 2),
        ("SELECT ?, ?3, ?1", json!(["one", "three", "one"]), 3),
        ("SELECT ?2, ?, ?1", json!(["two", "three", "one"]), 3),
        ("SELECT '?', ?1 /* ? */, ?", json!(["?", "one", "two"]), 2),
        ("SELECT ?, ?, ?", json!(["one", "two", "three"]), 3),
    ];
    for (index, (sql, expected, count)) in cases.into_iter().enumerate() {
        let params = one_two_three().into_iter().take(count).collect();
        let (_, rows) = answer(&format!("mixed-{index}"), sql, params).unwrap();
        assert_eq!(json!(rows[0]), expected, "{sql}");
    }
}

#[test]
fn the_params_of_several_statements_follow_one_another() {
    let directory = TempDirectory::new("mixed-several");
    run(async {
        let (handle, database) = open(&directory.databases(), None).await;
        let params = vec![json!("one"), json!("two"), json!("three")];
        let sql = "SELECT ?1, ?; SELECT ?, 'x'";
        let answer = database.run(handle, sql, params, None).await.unwrap();
        assert_eq!(json!(answer.rows), json!([["one", "two"], ["three", "x"]]));
    });
}

#[test]
fn a_column_is_named_by_the_statement_as_it_was_written() {
    let (columns, _) = answer("named", "SELECT ?1, ?", vec![json!(1), json!(2)]).unwrap();
    assert_eq!(columns, ["?1", "?"]);
}

#[test]
fn a_placeholder_no_param_can_be_given_to_is_refused() {
    for (index, placeholder) in ["$0", ":name", "@name", "$name"].into_iter().enumerate() {
        let sql = format!("SELECT {placeholder}");
        let (code, message) = answer(&format!("names-{index}"), &sql, vec![json!(1)]).unwrap_err();
        assert_eq!(code, Code::Value, "{sql}: {message}");
        assert!(message.contains(placeholder), "{sql}: {message}");
    }
}
