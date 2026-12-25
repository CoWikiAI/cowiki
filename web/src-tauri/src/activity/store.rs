use rusqlite::{params, Connection};
use std::path::Path;

pub(super) const RETENTION: i64 = 90 * 86_400;

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Span {
    pub start: i64,
    pub end: i64,
    pub app: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub site: Option<String>,
}

impl Span {
    pub fn new(start: i64, end: i64, app: &str) -> Self {
        Self {
            start,
            end,
            app: app.to_owned(),
            site: None,
        }
    }
}

// The profile directory is private to the desktop, not a path supplied by a Space.
pub(super) fn open(dir: &Path) -> Result<Connection, String> {
    let mut builder = std::fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder
        .recursive(true)
        .create(dir)
        .map_err(|e| e.to_string())?;
    let db = Connection::open(dir.join("usage.sqlite3")).map_err(|e| e.to_string())?;
    db.execute_batch(
        "PRAGMA secure_delete=ON;
        CREATE TABLE IF NOT EXISTS activity(
            start INTEGER PRIMARY KEY, end INTEGER NOT NULL CHECK(end > start),
            app TEXT NOT NULL, site TEXT);
        CREATE INDEX IF NOT EXISTS by_end ON activity(end);",
    )
    .map_err(|e| e.to_string())?;
    Ok(db)
}

pub(super) fn read(db: &Connection, start: i64, end: i64) -> rusqlite::Result<Vec<Span>> {
    let mut stmt = db.prepare_cached(
        "SELECT start,end,app,site FROM activity WHERE end>?1 AND start<?2 ORDER BY start",
    )?;
    let rows = stmt.query_map([start, end], |r| {
        Ok(Span {
            start: r.get(0)?,
            end: r.get(1)?,
            app: r.get(2)?,
            site: r.get(3)?,
        })
    })?;
    rows.collect()
}

pub(super) fn clear(db: &Connection) -> rusqlite::Result<()> {
    db.execute("DELETE FROM activity", [])?;
    Ok(())
}

pub(super) fn expire(db: &Connection, now: i64) -> rusqlite::Result<()> {
    let cutoff = now - RETENTION;
    db.execute("DELETE FROM activity WHERE end <= ?1", [cutoff])?;
    db.execute(
        "UPDATE activity SET start=?1 WHERE start < ?1 AND start=(SELECT MIN(start) FROM activity)",
        [cutoff],
    )?;
    Ok(())
}

// Existing observations always win. Only insert the uncovered portion of each
// interval, including holes in an older import. The table remains disjoint.
pub(super) fn save(db: &mut Connection, rows: &[Span], now: i64) -> rusqlite::Result<i64> {
    let tx = db.transaction()?;
    expire(&tx, now)?;
    let mut seconds = 0;
    for row in rows {
        let mut start = row.start.max(now - RETENTION);
        let end = row.end.min(now);
        while start < end {
            let covered: Option<i64> = tx.query_row(
                "SELECT MAX(end) FROM (SELECT end FROM activity WHERE start<=?1 ORDER BY start DESC LIMIT 1)",
                [start], |r| r.get(0))?;
            if let Some(stop) = covered.filter(|&s| s > start) {
                start = stop;
                continue;
            }
            let next: i64 = tx.query_row(
                "SELECT COALESCE(MIN(start),?2) FROM activity WHERE start>?1 AND start<?2",
                [start, end],
                |r| r.get(0),
            )?;
            if tx.execute(
                "UPDATE activity SET end=?1 WHERE end=?2 AND app=?3 AND site IS ?4",
                params![next, start, row.app, row.site],
            )? == 0
            {
                tx.execute(
                    "INSERT INTO activity(start,end,app,site) VALUES(?1,?2,?3,?4)",
                    params![start, next, row.app, row.site],
                )?;
            }
            seconds += next - start;
            start = next;
        }
    }
    tx.commit()?;
    Ok(seconds)
}
