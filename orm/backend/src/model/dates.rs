use serde::{Serialize, Serializer};
use time::format_description::well_known::Rfc3339;
use time::{OffsetDateTime, UtcOffset};

use super::field::{Field, SqlValue};

/// Milliseconds since 1970, a `DateStorage::UnixMs` column.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(transparent)]
pub struct UnixMs(pub i64);

/// Whole seconds since 1970, a `DateStorage::Unix` column.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(transparent)]
pub struct Unix(pub i64);

/// ISO 8601 text, a `DateStorage::Iso` column. Stored to the millisecond.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Iso(pub OffsetDateTime);

/// `YYYY-MM-DD HH:MM:SS` in UTC, a `DateStorage::Datetime` column. Stored to the millisecond.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Datetime(pub OffsetDateTime);

impl UnixMs {
    pub fn now() -> Self {
        OffsetDateTime::now_utc().into()
    }
}

impl From<OffsetDateTime> for UnixMs {
    fn from(at: OffsetDateTime) -> Self {
        Self(at.unix_timestamp() * 1000 + i64::from(at.millisecond()))
    }
}

impl Field for UnixMs {
    fn to_sql(&self) -> SqlValue {
        SqlValue::Integer(self.0)
    }

    fn from_sql(value: SqlValue) -> Result<Self, &'static str> {
        match value {
            SqlValue::Integer(milliseconds) => Ok(Self(milliseconds)),
            _ => Err("milliseconds since 1970"),
        }
    }

    fn stamp(at: OffsetDateTime) -> Option<SqlValue> {
        Some(Self::from(at).to_sql())
    }
}

impl Unix {
    pub fn now() -> Self {
        OffsetDateTime::now_utc().into()
    }
}

impl From<OffsetDateTime> for Unix {
    fn from(at: OffsetDateTime) -> Self {
        Self(at.unix_timestamp())
    }
}

impl Field for Unix {
    fn to_sql(&self) -> SqlValue {
        SqlValue::Integer(self.0)
    }

    fn from_sql(value: SqlValue) -> Result<Self, &'static str> {
        match value {
            SqlValue::Integer(seconds) => Ok(Self(seconds)),
            _ => Err("seconds since 1970"),
        }
    }

    fn stamp(at: OffsetDateTime) -> Option<SqlValue> {
        Some(Self::from(at).to_sql())
    }
}

impl Iso {
    pub fn now() -> Self {
        OffsetDateTime::now_utc().into()
    }

    fn text(&self) -> String {
        let at = self.0.to_offset(UtcOffset::UTC);
        format!("{}T{}.{:03}Z", day(at), clock(at), at.millisecond())
    }
}

impl From<OffsetDateTime> for Iso {
    fn from(at: OffsetDateTime) -> Self {
        Self(at.truncate_to_millisecond())
    }
}

impl Field for Iso {
    fn to_sql(&self) -> SqlValue {
        SqlValue::Text(self.text())
    }

    fn from_sql(value: SqlValue) -> Result<Self, &'static str> {
        let SqlValue::Text(text) = value else {
            return Err("an ISO 8601 date");
        };
        parsed(&text).map(Self).ok_or("an ISO 8601 date")
    }

    fn stamp(at: OffsetDateTime) -> Option<SqlValue> {
        Some(Self::from(at).to_sql())
    }
}

impl Serialize for Iso {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.text())
    }
}

impl Datetime {
    pub fn now() -> Self {
        OffsetDateTime::now_utc().into()
    }

    /// Whole seconds as `datetime('now')` writes them, so the two compare equal as text.
    fn text(&self) -> String {
        let at = self.0.to_offset(UtcOffset::UTC);
        let seconds = format!("{} {}", day(at), clock(at));
        match at.millisecond() {
            0 => seconds,
            milliseconds => format!("{seconds}.{milliseconds:03}"),
        }
    }
}

impl From<OffsetDateTime> for Datetime {
    fn from(at: OffsetDateTime) -> Self {
        Self(at.truncate_to_millisecond())
    }
}

impl Field for Datetime {
    fn to_sql(&self) -> SqlValue {
        SqlValue::Text(self.text())
    }

    fn from_sql(value: SqlValue) -> Result<Self, &'static str> {
        let SqlValue::Text(text) = value else {
            return Err("a date and time in UTC");
        };
        text.split_once(' ')
            .and_then(|(day, clock)| parsed(&format!("{day}T{clock}Z")))
            .map(Self)
            .ok_or("a date and time in UTC")
    }

    fn stamp(at: OffsetDateTime) -> Option<SqlValue> {
        Some(Self::from(at).to_sql())
    }
}

impl Serialize for Datetime {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.text())
    }
}

fn parsed(text: &str) -> Option<OffsetDateTime> {
    let at = OffsetDateTime::parse(text, &Rfc3339).ok()?;
    Some(at.to_offset(UtcOffset::UTC))
}

fn day(at: OffsetDateTime) -> String {
    format!(
        "{:04}-{:02}-{:02}",
        at.year(),
        u8::from(at.month()),
        at.day()
    )
}

fn clock(at: OffsetDateTime) -> String {
    format!("{:02}:{:02}:{:02}", at.hour(), at.minute(), at.second())
}
