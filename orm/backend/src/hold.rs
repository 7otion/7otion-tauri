/// What a statement that returns rows runs inside on the writer. The schema stays as the statement
/// was prepared against it, or sqlx reads its rows by the wrong columns; and a row that cannot
/// become JSON leaves nothing of the statement behind.
#[derive(Clone, Copy, Debug)]
pub(crate) enum Hold {
    Read,
    Write,
    /// Inside a transaction, which holds the schema already.
    Savepoint,
}

impl Hold {
    /// The schema is read in the same breath: what SQLite remembers of it may be from before a
    /// change another process made.
    pub(crate) const fn begin(self) -> &'static str {
        match self {
            Self::Read => "BEGIN; SELECT 1 FROM sqlite_master LIMIT 1",
            Self::Write => "BEGIN IMMEDIATE; SELECT 1 FROM sqlite_master LIMIT 1",
            Self::Savepoint => "SAVEPOINT orm_answer",
        }
    }

    pub(crate) const fn keep(self) -> &'static str {
        match self {
            Self::Read | Self::Write => "COMMIT",
            Self::Savepoint => "RELEASE orm_answer",
        }
    }

    pub(crate) const fn undo(self) -> &'static str {
        match self {
            Self::Read | Self::Write => "ROLLBACK",
            Self::Savepoint => "ROLLBACK TO orm_answer; RELEASE orm_answer",
        }
    }
}
