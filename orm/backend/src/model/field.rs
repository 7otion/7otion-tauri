use std::ops::{Deref, DerefMut};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::de::DeserializeOwned;
use serde::{Serialize, Serializer};
use sqlx::query::Query;
use sqlx::sqlite::{Sqlite, SqliteArguments, SqliteValueRef};
use sqlx::{TypeInfo, Value, ValueRef};
use uuid::Uuid;

use crate::error::Result;

#[derive(Clone, Debug, PartialEq)]
pub enum SqlValue {
    Null,
    Integer(i64),
    Real(f64),
    Text(String),
    Blob(Vec<u8>),
}

impl SqlValue {
    pub(crate) fn bind<'q>(
        self,
        query: Query<'q, Sqlite, SqliteArguments<'q>>,
    ) -> Query<'q, Sqlite, SqliteArguments<'q>> {
        match self {
            Self::Null => query.bind(None::<String>),
            Self::Integer(integer) => query.bind(integer),
            Self::Real(real) => query.bind(real),
            Self::Text(text) => query.bind(text),
            Self::Blob(bytes) => query.bind(bytes),
        }
    }

    pub(crate) fn read(value: SqliteValueRef<'_>) -> Result<Self> {
        if value.is_null() {
            return Ok(Self::Null);
        }
        let storage = value.type_info().name().to_owned();
        let owned = ValueRef::to_owned(&value);
        Ok(match storage.as_str() {
            "INTEGER" => Self::Integer(owned.try_decode()?),
            "REAL" => Self::Real(owned.try_decode()?),
            "BLOB" => Self::Blob(owned.try_decode()?),
            _ => Self::Text(owned.try_decode()?),
        })
    }
}

pub trait Field: Sized {
    fn to_sql(&self) -> SqlValue;
    fn from_sql(value: SqlValue) -> std::result::Result<Self, &'static str>;

    /// The primary key of a new row given none; without one the database fills it.
    fn new_key() -> Option<SqlValue> {
        None
    }
}

impl Field for i64 {
    fn to_sql(&self) -> SqlValue {
        SqlValue::Integer(*self)
    }

    fn from_sql(value: SqlValue) -> std::result::Result<Self, &'static str> {
        match value {
            SqlValue::Integer(integer) => Ok(integer),
            _ => Err("an integer"),
        }
    }
}

impl Field for i32 {
    fn to_sql(&self) -> SqlValue {
        SqlValue::Integer(i64::from(*self))
    }

    fn from_sql(value: SqlValue) -> std::result::Result<Self, &'static str> {
        match value {
            SqlValue::Integer(integer) => integer.try_into().map_err(|_| "a 32-bit integer"),
            _ => Err("an integer"),
        }
    }
}

impl Field for f64 {
    fn to_sql(&self) -> SqlValue {
        SqlValue::Real(*self)
    }

    fn from_sql(value: SqlValue) -> std::result::Result<Self, &'static str> {
        match value {
            SqlValue::Real(real) => Ok(real),
            SqlValue::Integer(integer) => Ok(integer as f64),
            _ => Err("a number"),
        }
    }
}

impl Field for bool {
    fn to_sql(&self) -> SqlValue {
        SqlValue::Integer(i64::from(*self))
    }

    fn from_sql(value: SqlValue) -> std::result::Result<Self, &'static str> {
        match value {
            SqlValue::Integer(integer) => Ok(integer != 0),
            _ => Err("a boolean"),
        }
    }
}

impl Field for String {
    fn to_sql(&self) -> SqlValue {
        SqlValue::Text(self.clone())
    }

    fn from_sql(value: SqlValue) -> std::result::Result<Self, &'static str> {
        match value {
            SqlValue::Text(text) => Ok(text),
            _ => Err("text"),
        }
    }
}

impl Field for &str {
    fn to_sql(&self) -> SqlValue {
        SqlValue::Text((*self).to_owned())
    }

    fn from_sql(_: SqlValue) -> std::result::Result<Self, &'static str> {
        Err("owned text")
    }
}

impl Field for Uuid {
    fn to_sql(&self) -> SqlValue {
        SqlValue::Text(self.to_string())
    }

    /// Only the form it is stored in, since SQLite tells another one apart.
    fn from_sql(value: SqlValue) -> std::result::Result<Self, &'static str> {
        match value {
            SqlValue::Text(text) => Uuid::parse_str(&text)
                .ok()
                .filter(|uuid| uuid.to_string() == text)
                .ok_or("a UUID in small letters"),
            _ => Err("a UUID"),
        }
    }

    fn new_key() -> Option<SqlValue> {
        Some(Uuid::now_v7().to_sql())
    }
}

impl Field for Vec<u8> {
    fn to_sql(&self) -> SqlValue {
        SqlValue::Blob(self.clone())
    }

    fn from_sql(value: SqlValue) -> std::result::Result<Self, &'static str> {
        match value {
            SqlValue::Blob(bytes) => Ok(bytes),
            _ => Err("a blob"),
        }
    }
}

impl<T: Field> Field for Option<T> {
    fn to_sql(&self) -> SqlValue {
        self.as_ref().map_or(SqlValue::Null, Field::to_sql)
    }

    fn from_sql(value: SqlValue) -> std::result::Result<Self, &'static str> {
        match value {
            SqlValue::Null => Ok(None),
            value => T::from_sql(value).map(Some),
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Json<T>(pub T);

impl<T: Serialize + DeserializeOwned> Field for Json<T> {
    fn to_sql(&self) -> SqlValue {
        SqlValue::Text(serde_json::to_string(&self.0).unwrap_or_else(|_| "null".to_owned()))
    }

    fn from_sql(value: SqlValue) -> std::result::Result<Self, &'static str> {
        match value {
            SqlValue::Text(text) => serde_json::from_str(&text).map(Json).map_err(|_| "JSON"),
            _ => Err("JSON text"),
        }
    }
}

impl<T: Serialize> Serialize for Json<T> {
    fn serialize<S: Serializer>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error> {
        self.0.serialize(serializer)
    }
}

impl<T> Deref for Json<T> {
    type Target = T;

    fn deref(&self) -> &T {
        &self.0
    }
}

impl<T> DerefMut for Json<T> {
    fn deref_mut(&mut self) -> &mut T {
        &mut self.0
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(transparent)]
pub struct UnixMs(pub i64);

impl UnixMs {
    pub fn now() -> Self {
        let elapsed = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default();
        Self(i64::try_from(elapsed.as_millis()).unwrap_or(i64::MAX))
    }
}

impl Field for UnixMs {
    fn to_sql(&self) -> SqlValue {
        SqlValue::Integer(self.0)
    }

    fn from_sql(value: SqlValue) -> std::result::Result<Self, &'static str> {
        match value {
            SqlValue::Integer(milliseconds) => Ok(Self(milliseconds)),
            _ => Err("milliseconds since 1970"),
        }
    }
}
