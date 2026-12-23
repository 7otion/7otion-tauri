use serde::Serialize;

/// What happened to a row.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Kind {
    Created,
    Updated,
    Deleted,
}

impl Kind {
    pub(crate) const ALL: [Self; 3] = [Self::Created, Self::Updated, Self::Deleted];

    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::Created => "created",
            Self::Updated => "updated",
            Self::Deleted => "deleted",
        }
    }

    pub(crate) fn named(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|kind| kind.name() == name)
    }

    pub(crate) fn reversed(self) -> Self {
        match self {
            Self::Created => Self::Deleted,
            Self::Updated => Self::Updated,
            Self::Deleted => Self::Created,
        }
    }

    /// The statement that does it, as a trigger names it.
    pub(crate) fn statement(self) -> &'static str {
        match self {
            Self::Created => "INSERT",
            Self::Updated => "UPDATE",
            Self::Deleted => "DELETE",
        }
    }
}
