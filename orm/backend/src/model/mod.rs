mod dates;
mod executor;
mod field;
mod query;

#[cfg(test)]
mod tests;

pub use dates::{Datetime, Iso, Unix, UnixMs};
pub use executor::{Executor, Row, Transaction};
pub use field::{Field, Json, SqlValue};
pub use query::{Query, create, create_many, delete, delete_many, find, update, update_or_create};
pub use time::OffsetDateTime;
pub use uuid::Uuid;

use crate::error::Result;

pub type Values = Vec<(&'static str, SqlValue)>;

pub trait Model: Sized + Send + Sync + 'static {
    const TABLE: &'static str;
    const COLUMNS: &'static [&'static str];
    const PRIMARY: &'static str;

    fn primary_value(&self) -> SqlValue;
    fn new_key() -> Option<SqlValue>;
    fn stamp(column: &str, at: OffsetDateTime) -> Option<SqlValue>;
    fn from_row(row: Row) -> Result<Self>;
}

pub fn column_name(field: &str) -> &str {
    field.strip_prefix("r#").unwrap_or(field)
}

pub const fn primary_of(fields: &'static [(&'static str, bool)]) -> &'static str {
    let mut index = 0;
    while index < fields.len() {
        if fields[index].1 {
            return fields[index].0;
        }
        index += 1;
    }
    panic!("a model marks one field `= primary`");
}

#[doc(hidden)]
#[macro_export]
macro_rules! __model_primary {
    () => {
        false
    };
    (primary) => {
        true
    };
}

#[macro_export]
macro_rules! model {
    (
        $(#[$meta:meta])*
        $vis:vis $name:ident in $table:literal {
            $($field:ident : $ty:ty $(= $primary:ident)?),+ $(,)?
        }
    ) => {
        $(#[$meta])*
        $vis struct $name {
            $(pub $field: $ty),+
        }

        impl $crate::model::Model for $name {
            const TABLE: &'static str = $table;
            const COLUMNS: &'static [&'static str] = &[$(stringify!($field)),+];
            const PRIMARY: &'static str = $crate::model::primary_of(&[
                $((stringify!($field), $crate::__model_primary!($($primary)?))),+
            ]);

            fn primary_value(&self) -> $crate::model::SqlValue {
                $(
                    if $crate::__model_primary!($($primary)?) {
                        return $crate::model::Field::to_sql(&self.$field);
                    }
                )+
                $crate::model::SqlValue::Null
            }

            fn new_key() -> Option<$crate::model::SqlValue> {
                $(
                    if $crate::__model_primary!($($primary)?) {
                        return <$ty as $crate::model::Field>::new_key();
                    }
                )+
                None
            }

            fn stamp(
                column: &str,
                at: $crate::model::OffsetDateTime,
            ) -> Option<$crate::model::SqlValue> {
                match column {
                    $(stringify!($field) => <$ty as $crate::model::Field>::stamp(at),)+
                    _ => None,
                }
            }

            fn from_row(mut row: $crate::model::Row) -> $crate::Result<Self> {
                Ok(Self {
                    $($field: row.field(stringify!($field))?),+
                })
            }
        }

        #[allow(dead_code)]
        impl $name {
            pub fn query() -> $crate::model::Query<Self> {
                $crate::model::Query::new()
            }

            pub async fn find(
                db: &impl $crate::model::Executor,
                key: impl $crate::model::Field,
            ) -> $crate::Result<Option<Self>> {
                $crate::model::find(db, key).await
            }

            pub async fn create(
                db: &impl $crate::model::Executor,
                values: $crate::model::Values,
            ) -> $crate::Result<Self> {
                $crate::model::create(db, values).await
            }

            pub async fn create_many(
                db: &impl $crate::model::Executor,
                rows: Vec<$crate::model::Values>,
            ) -> $crate::Result<Vec<Self>> {
                $crate::model::create_many(db, rows).await
            }

            pub async fn update_or_create(
                db: &impl $crate::model::Executor,
                find: $crate::model::Values,
                set: $crate::model::Values,
            ) -> $crate::Result<Self> {
                $crate::model::update_or_create(db, find, set).await
            }

            pub async fn update(
                &self,
                db: &impl $crate::model::Executor,
                values: $crate::model::Values,
            ) -> $crate::Result<Self> {
                $crate::model::update(self, db, values).await
            }

            pub async fn delete(&self, db: &impl $crate::model::Executor) -> $crate::Result<()> {
                $crate::model::delete(self, db).await
            }

            pub async fn delete_many(
                db: &impl $crate::model::Executor,
                models: &[Self],
            ) -> $crate::Result<u64> {
                $crate::model::delete_many(db, models).await
            }
        }
    };
}

#[macro_export]
macro_rules! values {
    ($($field:ident : $value:expr),* $(,)?) => {
        vec![$((stringify!($field), $crate::model::Field::to_sql(&$value))),*]
    };
}

#[macro_export]
macro_rules! text_enum {
    (
        $(#[$meta:meta])*
        $vis:vis enum $name:ident {
            $($variant:ident = $text:literal),+ $(,)?
        }
    ) => {
        $(#[$meta])*
        $vis enum $name {
            $($variant),+
        }

        impl $name {
            pub fn as_str(&self) -> &'static str {
                match self {
                    $(Self::$variant => $text),+
                }
            }
        }

        impl $crate::model::Field for $name {
            fn to_sql(&self) -> $crate::model::SqlValue {
                $crate::model::SqlValue::Text(self.as_str().to_owned())
            }

            fn from_sql(
                value: $crate::model::SqlValue,
            ) -> ::std::result::Result<Self, &'static str> {
                match value {
                    $($crate::model::SqlValue::Text(text) if text == $text => Ok(Self::$variant),)+
                    _ => Err(stringify!($name)),
                }
            }
        }

        impl $crate::__private::serde::Serialize for $name {
            fn serialize<S: $crate::__private::serde::Serializer>(
                &self,
                serializer: S,
            ) -> ::std::result::Result<S::Ok, S::Error> {
                serializer.serialize_str(self.as_str())
            }
        }
    };
}
