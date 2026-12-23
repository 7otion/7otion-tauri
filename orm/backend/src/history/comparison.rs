use crate::migrate::quote;
use crate::model::SqlValue;

/// How SQLite compares a column with a value: which type it takes the value for, and whether it
/// tells the case of A-Z apart.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Comparison {
    pub(crate) affinity: Affinity,
    pub(crate) is_nocase: bool,
}

#[derive(Clone, Copy, Debug)]
pub(crate) enum Affinity {
    Integer,
    Real,
    Text,
    /// Takes every value for what it is.
    None,
}

impl Affinity {
    /// Of a type a STRICT table may declare.
    pub(crate) fn of(declared: &str) -> Self {
        match declared.to_ascii_uppercase().as_str() {
            "INT" | "INTEGER" => Self::Integer,
            "REAL" => Self::Real,
            "TEXT" => Self::Text,
            _ => Self::None,
        }
    }
}

impl Comparison {
    /// One value for all that are equal in the column.
    pub(crate) fn folded(self, value: &SqlValue) -> SqlValue {
        match (self.affinity, value) {
            (Affinity::Integer, SqlValue::Text(text)) => text
                .trim()
                .parse()
                .map_or_else(|_| value.clone(), SqlValue::Integer),
            (Affinity::Real, SqlValue::Text(text)) => text
                .trim()
                .parse()
                .map_or_else(|_| value.clone(), SqlValue::Real),
            (Affinity::Real, SqlValue::Integer(integer)) => SqlValue::Real(*integer as f64),
            (Affinity::Text, SqlValue::Integer(integer)) => SqlValue::Text(integer.to_string()),
            (_, SqlValue::Text(text)) if self.is_nocase => {
                SqlValue::Text(text.to_ascii_lowercase())
            }
            _ => value.clone(),
        }
    }

    /// The condition that `column` holds the value bound to it.
    pub(crate) fn equal(self, column: &str) -> String {
        let collation = if self.is_nocase {
            " COLLATE NOCASE"
        } else {
            ""
        };
        format!("{} = ?{collation}", quote(column))
    }
}
