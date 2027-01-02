//! Jira key/link validation and safe opening (C4, T12). No Jira API requests are made.
#[cfg(desktop)]
use rusqlite::{params, Connection};
use url::Url;

use crate::commands::dto::AppErrorDto;

fn err(code: &str, message: &str) -> AppErrorDto {
    AppErrorDto {
        code: code.to_string(),
        message: message.to_string(),
        field: None,
        retryable: false,
    }
}

fn valid_key(key: &str) -> bool {
    let Some((project, number)) = key.split_once('-') else {
        return false;
    };
    if project.is_empty() || number.is_empty() {
        return false;
    }
    let mut chars = project.chars();
    let Some(first) = chars.next() else { return false };
    if !first.is_ascii_alphabetic() {
        return false;
    }
    if !chars.all(|c| c.is_ascii_alphanumeric() || c == '_') {
        return false;
    }
    number.chars().all(|c| c.is_ascii_digit())
}

/// Normalizes a standalone Jira issue key (e.g. "abc-125" → "ABC-125"). Empty input → None.
pub fn normalize_issue_key(value: &str) -> Option<String> {
    let key = value.trim();
    if key.is_empty() || !valid_key(key) {
        return None;
    }
    Some(key.to_ascii_uppercase())
}

/// Validates and normalizes the configured Jira base URL, preserving deployment path.
/// Empty string is allowed (Jira is not configured).
pub fn normalize_jira_base(base_url: &str) -> Result<String, AppErrorDto> {
    let trimmed = base_url.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    let parsed = Url::parse(trimmed).map_err(|_| err("INVALID_JIRA_BASE", "Некорректный адрес сервера Jira"))?;
    if parsed.scheme() != "https" && parsed.scheme() != "http" {
        return Err(err("INVALID_JIRA_BASE", "Адрес Jira должен начинаться с http:// или https://"));
    }
    if parsed.host_str().unwrap_or("").is_empty() {
        return Err(err("INVALID_JIRA_BASE", "В адресе Jira не указан сервер"));
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(err("INVALID_JIRA_BASE", "Адрес Jira не должен содержать логин или пароль"));
    }
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return Err(err("INVALID_JIRA_BASE", "Базовый адрес Jira не должен содержать параметры или якорь"));
    }
    let path = parsed.path().trim_end_matches('/');
    let mut normalized = format!("{}://{}", parsed.scheme(), parsed.host_str().unwrap_or(""));
    if let Some(port) = parsed.port() {
        normalized.push_str(&format!(":{port}"));
    }
    normalized.push_str(path);
    Ok(normalized)
}

/// Extracts an issue key from a bare key or a full link to the configured Jira server only.
/// Links to another server, another protocol or another deployment path yield None.
pub fn parse_issue_key(value: &str, base_url: &str) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(key) = normalize_issue_key(trimmed) {
        return Some(key);
    }
    if !trimmed.contains("://") {
        return None;
    }
    let base = normalize_jira_base(base_url).ok()?;
    if base.is_empty() {
        return None;
    }
    let base_parsed = Url::parse(&base).ok()?;
    let parsed = Url::parse(trimmed).ok()?;
    if parsed.scheme() != base_parsed.scheme() {
        return None;
    }
    if parsed.host_str() != base_parsed.host_str() || parsed.port_or_known_default() != base_parsed.port_or_known_default() {
        return None;
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return None;
    }
    let base_path = base_parsed.path().trim_end_matches('/');
    let expected_prefix = format!("{base_path}/browse/");
    let path = parsed.path();
    let tail = path.strip_prefix(&expected_prefix)?;
    if tail.is_empty() || tail.contains('/') {
        return None;
    }
    // Query and fragment on the pasted link are ignored; the key is validated separately.
    normalize_issue_key(tail)
}

/// Rebuilds the canonical issue URL from the configured base and a validated key.
pub fn format_issue_url(base_url: &str, key: &str) -> Result<String, AppErrorDto> {
    let base = normalize_jira_base(base_url)?;
    if base.is_empty() {
        return Err(err("JIRA_NOT_CONFIGURED", "Не настроен адрес сервера Jira"));
    }
    let normalized_key = normalize_issue_key(key).ok_or_else(|| err("INVALID_ISSUE_KEY", "Некорректный ключ Jira"))?;
    let url = format!("{base}/browse/{normalized_key}");
    let parsed = Url::parse(&url).map_err(|_| err("INVALID_JIRA_BASE", "Некорректный адрес сервера Jira"))?;
    if parsed.scheme() != "https" && parsed.scheme() != "http" {
        return Err(err("INVALID_JIRA_BASE", "Недопустимая схема ссылки"));
    }
    Ok(url)
}

/// Final gate before handing a URL to the system browser: only a URL rebuilt from
/// the configured base and a validated key is allowed.
pub fn validate_open_url(url: &str, base_url: &str) -> Result<String, AppErrorDto> {
    let trimmed = url.trim();
    let key = parse_issue_key(trimmed, base_url).ok_or_else(|| err("INVALID_ISSUE_URL", "Ссылка не относится к настроенному серверу Jira"))?;
    // Rebuild instead of passing the raw user string to the shell.
    format_issue_url(base_url, &key)
}

/// Duplicate key warning for forms: warns but never blocks saving.
#[cfg(desktop)]
pub fn duplicate_key_warning(conn: &Connection, key: &str, exclude_task_id: Option<&str>) -> rusqlite::Result<Option<String>> {
    let Some(normalized) = normalize_issue_key(key) else {
        return Ok(None);
    };
    let mut stmt = conn.prepare("SELECT id, title FROM tasks WHERE upper(jira_key) = ?1")?;
    let rows = stmt.query_map(params![normalized], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
    for row in rows {
        let (id, title) = row?;
        if Some(id.as_str()) == exclude_task_id {
            continue;
        }
        return Ok(Some(format!("Ключ {normalized} уже указан у задачи «{title}». Дубликат не блокирует сохранение.")));
    }
    Ok(None)
}

/// Opens a validated Jira issue link in the system browser.
#[cfg(desktop)]
#[tauri::command]
pub fn open_jira_issue(base_url: String, key: String) -> Result<String, AppErrorDto> {
    let url = format_issue_url(&base_url, &key)?;
    eprintln!("[trace] open_jira_issue: {url}");
    match tauri_plugin_opener::open_url(&url, None::<&str>) {
        Ok(()) => {
            eprintln!("[trace] open_jira_issue: открыто");
            Ok(url)
        }
        Err(e) => {
            eprintln!("[trace] open_jira_issue: ошибка {e}");
            Err(err("OPEN_FAILED", "Не удалось открыть ссылку в браузере"))
        }
    }
}
