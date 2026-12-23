use std::collections::HashMap;

use crate::model::SqlValue;

use super::kind::Kind;
use super::row_change::{Change, RowChange};
use super::shape::Shapes;

/// What a run of changes comes to: one change per row, from what it was before the first to what
/// it was after the last. A row created and deleted again is in none.
pub(crate) struct Net<'s> {
    shapes: &'s Shapes,
    changes: Vec<Option<RowChange>>,
    /// Where each row's change is, by the row's table and the key it has by now.
    places: HashMap<String, usize>,
}

impl<'s> Net<'s> {
    pub(crate) fn of(
        shapes: &'s Shapes,
        changes: impl IntoIterator<Item = RowChange>,
    ) -> Vec<RowChange> {
        let mut net = Self {
            shapes,
            changes: Vec::new(),
            places: HashMap::new(),
        };
        for change in changes {
            net.add(change);
        }
        net.changes.into_iter().flatten().collect()
    }

    fn add(&mut self, change: RowChange) {
        let primary = self.shapes.primary(&change.table);
        let key = place(&change.table, &change.key(primary));
        let key_after = place(&change.table, &change.key_after(primary));

        let earlier = self.places.remove(&key).and_then(|at| {
            let change = self.changes[at].take()?;
            Some((at, change))
        });
        let (at, merged) = match earlier {
            Some((at, earlier)) => (at, merge(earlier, change)),
            None => {
                self.changes.push(None);
                (self.changes.len() - 1, Some(change))
            }
        };
        if merged.is_some() {
            self.places.insert(key_after, at);
        }
        self.changes[at] = merged;
    }
}

/// None when the two leave the row as it was: not there.
fn merge(earlier: RowChange, later: RowChange) -> Option<RowChange> {
    let kind = match (earlier.kind, later.kind) {
        (Kind::Created, Kind::Deleted) => return None,
        (Kind::Created, _) => Kind::Created,
        (Kind::Deleted, _) => Kind::Updated,
        (Kind::Updated, Kind::Deleted) => Kind::Deleted,
        (Kind::Updated, _) => Kind::Updated,
    };
    let mut columns = earlier.columns;
    for (name, change) in later.columns {
        let before = columns.remove(&name).map(|earlier| earlier.before);
        columns.insert(
            name,
            Change {
                before: before.unwrap_or(change.before),
                after: change.after,
            },
        );
    }
    Some(RowChange {
        table: later.table,
        kind,
        columns,
    })
}

/// One text per row: a number, a text and bytes of the same look stay apart.
pub(crate) fn place(table: &str, key: &[SqlValue]) -> String {
    format!("{table}/{key:?}")
}
