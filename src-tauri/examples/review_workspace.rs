//! Review-only test helper: applies real workspace commands to a temporary SQLite file.
//! Not registered as an application command. Protocol (JSON lines on stdin/stdout):
//!   {"cmd":"read"}
//!   {"cmd":"apply","input": <ChangeSet>}
//! Every reply is {"ok":true,"value":...} or {"ok":false,"error":{...}}.
use std::io::{self, BufRead, Write};
use std::path::PathBuf;

use serde_json::{json, Value};
use traceteam_lib::db;
use traceteam_lib::db::migrate::{migrate_connection, MigrateOptions};
use traceteam_lib::db::transaction::{apply_changes, ApplyChangesInput};
use traceteam_lib::db::workspace::read_workspace;

fn reply(out: &mut impl Write, value: Value) -> io::Result<()> {
    serde_json::to_writer(&mut *out, &value)?;
    out.write_all(b"\n")?;
    out.flush()
}

fn fail_reply(out: &mut impl Write, error: impl serde::Serialize) {
    let _ = reply(out, json!({"ok": false, "error": error}));
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 3 {
        eprintln!("usage: review_workspace <db-path> <today:YYYY-MM-DD>");
        std::process::exit(2);
    }
    let db_path = PathBuf::from(&args[1]);
    let today = &args[2];
    let mut conn = match db::open_connection(&db_path) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("open failed: {e}");
            std::process::exit(1);
        }
    };
    if let Err(e) = migrate_connection(&mut conn, Some(&db_path), &MigrateOptions::new(today)) {
        eprintln!("migrate failed: {e}");
        std::process::exit(1);
    }
    let stdin = io::stdin();
    let mut out = io::stdout();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let req: Value = match serde_json::from_str(&line) {
            Ok(v) => v,
            Err(e) => {
                fail_reply(&mut out, json!({"code": "BAD_REQUEST", "message": e.to_string(), "retryable": false}));
                continue;
            }
        };
        match req.get("cmd").and_then(Value::as_str) {
            Some("read") => match read_workspace(&conn) {
                Ok(ws) => {
                    let _ = reply(&mut out, json!({"ok": true, "value": ws}));
                }
                Err(e) => fail_reply(&mut out, e),
            },
            Some("apply") => {
                let input: Result<ApplyChangesInput, _> = req
                    .get("input")
                    .cloned()
                    .ok_or_else(|| serde_json::Error::io(io::Error::new(io::ErrorKind::InvalidInput, "missing input")))
                    .and_then(serde_json::from_value);
                match input {
                    Ok(input) => match apply_changes(&mut conn, &input) {
                        Ok(result) => {
                            let _ = reply(&mut out, json!({"ok": true, "value": result}));
                        }
                        Err(e) => fail_reply(&mut out, e),
                    },
                    Err(e) => fail_reply(
                        &mut out,
                        json!({"code": "BAD_REQUEST", "message": e.to_string(), "retryable": false}),
                    ),
                }
            }
            Some("quit") => break,
            _ => fail_reply(
                &mut out,
                json!({"code": "BAD_REQUEST", "message": "unknown command", "retryable": false}),
            ),
        }
    }
}
