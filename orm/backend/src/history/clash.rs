use std::collections::HashMap;
use std::hash::{DefaultHasher, Hash, Hasher};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value as JsonValue};

use crate::error::Result;
use crate::model::SqlValue;
use crate::value;

use super::rows::StoredRow;
use super::shape::Shape;
use super::written::key_object;

/// Why a change of a step cannot be made to the tables as they are now.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Reason {
    /// What the step changed has been changed since.
    Changed,
    /// Another row has the key or the unique value.
    Taken,
    /// The row it points at is not there.
    Missing,
    /// Rows made since point at the row the step would take away.
    Used,
}

/// One change of a step that meets something else in its place.
#[derive(Clone, Debug, Serialize)]
pub(crate) struct Clash {
    /// Of the clash as it was met: one that is about something else by now has another.
    pub(crate) id: String,
    reason: Reason,
    table: String,
    /// The key's values by column.
    key: JsonValue,
    /// The one column it is about; none when it is about the row.
    column: Option<String>,
    /// What is there: the column's value, or the row, null when there is none.
    now: JsonValue,
    /// What the step would put there.
    step: JsonValue,
    /// The rows in the way, or in use.
    others: Vec<Other>,
}

#[derive(Clone, Debug, Serialize)]
struct Other {
    table: String,
    key: JsonValue,
}

impl Clash {
    pub(crate) fn of_row(
        reason: Reason,
        shape: &Shape,
        key: &[SqlValue],
        now: Option<&StoredRow>,
        step: Option<&StoredRow>,
    ) -> Result<Self> {
        let clash = Self {
            id: String::new(),
            reason,
            table: shape.name.clone(),
            key: key_object(shape, key)?,
            column: None,
            now: now.map_or(Ok(JsonValue::Null), object)?,
            step: step.map_or(Ok(JsonValue::Null), object)?,
            others: Vec::new(),
        };
        Ok(clash.identified())
    }

    pub(crate) fn of_column(
        reason: Reason,
        shape: &Shape,
        key: &[SqlValue],
        column: &str,
        now: &SqlValue,
        step: &SqlValue,
    ) -> Result<Self> {
        let mut clash = Self::of_row(reason, shape, key, None, None)?;
        clash.column = Some(column.to_owned());
        clash.now = value::from_sql(now)?;
        clash.step = value::from_sql(step)?;
        Ok(clash.identified())
    }

    pub(crate) fn with(mut self, others: &[(&Shape, Vec<SqlValue>)]) -> Result<Self> {
        for (shape, key) in others {
            self.others.push(Other {
                table: shape.name.clone(),
                key: key_object(shape, key)?,
            });
        }
        Ok(self.identified())
    }

    fn identified(mut self) -> Self {
        let mut hasher = DefaultHasher::new();
        for part in [&self.key, &self.now, &self.step] {
            part.to_string().hash(&mut hasher);
        }
        self.column.hash(&mut hasher);
        for other in &self.others {
            (&other.table, other.key.to_string()).hash(&mut hasher);
        }
        self.id = format!("{:?}/{}/{:x}", self.reason, self.table, hasher.finish());
        self
    }
}

pub(crate) fn object(row: &StoredRow) -> Result<JsonValue> {
    let mut object = Map::new();
    for (column, held) in row {
        object.insert(column.clone(), value::from_sql(held)?);
    }
    Ok(JsonValue::Object(object))
}

/// Which side of a clash stays.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Keep {
    Now,
    Step,
}

/// What is decided of the clashes ahead of meeting them.
#[derive(Debug)]
pub(crate) enum Choices {
    /// By a clash's id; one not among them is still to be asked.
    Given(HashMap<String, Keep>),
    /// Whatever is there now stays.
    LeaveOut,
}
