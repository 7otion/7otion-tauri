use sqlx::sqlite::SqliteConnection;

use crate::error::{Error, Result};

use super::kind::Kind;
use super::pointer::Pointer;
use super::row_change::RowChange;
use super::rows::{Rows, StoredRow};
use super::shape::{Shape, Shapes};

/// The relations between a recorded table and one that is not, which going through the history
/// may leave pointing at nothing without SQLite refusing it: those that have no foreign key.
pub(crate) struct Outside<'r> {
    shapes: &'r Shapes,
    pointers: Vec<(&'r Pointer, &'r Shape, &'r Shape)>,
}

impl<'r> Outside<'r> {
    pub(crate) fn of(shapes: &'r Shapes, pointers: &'r [Pointer]) -> Self {
        let pointers = pointers
            .iter()
            .filter_map(|pointer| {
                let child = shapes.get(&pointer.child)?;
                let parent = shapes.get(&pointer.parent)?;
                let is_checked = pointer.kind.is_none()
                    && child.has_reference(&pointer.columns, &pointer.parent);
                (child.is_recorded != parent.is_recorded && !is_checked)
                    .then_some((pointer, child, parent))
            })
            .collect();
        Self { shapes, pointers }
    }

    /// Refuses `changes`, which were made, where a row they brought points at none, or one they
    /// took away is pointed at.
    pub(crate) async fn check(
        &self,
        connection: &mut SqliteConnection,
        changes: &[RowChange],
    ) -> Result<()> {
        if self.pointers.is_empty() {
            return Ok(());
        }
        for change in changes {
            let Some(shape) = self.shapes.get(&change.table) else {
                continue;
            };
            for (pointer, child, parent) in &self.pointers {
                let is_broken = if std::ptr::eq(*child, shape) {
                    Self::misses(connection, pointer, change, child, parent).await?
                } else if std::ptr::eq(*parent, shape) {
                    Self::is_missed(connection, pointer, change, child, parent).await?
                } else {
                    false
                };
                if is_broken {
                    return Err(Error::PointsNowhere {
                        child: child.name.clone(),
                        parent: parent.name.clone(),
                    });
                }
            }
        }
        Ok(())
    }

    /// Whether the row of `child` points at one that is not there.
    async fn misses(
        connection: &mut SqliteConnection,
        pointer: &Pointer,
        change: &RowChange,
        child: &Shape,
        parent: &Shape,
    ) -> Result<bool> {
        if change.kind == Kind::Deleted || !touches(change, &pointer.own_columns()) {
            return Ok(false);
        }
        let key = change.key_after(&child.primary);
        let Some(aim) = Rows(connection)
            .at(child, &key)
            .await?
            .and_then(|row| pointer.target(&row))
        else {
            return Ok(false);
        };
        let targets = pointer.targets(connection, child, parent, &aim).await?;
        Ok(targets.is_empty())
    }

    /// Whether rows of `child` point at what the row of `parent` was.
    async fn is_missed(
        connection: &mut SqliteConnection,
        pointer: &Pointer,
        change: &RowChange,
        child: &Shape,
        parent: &Shape,
    ) -> Result<bool> {
        if change.kind == Kind::Created || !touches(change, &pointer.parent_columns) {
            return Ok(false);
        }
        let mut row = match change.kind {
            Kind::Deleted => StoredRow::new(),
            _ => Rows(connection)
                .at(parent, &change.key_after(&parent.primary))
                .await?
                .unwrap_or_default(),
        };
        row.extend(change.clone().reversed().row_after());
        let pointing = pointer.pointing(connection, child, parent, &row).await?;
        Ok(!pointing.is_empty())
    }
}

fn touches(change: &RowChange, columns: &[String]) -> bool {
    change.kind != Kind::Updated || change.changed().any(|(column, _)| columns.contains(column))
}
