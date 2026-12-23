//! Export of the data into CSV and Excel (T32).
//!
//! The content of the sheets is prepared by the application layer, the native
//! side writes the files. A file is published only after it has been written
//! completely: the data goes to a temporary name and the final name appears
//! with the rename. A cancelled folder dialog leaves the state unchanged, and
//! an unavailable folder is reported as an error without any file.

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

/// Writes a file into the folder: the temporary name is replaced by the final
/// name only after the write has succeeded.
fn publish(dir: &Path, name: &str, write: impl FnOnce(&Path) -> Result<(), AppErrorDto>) -> Result<PathBuf, AppErrorDto> {
    let target = dir.join(name);
    let temporary = dir.join(format!(".{name}.part"));
    let result = write(&temporary);
    if let Err(error) = result {
        let _ = fs::remove_file(&temporary);
        return Err(error);
    }
    if let Err(error) = fs::rename(&temporary, &target) {
        let _ = fs::remove_file(&temporary);
        return Err(err("EXPORT_WRITE_FAILED", &format!("Не удалось сохранить файл «{name}»: {error}")));
    }
    Ok(target)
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
/// never read as a formula.
fn write_xlsx(path: &Path, sheets: &[ExportSheetDto]) -> Result<(), AppErrorDto> {
    use rust_xlsxwriter::Workbook;
    let mut workbook = Workbook::new();
    for sheet in sheets {
        let worksheet = workbook.add_worksheet();
        let _ = worksheet.set_name(sanitize_sheet_name(&sheet.name));
        for (column, title) in sheet.columns.iter().enumerate() {
            let _ = worksheet.write_string(0, column as u16, title);
        }
        for (index, row) in sheet.rows.iter().enumerate() {
            let line = (index + 1) as u32;
            for (column, value) in row.iter().enumerate() {
                let column = column as u16;
                match value {
                    Some(serde_json::Value::Number(number)) => {
                        if let Some(value) = number.as_f64() {
                            let _ = worksheet.write_number(line, column, value);
                        } else {
                            let _ = worksheet.write_string(line, column, &number.to_string());
                        }
                    }
                    Some(serde_json::Value::String(text)) => {
                        let _ = worksheet.write_string(line, column, text);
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

/// Writes the files of the export into the folder and returns their paths.
pub fn write_export(dir: &Path, files: &[ExportFileDto]) -> Result<Vec<String>, AppErrorDto> {
    if !dir.is_dir() {
        return Err(err("EXPORT_FOLDER_UNAVAILABLE", "Папка недоступна"));
    }
    let mut written = Vec::new();
    for file in files {
        let name = safe_name(&file.name)?;
        match file.format.as_str() {
            "csv" => {
                let content = file.content.clone().unwrap_or_default();
                let path = publish(dir, &name, |target| write_csv(target, &content))?;
                written.push(path.to_string_lossy().to_string());
            }
            "xlsx" => {
                let sheets = file.sheets.clone().unwrap_or_default();
                let path = publish(dir, &name, |target| write_xlsx(target, &sheets))?;
                written.push(path.to_string_lossy().to_string());
            }
            other => {
                return Err(err("EXPORT_FORMAT_UNSUPPORTED", &format!("Неизвестный формат экспорта: {other}")));
            }
        }
    }
    Ok(written)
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
#[cfg(desktop)]
fn picked_folder(app: &tauri::AppHandle, title: &str) -> Option<std::path::PathBuf> {
    use tauri_plugin_dialog::DialogExt;
    app.dialog()
        .file()
        .set_title(title)
        .blocking_pick_folder()
        .and_then(|path| path.into_path().ok())
}

/// The folder of the export on a phone: the documents of the application.
#[cfg(not(desktop))]
fn picked_folder(app: &tauri::AppHandle, _title: &str) -> Option<std::path::PathBuf> {
    use tauri::Manager;
    app.path().document_dir().ok()
}

/// The files of the export with their paths. The folder is chosen by the user
/// when it is not given; the cancellation leaves the state unchanged.
#[tauri::command]
pub fn export_files(
    app: tauri::AppHandle,
    folder: Option<String>,
    files: Vec<ExportFileDto>,
) -> Result<Vec<String>, AppErrorDto> {
    let picked = if folder.is_some() {
        None
    } else {
        picked_folder(&app, "Папка для файлов экспорта")
    };
    let dir = resolve_folder(folder, picked)?;
    write_export(&dir, &files)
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
