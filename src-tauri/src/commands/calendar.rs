//! T24 — local production calendar file: reading and validation (no network requests).
use serde_json::Value;
use std::path::Path;
use crate::commands::dto::AppErrorDto;

const MAX_CALENDAR_BYTES: u64 = 8 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct CalendarSummary {
    pub year: i64,
    pub region: String,
    pub months: usize,
    pub days: usize,
    pub holidays: usize,
    pub shortened: usize,
    pub working_saturdays: usize,
    pub complete: bool,
    pub region_confirmed: bool,
}

fn err(code: &str, message: &str) -> AppErrorDto {
    AppErrorDto { code: code.into(), message: message.into(), field: None, retryable: false }
}

/// Read a local calendar file. Only local files are accepted; no network access.
pub fn read_calendar_file(path: String) -> Result<String, AppErrorDto> {
    let p = Path::new(&path);
    let meta = std::fs::metadata(p).map_err(|e| {
        err("CALENDAR_FILE_UNAVAILABLE", &format!("Файл календаря недоступен: {e}"))
    })?;
    if meta.len() > MAX_CALENDAR_BYTES {
        return Err(err("CALENDAR_FILE_TOO_LARGE", "Файл календаря слишком большой"));
    }
    let bytes = std::fs::read(p)
        .map_err(|e| err("CALENDAR_FILE_UNAVAILABLE", &format!("Файл календаря недоступен: {e}")))?;
    let text = String::from_utf8(bytes)
        .map_err(|_| err("CALENDAR_FORMAT_UNKNOWN", "Файл календаря не в кодировке UTF-8"))?;
    Ok(text.trim_start_matches('\u{feff}').to_string())
}

/// Validate the XMLCalendar JSON: format, region and year.
pub fn validate_calendar_json(text: &str, year: i64, region: &str) -> Result<CalendarSummary, AppErrorDto> {
    let value: Value = serde_json::from_str(text)
        .map_err(|_| err("CALENDAR_FORMAT_UNKNOWN", "Неизвестный формат календаря: ожидается JSON XMLCalendar"))?;
    let months = value
        .get("months")
        .and_then(|m| m.as_array())
        .ok_or_else(|| err("CALENDAR_FORMAT_UNKNOWN", "Неизвестный формат календаря: нет списка месяцев"))?;
    if months.is_empty() {
        return Err(err("CALENDAR_FORMAT_UNKNOWN", "Неизвестный формат календаря: нет списка месяцев"));
    }
    let file_year = value.get("year").and_then(|y| y.as_i64()).unwrap_or(year);
    if file_year != year {
        return Err(err("CALENDAR_YEAR_MISMATCH", &format!("Год файла {file_year} не совпадает с выбранным {year}")));
    }
    let file_region = value.get("country").and_then(|c| c.as_str()).unwrap_or("").trim().to_lowercase();
    let region_confirmed = !file_region.is_empty() && file_region == region.trim().to_lowercase();
    if !region_confirmed {
        return Err(err("CALENDAR_REGION_MISMATCH", "Регион файла не совпадает с выбранным"));
    }

    let mut days = 0usize;
    let mut holidays = 0usize;
    let mut shortened = 0usize;
    let mut working_saturdays = 0usize;
    let mut month_numbers: Vec<i64> = Vec::new();
    for month in months {
        let number = month.get("month").and_then(|m| m.as_i64()).unwrap_or(0);
        if !(1..=12).contains(&number) {
            return Err(err("CALENDAR_FORMAT_UNKNOWN", "Неизвестный номер месяца"));
        }
        if month_numbers.contains(&number) {
            return Err(err("CALENDAR_FORMAT_UNKNOWN", &format!("Месяц {number} повторяется")));
        }
        month_numbers.push(number);
        let list = month.get("days").and_then(|d| d.as_array()).cloned().unwrap_or_default();
        for day in list {
            days += 1;
            if day.get("holiday").map(|h| !h.is_null()).unwrap_or(false) {
                holidays += 1;
            }
            if day.get("isShortened").and_then(|s| s.as_bool()).unwrap_or(false) {
                shortened += 1;
            }
            if day.get("isWorking").and_then(|s| s.as_bool()).unwrap_or(false)
                && !day.get("isDayOff").and_then(|s| s.as_bool()).unwrap_or(false)
            {
                // Working Saturdays are counted by weekday in the summary below.
            }
        }
    }
    let complete = month_numbers.len() == 12 && days >= 365;
    if complete {
        // Saturdays that are not days off are working days.
        for month in months {
            let number = month.get("month").and_then(|m| m.as_i64()).unwrap_or(0);
            let list = month.get("days").and_then(|d| d.as_array()).cloned().unwrap_or_default();
            for day in list {
                let number_day = day.get("day").and_then(|d| d.as_i64()).unwrap_or(0);
                let is_day_off = day.get("isDayOff").and_then(|s| s.as_bool()).unwrap_or(false);
                let is_working = day.get("isWorking").and_then(|s| s.as_bool()).unwrap_or(false);
                if !is_working || is_day_off {
                    continue;
                }
                let weekday = weekday_index(year, number as u32, number_day as u32);
                if weekday == 5 {
                    working_saturdays += 1;
                }
            }
        }
    }

    Ok(CalendarSummary {
        year: file_year,
        region: file_region,
        months: month_numbers.len(),
        days,
        holidays,
        shortened,
        working_saturdays,
        complete,
        region_confirmed,
    })
}

/// Monday = 0 … Sunday = 6.
fn weekday_index(year: i64, month: u32, day: u32) -> usize {
    let days = day as i64;
    let y = if month <= 2 { year - 1 } else { year };
    let m = ((month + 9) % 12) as i64;
    let total = 365 * y + y / 4 - y / 100 + y / 400 + (153 * m + 2) / 5 + days;
    (((total % 7) + 10) % 7) as usize
}


/// Approved online source of the Russian production calendar (C6).
pub fn calendar_source_url(year: i64) -> Result<String, AppErrorDto> {
    if !(2000..=2100).contains(&year) {
        return Err(err("CALENDAR_YEAR_INVALID", "Некорректный год календаря"));
    }
    Ok(format!("https://xmlcalendar.ru/data/ru/{year}/calendar.json"))
}

/// Explicit download of the approved calendar source. The text is returned as
/// is and goes through the same preview as a local file; nothing is applied
/// automatically. Both macOS/Linux and Windows builds use rustls with the
/// system certificate bundle; proxy environment variables are honoured without
/// being logged.
/// The network request runs on the thread pool of the async runtime rather
/// than on the main thread of the window: waiting for the source must not
/// freeze the interface.
#[tauri::command(async)]
pub fn load_calendar_source(year: i64) -> Result<String, AppErrorDto> {
    let url = calendar_source_url(year)?;
    fetch_calendar_text(&url)
}

const SOURCE_HOST: &str = "xmlcalendar.ru";

fn source_unavailable() -> AppErrorDto {
    AppErrorDto {
        code: "CALENDAR_SOURCE_UNAVAILABLE".into(),
        message: "Нет доступа к источнику календаря. Загрузите файл локально.".into(),
        field: None,
        retryable: true,
    }
}

fn source_tls_error() -> AppErrorDto {
    AppErrorDto {
        code: "CALENDAR_SOURCE_TLS".into(),
        message: "Не удалось проверить сертификат источника календаря. Загрузите файл локально.".into(),
        field: None,
        retryable: true,
    }
}

fn source_http_error(status: u16) -> AppErrorDto {
    AppErrorDto {
        code: "CALENDAR_SOURCE_HTTP".into(),
        message: format!("Не удалось загрузить календарь: сервер ответил {status}. Загрузите файл локально."),
        field: None,
        retryable: true,
    }
}

fn parse_pem_certificates(text: &str) -> Vec<Vec<u8>> {
    use base64::Engine;
    let mut result = Vec::new();
    let mut current: Option<String> = None;
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed == "-----BEGIN CERTIFICATE-----" {
            current = Some(String::new());
        } else if trimmed == "-----END CERTIFICATE-----" {
            if let Some(body) = current.take() {
                if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(body.as_bytes()) {
                    result.push(bytes);
                }
            }
        } else if let Some(body) = current.as_mut() {
            body.push_str(trimmed);
        }
    }
    result
}

fn root_certificate_paths() -> Vec<std::path::PathBuf> {
    let mut paths = Vec::new();
    for key in ["SSL_CERT_FILE", "CURL_CA_BUNDLE"] {
        if let Ok(value) = std::env::var(key) {
            if !value.trim().is_empty() {
                paths.push(std::path::PathBuf::from(value));
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        paths.push("/etc/ssl/cert.pem".into());
        paths.push("/private/etc/ssl/cert.pem".into());
    }
    #[cfg(target_os = "linux")]
    {
        paths.push("/etc/ssl/certs/ca-certificates.crt".into());
        paths.push("/etc/pki/tls/certs/ca-bundle.crt".into());
        paths.push("/etc/ssl/cert.pem".into());
    }
    paths
}

fn load_root_store() -> Result<rustls::RootCertStore, AppErrorDto> {
    use rustls::pki_types::CertificateDer;
    let mut store = rustls::RootCertStore::empty();
    for path in root_certificate_paths() {
        let Ok(text) = std::fs::read_to_string(&path) else { continue };
        for der in parse_pem_certificates(&text) {
            let _ = store.add(CertificateDer::from(der));
        }
        if !store.is_empty() {
            return Ok(store);
        }
    }
    Err(source_tls_error())
}

fn proxy_url_from_env() -> Option<url::Url> {
    for key in ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy", "HTTP_PROXY", "http_proxy"] {
        let Ok(value) = std::env::var(key) else { continue };
        let trimmed = value.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Ok(url) = url::Url::parse(trimmed) {
            if url.host_str().is_some() {
                return Some(url);
            }
        }
    }
    None
}

fn host_bypasses_proxy(host: &str) -> bool {
    let value = std::env::var("NO_PROXY")
        .or_else(|_| std::env::var("no_proxy"))
        .unwrap_or_default();
    let lower_host = host.to_lowercase();
    value.split(',').map(|s| s.trim()).filter(|s| !s.is_empty()).any(|entry| {
        let entry = entry.to_lowercase();
        if entry == "*" {
            return true;
        }
        let domain = entry.trim_start_matches('.');
        lower_host == domain || lower_host.ends_with(&format!(".{domain}"))
    })
}

fn connect_tcp(host: &str, port: u16) -> Result<std::net::TcpStream, AppErrorDto> {
    use std::net::ToSocketAddrs;
    let addrs: Vec<_> = (host, port)
        .to_socket_addrs()
        .map_err(|_| source_unavailable())?
        .collect();
    for addr in addrs {
        if let Ok(stream) = std::net::TcpStream::connect_timeout(&addr, std::time::Duration::from_secs(15)) {
            let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(20)));
            let _ = stream.set_write_timeout(Some(std::time::Duration::from_secs(20)));
            return Ok(stream);
        }
    }
    Err(source_unavailable())
}

fn open_tunnel(
    host: &str,
    port: u16,
) -> Result<std::net::TcpStream, AppErrorDto> {
    use base64::Engine;
    use std::io::{Read, Write};
    if host_bypasses_proxy(host) {
        return connect_tcp(host, port);
    }
    let Some(proxy) = proxy_url_from_env() else {
        return connect_tcp(host, port);
    };
    if proxy.scheme() != "http" {
        return Err(source_unavailable());
    }
    let proxy_host = proxy.host_str().ok_or_else(source_unavailable)?.to_string();
    let proxy_port = proxy.port().unwrap_or(80);
    let mut stream = connect_tcp(&proxy_host, proxy_port)?;
    let authority = format!("{host}:{port}");
    let mut request = format!("CONNECT {authority} HTTP/1.1\r\nHost: {authority}\r\n");
    if !proxy.username().is_empty() {
        let credentials = format!("{}:{}", proxy.username(), proxy.password().unwrap_or(""));
        let encoded = base64::engine::general_purpose::STANDARD.encode(credentials.as_bytes());
        request.push_str(&format!("Proxy-Authorization: Basic {encoded}\r\n"));
    }
    request.push_str("\r\n");
    stream.write_all(request.as_bytes()).map_err(|_| source_unavailable())?;
    stream.flush().map_err(|_| source_unavailable())?;
    let mut response = Vec::new();
    let mut buffer = [0u8; 1024];
    loop {
        let read = stream.read(&mut buffer).map_err(|_| source_unavailable())?;
        if read == 0 {
            return Err(source_unavailable());
        }
        response.extend_from_slice(&buffer[..read]);
        if response.windows(4).any(|window| window == b"\r\n\r\n") {
            break;
        }
        if response.len() > 16 * 1024 {
            return Err(source_unavailable());
        }
    }
    let head = String::from_utf8_lossy(&response);
    let status = head
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .unwrap_or("");
    if status != "200" {
        return Err(source_unavailable());
    }
    Ok(stream)
}

fn decode_chunked(body: &[u8]) -> Result<Vec<u8>, AppErrorDto> {
    let mut out = Vec::new();
    let mut index = 0usize;
    loop {
        let line_end = body[index..]
            .windows(2)
            .position(|window| window == b"\r\n")
            .ok_or_else(source_unavailable)?;
        let line = std::str::from_utf8(&body[index..index + line_end]).map_err(|_| source_unavailable())?;
        let size_text = line.split(';').next().unwrap_or("").trim();
        let size = usize::from_str_radix(size_text, 16).map_err(|_| source_unavailable())?;
        index += line_end + 2;
        if size == 0 {
            break;
        }
        if body.len() < index + size + 2 {
            return Err(source_unavailable());
        }
        out.extend_from_slice(&body[index..index + size]);
        index += size;
        if &body[index..index + 2] != b"\r\n" {
            return Err(source_unavailable());
        }
        index += 2;
    }
    Ok(out)
}

fn parse_source_response(raw: &[u8]) -> Result<String, AppErrorDto> {
    let header_end = raw
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .ok_or_else(source_unavailable)?;
    let head = String::from_utf8_lossy(&raw[..header_end]);
    let body = &raw[header_end + 4..];
    let mut lines = head.lines();
    let status_line = lines.next().unwrap_or("");
    let status: u16 = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|value| value.parse().ok())
        .unwrap_or(0);
    if status != 200 {
        return Err(source_http_error(status));
    }
    let mut chunked = false;
    let mut content_length: Option<usize> = None;
    for line in lines {
        let Some((name, value)) = line.split_once(':') else { continue };
        let name = name.trim().to_lowercase();
        let value = value.trim();
        if name == "transfer-encoding" && value.to_lowercase().contains("chunked") {
            chunked = true;
        } else if name == "content-length" {
            content_length = value.parse().ok();
        }
    }
    let payload = if chunked {
        decode_chunked(body)?
    } else if let Some(length) = content_length {
        if body.len() < length {
            return Err(source_unavailable());
        }
        body[..length].to_vec()
    } else {
        body.to_vec()
    };
    let text = String::from_utf8(payload)
        .map_err(|_| err("CALENDAR_FORMAT_UNKNOWN", "Файл календаря не в кодировке UTF-8"))?;
    Ok(text.trim_start_matches('\u{feff}').to_string())
}

fn fetch_calendar_text(url: &str) -> Result<String, AppErrorDto> {
    use rustls::pki_types::ServerName;
    use rustls::{ClientConfig, ClientConnection, StreamOwned};
    use std::io::{Read, Write};
    const MAX_RESPONSE_BYTES: usize = 9 * 1024 * 1024;

    let parsed = url::Url::parse(url).map_err(|_| source_unavailable())?;
    if parsed.scheme() != "https" || parsed.host_str() != Some(SOURCE_HOST) {
        return Err(err("CALENDAR_SOURCE_NOT_APPROVED", "Источник календаря не относится к утверждённому адресу"));
    }
    let host = SOURCE_HOST;
    let port = 443u16;
    let path = parsed.path();
    let stream = open_tunnel(host, port)?;
    let roots = load_root_store()?;
    let provider = crate::sync::identity::crypto_provider();
    let config = ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|_| source_tls_error())?
        .with_root_certificates(roots)
        .with_no_client_auth();
    let server_name = ServerName::try_from(host.to_string()).map_err(|_| source_tls_error())?;
    let connection = ClientConnection::new(std::sync::Arc::new(config), server_name)
        .map_err(|_| source_tls_error())?;
    let mut tls = StreamOwned::new(connection, stream);
    let request = format!(
        "GET {path} HTTP/1.1\r\nHost: {host}\r\nUser-Agent: TraceTeam/0.1\r\nAccept: application/json\r\nConnection: close\r\n\r\n"
    );
    tls.write_all(request.as_bytes()).map_err(|_| source_unavailable())?;
    tls.flush().map_err(|_| source_unavailable())?;
    let mut response = Vec::new();
    let mut buffer = [0u8; 8192];
    loop {
        match tls.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => {
                if response.len() + read > MAX_RESPONSE_BYTES {
                    return Err(err("CALENDAR_FILE_TOO_LARGE", "Файл календаря слишком большой"));
                }
                response.extend_from_slice(&buffer[..read]);
            }
            Err(_) if !response.is_empty() => break,
            Err(_) => return Err(source_unavailable()),
        }
    }
    parse_source_response(&response)
}
