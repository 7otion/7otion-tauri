use crate::migrate::{Column, Table, Type};

/// Why a table cannot translate what it says it does, if it cannot.
pub(crate) fn fault(table: &Table) -> Option<String> {
    let columns = table.columns.iter();
    let translated: Vec<&Column> = columns.filter(|column| column.translated).collect();
    if translated.is_empty() {
        return None;
    }
    translated
        .into_iter()
        .find_map(|column| column_fault(table, column).or_else(|| index_fault(table, column)))
        .or_else(|| name_fault(table))
}

fn column_fault(table: &Table, column: &Column) -> Option<String> {
    let why = if column.generated.is_some() {
        "and generated: translate the columns it is computed from"
    } else if column.kind != Type::Text {
        "and not text: declare it with text(), or leave out translated()"
    } else if table.primary.contains(&column.name) {
        "and in the primary key, which is the same in every language: give the table a key of its \
         own, such as id()"
    } else if column.references.is_some() {
        "and references a table: translate the text in the table it points at"
    } else {
        return None;
    };
    Some(format!(
        "column {} of {} is translated {why}",
        column.name, table.name
    ))
}

fn index_fault(table: &Table, column: &Column) -> Option<String> {
    let index = table
        .indexes
        .iter()
        .find(|index| index.columns.len() > 1 && index.columns.contains(&column.name))?;
    Some(format!(
        "the index on {} ({}) holds the translated column {}, and an index of several columns \
         with a translated one is not built yet: index {} alone",
        table.name,
        index.columns.join(", "),
        column.name,
        column.name
    ))
}

/// A `$` sets the names the hidden tables and the view add apart from the app's own.
fn name_fault(table: &Table) -> Option<String> {
    if table.name.contains('$') {
        return Some(format!(
            "table {} has translated columns, so its name cannot hold a $: rename it",
            table.name
        ));
    }
    let column = table
        .columns
        .iter()
        .find(|column| column.name.contains('$'))?;
    Some(format!(
        "table {} has translated columns, so the name of its column {} cannot hold a $: rename it",
        table.name, column.name
    ))
}
