use std::collections::HashSet;

use serde::Serialize;
use serde_json::Value as JsonValue;

use crate::error::Result;
use crate::model::SqlValue;

use super::clash::object;
use super::kind::Kind;
use super::net::place;
use super::row_change::RowChange;
use super::rows::StoredRow;
use super::shape::{Shape, Shapes};

/// A row that was written, as an open page is told of it.
#[derive(Clone, Debug, Serialize)]
pub(crate) struct Written {
    table: String,
    kind: Kind,
    /// The key's values by column.
    key: JsonValue,
    /// The columns an update changed.
    columns: Vec<String>,
    #[serde(skip)]
    place: String,
}

impl Written {
    pub(crate) fn new(shape: &Shape, kind: Kind, key: &[SqlValue]) -> Result<Self> {
        Ok(Self {
            table: shape.name.clone(),
            kind,
            key: key_object(shape, key)?,
            columns: Vec::new(),
            place: place(shape, key),
        })
    }

    pub(crate) fn updated<'c>(
        shape: &Shape,
        key: &[SqlValue],
        columns: impl IntoIterator<Item = &'c String>,
    ) -> Result<Self> {
        let mut written = Self::new(shape, Kind::Updated, key)?;
        written.columns = columns.into_iter().cloned().collect();
        Ok(written)
    }

    /// The rows of `changes`. One whose key changed is a row gone and one come.
    pub(crate) fn all(shapes: &Shapes, changes: &[RowChange]) -> Result<Vec<Self>> {
        let mut written = Vec::with_capacity(changes.len());
        for change in changes {
            let Some(shape) = shapes.get(&change.table) else {
                continue;
            };
            let (key, after) = (change.key(&shape.primary), change.key_after(&shape.primary));
            if key != after {
                written.push(Self::new(shape, Kind::Deleted, &key)?);
                written.push(Self::new(shape, Kind::Created, &after)?);
            } else if change.kind == Kind::Updated {
                let columns = change
                    .columns
                    .keys()
                    .filter(|column| !shape.primary.contains(column));
                written.push(Self::updated(shape, &key, columns)?);
            } else {
                written.push(Self::new(shape, change.kind, &key)?);
            }
        }
        Ok(Self::ordered(written))
    }

    /// A key one row gave up and another has now is told gone before it is told come.
    pub(crate) fn ordered(written: Vec<Self>) -> Vec<Self> {
        let come: HashSet<String> = written
            .iter()
            .filter(|row| row.kind != Kind::Deleted)
            .map(|row| row.place.clone())
            .collect();
        let (mut ordered, others): (Vec<Self>, Vec<Self>) = written
            .into_iter()
            .partition(|row| row.kind == Kind::Deleted && come.contains(&row.place));
        ordered.extend(others);
        ordered
    }
}

pub(crate) fn key_object(shape: &Shape, key: &[SqlValue]) -> Result<JsonValue> {
    let key: StoredRow = shape
        .primary
        .iter()
        .cloned()
        .zip(key.iter().cloned())
        .collect();
    object(&key)
}
