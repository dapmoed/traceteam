pub mod backup;
pub mod calendar;
pub mod deadlines;
pub mod directory;
pub mod migrate;
pub mod periods;
pub mod restore;
pub mod tasks;
pub mod transaction;
pub mod workspace;

use rusqlite::Connection;
use std::path::Path;

/// Recognises an interrupted restore before the database is opened (R05).
/// Must be called on startup before `open_connection`.
pub fn recover_interrupted_restore(
    path: &Path,
) -> Result<restore::RecoveryReport, backup::BackupError> {
    restore::recover_interrupted_restore(path)
}

/// Open the workspace database with required PRAGMAs on every connection.
pub fn open_connection(path: &Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open(path)?;
    configure(&conn)?;
    Ok(conn)
}

pub fn configure(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "PRAGMA foreign_keys = ON;
         PRAGMA busy_timeout = 5000;
         PRAGMA journal_mode = WAL;",
    )?;
    Ok(())
}

/// Open in-memory connection for unit tests.
pub fn open_memory() -> rusqlite::Result<Connection> {
    let conn = Connection::open_in_memory()?;
    conn.execute_batch("PRAGMA foreign_keys = ON;")?;
    Ok(conn)
}
