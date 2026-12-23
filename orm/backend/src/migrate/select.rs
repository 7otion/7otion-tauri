use std::ffi::CString;

use libsqlite3_sys::sqlite3_complete;

/// A view's `SELECT` as SQLite keeps it, without what ends the statement; None when another
/// statement follows it.
pub(super) fn kept_select(sql: &str) -> Option<&str> {
    let end = sql
        .match_indices(';')
        .map(|(at, _)| at)
        .find(|at| is_complete(&sql[..=*at]))
        .unwrap_or(sql.len());
    let (select, rest) = sql.split_at(end);
    let ends_there = rest.is_empty() || is_complete(&format!(";{}", trimmed(rest)));
    ends_there.then(|| trimmed(select))
}

fn trimmed(sql: &str) -> &str {
    sql.trim_end_matches(|end: char| end.is_whitespace() || end == ';')
}

/// Whether nothing but whitespace and comments follows the last `;`, quoted ones aside.
fn is_complete(sql: &str) -> bool {
    // SAFETY: the text is a C string that outlives the call, which reads nothing else.
    CString::new(sql).is_ok_and(|text| unsafe { sqlite3_complete(text.as_ptr()) } != 0)
}
