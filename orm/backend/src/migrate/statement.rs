use std::fmt::{Display, Formatter, Result};

use crate::history::ConvertRow;

/// One thing a migration does to a file.
pub(crate) enum Statement {
    Sql(String),
    Convert { table: String, convert: ConvertRow },
}

impl Display for Statement {
    fn fmt(&self, formatter: &mut Formatter<'_>) -> Result {
        match self {
            Self::Sql(sql) => formatter.write_str(sql),
            Self::Convert { table, .. } => {
                write!(formatter, "-- the history of {table} is converted")
            }
        }
    }
}
