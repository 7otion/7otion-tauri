use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

#[derive(Serialize)]
struct Page {
    rows: Vec<Option<Row>>,
}

#[derive(Serialize)]
struct Row {
    cells: BTreeMap<String, Cell>,
}

#[derive(Serialize, Deserialize)]
struct Cell(Box<str>);

#[derive(Serialize)]
struct Unused;

#[derive(Deserialize)]
struct Query {
    first: Cell,
}

#[tauri::command]
fn page(query: Query) -> Page {
    todo!()
}
