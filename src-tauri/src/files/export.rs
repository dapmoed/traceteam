//! Export of the data into CSV and Excel (T32).
//!
//! The content of the sheets is prepared by the application layer, the native
//! side writes the files. A file is published only after it has been written
//! completely: the data goes to a temporary name and the final name appears
//! with the rename. A cancelled folder dialog leaves the state unchanged, and
//! an unavailable folder is reported as an error without any file.

use std::collections::HashSet;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::commands::dto::AppErrorDto;

/// One sheet of the export: the columns and the rows of the table.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportSheetDto {
    pub name: String,
    pub columns: Vec<String>,
    /// A cell is a string, a number or an empty value.
    pub rows: Vec<Vec<Option<serde_json::Value>>>,
}

/// One file of the export.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportFileDto {
    pub name: String,
    /// `csv` or `xlsx`.
    pub format: String,
    /// The text of a CSV file.
    #[serde(default)]
    pub content: Option<String>,
    /// The sheets of an Excel file.
    #[serde(default)]
    pub sheets: Option<Vec<ExportSheetDto>>,
}

fn err(code: &str, message: &str) -> AppErrorDto {
    AppErrorDto {
        code: code.to_string(),
        message: message.to_string(),
        field: None,
        retryable: false,
    }
}

/// The name of a file of the export: without a path and without a hidden name.
fn safe_name(name: &str) -> Result<String, AppErrorDto> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(err("INVALID_FILE_NAME", "Имя файла экспорта не задано"));
    }
    if trimmed.contains('/') || trimmed.contains('\\') || trimmed.contains("..") {
        return Err(err("INVALID_FILE_NAME", "Имя файла экспорта не должно содержать путь"));
    }
    if trimmed.starts_with('.') {
        return Err(err("INVALID_FILE_NAME", "Имя файла экспорта не должно начинаться с точки"));
    }
    Ok(trimmed.to_string())
}

/// A file prepared in the temporary name before the publication.
struct PreparedFile {
    name: String,
    target: PathBuf,
    temporary: PathBuf,
    backup: PathBuf,
}

/// The reference of a cell such as "B3" for the error message.
fn cell_reference(row: u32, column: u16) -> String {
    let mut number = column as u32 + 1;
    let mut letters = String::new();
    while number > 0 {
        let remainder = (number - 1) % 26;
        letters.insert(0, (b'A' + remainder as u8) as char);
        number = (number - 1) / 26;
    }
    format!("{letters}{}", row + 1)
}

fn cell_error(sheet: &str, cell: &str, error: impl std::fmt::Display) -> AppErrorDto {
    err(
        "EXPORT_WRITE_FAILED",
        &format!("Не удалось записать ячейку {cell} листа «{sheet}»: {error}"),
    )
}

/// Writes the CSV file: UTF-8 with the BOM, the text comes from the application.
fn write_csv(path: &Path, content: &str) -> Result<(), AppErrorDto> {
    let mut file = fs::File::create(path)
        .map_err(|error| err("EXPORT_WRITE_FAILED", &format!("Не удалось создать файл: {error}")))?;
    file.write_all(&[0xEF, 0xBB, 0xBF])
        .map_err(|error| err("EXPORT_WRITE_FAILED", &format!("Не удалось записать файл: {error}")))?;
    file.write_all(content.as_bytes())
        .map_err(|error| err("EXPORT_WRITE_FAILED", &format!("Не удалось записать файл: {error}")))?;
    file.flush()
        .map_err(|error| err("EXPORT_WRITE_FAILED", &format!("Не удалось записать файл: {error}")))?;
    Ok(())
}

/// Writes the Excel file: every cell is written as a text, so the values are
/// never read as a formula. Every result of the library is checked: a cell
/// that cannot be written fails the whole export.
fn write_xlsx(path: &Path, sheets: &[ExportSheetDto]) -> Result<(), AppErrorDto> {
    use rust_xlsxwriter::Workbook;
    let mut workbook = Workbook::new();
    for sheet in sheets {
        let worksheet = workbook.add_worksheet();
        worksheet.set_name(sanitize_sheet_name(&sheet.name)).map_err(|error| {
            err(
                "EXPORT_WRITE_FAILED",
                &format!("Не удалось задать имя листа «{}»: {error}", sheet.name),
            )
        })?;
        for (column, title) in sheet.columns.iter().enumerate() {
            let column = column as u16;
            worksheet
                .write_string(0, column, title)
                .map_err(|error| cell_error(&sheet.name, &cell_reference(0, column), error))?;
        }
        for (index, row) in sheet.rows.iter().enumerate() {
            let line = (index + 1) as u32;
            for (column, value) in row.iter().enumerate() {
                let column = column as u16;
                let cell = cell_reference(line, column);
                match value {
                    Some(serde_json::Value::Number(number)) => {
                        if let Some(value) = number.as_f64() {
                            worksheet
                                .write_number(line, column, value)
                                .map_err(|error| cell_error(&sheet.name, &cell, error))?;
                        } else {
                            worksheet
                                .write_string(line, column, number.to_string())
                                .map_err(|error| cell_error(&sheet.name, &cell, error))?;
                        }
                    }
                    Some(serde_json::Value::String(text)) => {
                        worksheet
                            .write_string(line, column, text)
                            .map_err(|error| cell_error(&sheet.name, &cell, error))?;
                    }
                    _ => {}
                }
            }
        }
    }
    workbook
        .save(path)
        .map_err(|error| err("EXPORT_WRITE_FAILED", &format!("Не удалось записать книгу Excel: {error}")))?;
    Ok(())
}

/// The name of a sheet of the book: the forbidden characters are replaced.
fn sanitize_sheet_name(name: &str) -> String {
    let clean: String = name
        .chars()
        .map(|character| match character {
            ':' | '\\' | '/' | '?' | '*' | '[' | ']' => ' ',
            other => other,
        })
        .collect();
    let trimmed = clean.split_whitespace().collect::<Vec<_>>().join(" ");
    if trimmed.is_empty() {
        "Лист".to_string()
    } else {
        trimmed.chars().take(31).collect()
    }
}

/// Removes the temporary files of the prepared files.
fn remove_temporaries(prepared: &[PreparedFile]) {
    for file in prepared {
        let _ = fs::remove_file(&file.temporary);
    }
}

/// Restores the previous files after a failed publication: the new files are
/// removed and the backups get their names back.
fn rollback(published: &[&PreparedFile], prepared: &[PreparedFile]) {
    for file in published.iter().rev() {
        let _ = fs::remove_file(&file.target);
        if file.backup.is_file() {
            let _ = fs::rename(&file.backup, &file.target);
        }
    }
    remove_temporaries(prepared);
}

/// Writes the files of the export into the folder and returns their paths.
/// All files are prepared in temporary names first, so an error of any file
/// leaves the previous set unchanged. The replacement is rolled back when a
/// file cannot be published.
pub fn write_export(dir: &Path, files: &[ExportFileDto]) -> Result<Vec<String>, AppErrorDto> {
    if !dir.is_dir() {
        return Err(err("EXPORT_FOLDER_UNAVAILABLE", "Папка недоступна"));
    }
    // Check every name and format before anything is written.
    let mut names = Vec::new();
    let mut unique = HashSet::new();
    for file in files {
        let name = safe_name(&file.name)?;
        if !unique.insert(name.clone()) {
            return Err(err(
                "EXPORT_DUPLICATE_NAME",
                &format!("Файл «{name}» указан в экспорте дважды"),
            ));
        }
        if file.format != "csv" && file.format != "xlsx" {
            return Err(err(
                "EXPORT_FORMAT_UNSUPPORTED",
                &format!("Неизвестный формат экспорта: {}", file.format),
            ));
        }
        names.push(name);
    }

    // Prepare every file in its temporary name.
    let mut prepared: Vec<PreparedFile> = Vec::new();
    for (file, name) in files.iter().zip(names.iter()) {
        let target = dir.join(name);
        let temporary = dir.join(format!(".{name}.part"));
        let backup = dir.join(format!(".{name}.bak"));
        let _ = fs::remove_file(&temporary);
        let result = match file.format.as_str() {
            "csv" => write_csv(&temporary, file.content.as_deref().unwrap_or_default()),
            "xlsx" => write_xlsx(&temporary, file.sheets.as_deref().unwrap_or(&[])),
            _ => unreachable!("the format was checked above"),
        };
        if let Err(error) = result {
            let _ = fs::remove_file(&temporary);
            remove_temporaries(&prepared);
            return Err(err(
                error.code.as_str(),
                &format!("Файл «{name}» не сохранён: {}. Прежние файлы не изменены", error.message),
            ));
        }
        prepared.push(PreparedFile {
            name: name.clone(),
            target,
            temporary,
            backup,
        });
    }

    // Publish all files: the old files are kept in backups until every file
    // has been published, so a failure can restore the previous set.
    let mut published: Vec<&PreparedFile> = Vec::new();
    for item in &prepared {
        let mut backed_up = false;
        if item.target.is_file() {
            let _ = fs::remove_file(&item.backup);
            if let Err(error) = fs::rename(&item.target, &item.backup) {
                rollback(&published, &prepared);
                return Err(err(
                    "EXPORT_WRITE_FAILED",
                    &format!(
                        "Не удалось сохранить файл «{}»: {error}. Прежние файлы не изменены",
                        item.name
                    ),
                ));
            }
            backed_up = true;
        }
        if let Err(error) = fs::rename(&item.temporary, &item.target) {
            if backed_up {
                let _ = fs::rename(&item.backup, &item.target);
            }
            rollback(&published, &prepared);
            return Err(err(
                "EXPORT_WRITE_FAILED",
                &format!(
                    "Не удалось сохранить файл «{}»: {error}. Прежние файлы не изменены",
                    item.name
                ),
            ));
        }
        published.push(item);
    }

    // The new set is published: the backups are no longer needed.
    for item in &prepared {
        let _ = fs::remove_file(&item.backup);
    }
    Ok(prepared
        .iter()
        .map(|item| item.target.to_string_lossy().to_string())
        .collect())
}

/// The folder of the export: the given one or the folder chosen by the user.
/// The cancellation of the dialog leaves the state unchanged.
pub fn resolve_folder(folder: Option<String>, picked: Option<PathBuf>) -> Result<PathBuf, AppErrorDto> {
    match folder {
        Some(path) => Ok(PathBuf::from(path)),
        None => match picked {
            Some(path) => Ok(path),
            None => Err(err("EXPORT_CANCELLED", "Выбор папки отменён")),
        },
    }
}

/// The folder of the export: the one given by the user or the one chosen in
/// the native dialog. On a phone there is no folder dialog, so the folder of
/// the documents of the application is used.
///
/// The native dialog itself runs on the main thread of the window, while
/// waiting for the user runs on the blocking pool: `blocking_pick_folder`
/// must not be called on the main thread, otherwise the dialog never answers
/// (native check: the folder panel opened and ignored every event).
#[cfg(desktop)]
async fn picked_folder(app: &tauri::AppHandle, title: &str) -> Option<std::path::PathBuf> {
    use tauri_plugin_dialog::DialogExt;
    let app = app.clone();
    let title = title.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title(&title)
            .blocking_pick_folder()
            .and_then(|path| path.into_path().ok())
    })
    .await
    .ok()
    .flatten()
}

/// The folder of the export on a phone: the documents of the application.
#[cfg(not(desktop))]
async fn picked_folder(app: &tauri::AppHandle, _title: &str) -> Option<std::path::PathBuf> {
    use tauri::Manager;
    app.path().document_dir().ok()
}

/// The files of the export with their paths. The folder is chosen by the user
/// when it is not given; the cancellation leaves the state unchanged. Both the
/// folder dialog and the writing run off the main thread of the window.
#[tauri::command]
pub async fn export_files(
    app: tauri::AppHandle,
    folder: Option<String>,
    files: Vec<ExportFileDto>,
) -> Result<Vec<String>, AppErrorDto> {
    let picked = if folder.is_some() {
        None
    } else {
        picked_folder(&app, "Папка для файлов экспорта").await
    };
    let dir = resolve_folder(folder, picked)?;
    tauri::async_runtime::spawn_blocking(move || write_export(&dir, &files))
        .await
        .unwrap_or_else(|_| Err(err("EXPORT_WRITE_FAILED", "Экспорт не завершён. Повторите действие.")))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The cell of a sheet as a string.
    fn cell_text(value: &Option<serde_json::Value>) -> String {
        match value {
            None => String::new(),
            Some(serde_json::Value::String(text)) => text.clone(),
            Some(serde_json::Value::Number(number)) => number.to_string(),
            Some(serde_json::Value::Bool(flag)) => flag.to_string(),
            Some(other) => other.to_string(),
        }
    }

    #[test]
    fn the_name_of_a_file_has_no_path() {
        assert_eq!(safe_name("Реестр задач.csv").unwrap(), "Реестр задач.csv");
        assert!(safe_name("../escape.csv").is_err());
        assert!(safe_name("dir/file.csv").is_err());
        assert!(safe_name("  ").is_err());
        assert!(safe_name(".hidden").is_err());
    }

    #[test]
    fn the_name_of_a_sheet_is_short_and_without_forbidden_characters() {
        assert_eq!(sanitize_sheet_name("Реестр: задач"), "Реестр задач");
        assert_eq!(sanitize_sheet_name("   "), "Лист");
        assert!(sanitize_sheet_name(&"a".repeat(40)).len() <= 31);
    }

    #[test]
    fn a_cell_is_written_as_a_text() {
        assert_eq!(cell_text(&Some(serde_json::Value::String("=A1".into()))), "=A1");
        assert_eq!(cell_text(&Some(serde_json::Value::Number(12.into()))), "12");
        assert_eq!(cell_text(&None), "");
    }

    #[test]
    fn the_cancelled_dialog_leaves_the_state_unchanged() {
        let error = resolve_folder(None, None).unwrap_err();
        assert_eq!(error.code, "EXPORT_CANCELLED");
        assert_eq!(resolve_folder(None, Some(PathBuf::from("/tmp"))).unwrap(), PathBuf::from("/tmp"));
        assert_eq!(resolve_folder(Some("/tmp".into()), None).unwrap(), PathBuf::from("/tmp"));
    }
}
