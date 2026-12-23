use crate::model::SqlValue;

use super::rows::StoredRow;
use super::shape::Shape;

/// What a plan does to a row.
#[derive(Clone, Debug)]
pub(crate) enum Want {
    Create(StoredRow),
    /// The columns to set.
    Change(StoredRow),
    Remove,
    /// Removes the row and does to those pointing at it what their relations say.
    RemoveWithPointing,
}

impl Want {
    pub(crate) fn removes(&self) -> bool {
        matches!(self, Self::Remove | Self::RemoveWithPointing)
    }
}

/// One row of a plan.
#[derive(Debug)]
pub(crate) struct Item<'s> {
    pub(crate) shape: &'s Shape,
    /// The key the row has now, or is to be created under.
    pub(crate) key: Vec<SqlValue>,
    pub(crate) now: Option<StoredRow>,
    pub(crate) want: Want,
    /// Decided against: the row stays as it is.
    pub(crate) is_left: bool,
}

impl Item<'_> {
    /// The row as the plan leaves it; none when it is gone.
    pub(crate) fn result(&self) -> Option<StoredRow> {
        if self.is_left {
            return self.now.clone();
        }
        match &self.want {
            Want::Create(row) => Some(row.clone()),
            Want::Change(set) => {
                let mut row = self.now.clone().unwrap_or_default();
                row.extend(set.clone());
                Some(row)
            }
            Want::Remove | Want::RemoveWithPointing => None,
        }
    }

    /// Whether the plan sets one of `columns`.
    pub(crate) fn sets_any(&self, columns: &[String]) -> bool {
        match &self.want {
            Want::Create(_) => true,
            Want::Change(set) => columns.iter().any(|column| set.contains_key(column)),
            Want::Remove | Want::RemoveWithPointing => false,
        }
    }

    pub(crate) fn empty(&mut self, columns: &[String]) {
        if let Want::Create(row) | Want::Change(row) = &mut self.want {
            for column in columns {
                row.insert(column.clone(), SqlValue::Null);
            }
        }
    }

    /// Leaves `columns` as they are now, and the row with them when nothing else is set or it is
    /// not there.
    pub(crate) fn leave(&mut self, columns: &[String]) {
        if let Want::Change(set) = &mut self.want {
            set.retain(|column, _| !columns.contains(column));
            self.is_left = set.is_empty();
        } else {
            self.is_left = true;
        }
    }
}
