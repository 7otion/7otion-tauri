use std::fmt;

use serde::Deserialize;
#[cfg(feature = "encryption")]
use sqlx::sqlite::SqliteConnection;
use zeroize::Zeroizing;

#[cfg(feature = "encryption")]
use crate::error::{Error, Result};

/// A SQLCipher key: a passphrase, or 256 bits as `x'<64 hexadecimal digits>'`. Wiped from memory
/// when dropped, and not shown by `Debug`.
#[derive(Clone, PartialEq, Eq, Deserialize)]
#[serde(from = "String")]
pub struct Key(Zeroizing<String>);

impl From<String> for Key {
    fn from(key: String) -> Self {
        Self(Zeroizing::new(key))
    }
}

impl From<&str> for Key {
    fn from(key: &str) -> Self {
        key.to_owned().into()
    }
}

impl fmt::Debug for Key {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("<redacted>")
    }
}

#[cfg(feature = "encryption")]
impl Key {
    /// Gives the key to a connection that has read nothing yet. Not as `PRAGMA key`, whose text
    /// sqlx and SQLite would copy and not wipe.
    pub(crate) async fn give_to(&self, connection: &mut SqliteConnection) -> Result<()> {
        let length = i32::try_from(self.0.len()).map_err(|_| Error::KeyRefused)?;
        let mut handle = connection.lock_handle().await?;
        // SAFETY: the handle is locked, so the connection's worker is not using it meanwhile, and
        // SQLCipher copies the `length` bytes it is given.
        let code = unsafe {
            libsqlite3_sys::sqlite3_key_v2(
                handle.as_raw_handle().as_ptr(),
                c"main".as_ptr(),
                self.0.as_ptr().cast(),
                length,
            )
        };
        if code == libsqlite3_sys::SQLITE_OK {
            Ok(())
        } else {
            Err(Error::KeyRefused)
        }
    }
}
