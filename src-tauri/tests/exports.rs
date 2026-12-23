//! T32 — export of the data into CSV and Excel.
//!
//! The XLSX file is read back by an independent reader: the archive of the
//! book is opened, the shared strings and the sheets are parsed and the rows
//! are compared with the exported data.
use std::io::Read;
use std::path::{Path, PathBuf};

use serde_json::json;
use traceteam_lib::files::export::{write_export, ExportFileDto, ExportSheetDto};

const PRIVATE_NOTE: &str = "Личная заметка: обсудить SSO с отделом безопасности";

fn sheet(name: &str, columns: &[&str], rows: Vec<Vec<Option<serde_json::Value>>>) -> ExportSheetDto {
    ExportSheetDto {
        name: name.to_string(),
        columns: columns.iter().map(|c| c.to_string()).collect(),
        rows,
    }
}

/// Reads the entries of the archive of the book.
fn read_archive(path: &Path) -> Vec<(String, String)> {
    let file = std::fs::File::open(path).unwrap();
    let mut archive = zip::ZipArchive::new(file).unwrap();
    let mut entries = Vec::new();
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).unwrap();
        let name = entry.name().to_string();
        let mut text = String::new();
        entry.read_to_string(&mut text).unwrap();
        entries.push((name, text));
    }
    entries
}

/// The shared strings of the book in the order of the table.
fn shared_strings(entries: &[(String, String)]) -> Vec<String> {
    let xml = entries
        .iter()
        .find(|(name, _)| name == "xl/sharedStrings.xml")
        .map(|(_, text)| text.clone())
        .unwrap_or_default();
    let mut strings = Vec::new();
    let mut rest = xml.as_str();
    while let Some(start) = rest.find("<si>") {
        rest = &rest[start + 4..];
        let end = rest.find("</si>").unwrap_or(rest.len());
        let block = &rest[..end];
        let mut text = String::new();
        let mut cursor = block;
        while let Some(open) = cursor.find("<t") {
            cursor = &cursor[open..];
            let Some(close) = cursor.find('>') else { break };
            let after = &cursor[close + 1..];
            let close_tag = after.find("</t>").unwrap_or(after.len());
            text.push_str(&decode(&after[..close_tag]));
            cursor = &after[close_tag..];
        }
        strings.push(text);
        rest = &rest[end.min(rest.len())..];
    }
    strings
}

/// The text of a cell of the XML without the entities.
fn decode(text: &str) -> String {
    text.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

/// The column of a cell reference such as "AB12".
fn column_of(reference: &str) -> usize {
    let mut column = 0usize;
    for character in reference.chars() {
        if !character.is_ascii_alphabetic() {
            break;
        }
        column = column * 26 + (character.to_ascii_uppercase() as usize - 'A' as usize + 1);
    }
    column - 1
}

/// The rows of the first sheet of the book as text.
fn read_sheet(entries: &[(String, String)], strings: &[String]) -> Vec<Vec<Option<String>>> {
    let xml = entries
        .iter()
        .find(|(name, _)| name.starts_with("xl/worksheets/sheet"))
        .map(|(_, text)| text.clone())
        .unwrap_or_default();
    let mut rows: Vec<Vec<Option<String>>> = Vec::new();
    for block in xml.split("<row ").skip(1) {
        let block = block.split("</row>").next().unwrap_or(block);
        let mut cells: Vec<Option<String>> = Vec::new();
        let mut cursor = block;
        while let Some(start) = cursor.find("<c ") {
            cursor = &cursor[start..];
            let end = cursor.find("</c>").unwrap_or(cursor.len());
            let cell = &cursor[..end];
            cursor = &cursor[end..];
            let reference = cell
                .split("r=\"")
                .nth(1)
                .and_then(|rest| rest.split('"').next())
                .unwrap_or("A1")
                .to_string();
            let column = column_of(&reference);
            if cells.len() <= column {
                cells.resize(column + 1, None);
            }
            cells[column] = cell_value(cell, strings);
        }
        rows.push(cells);
    }
    rows
}

/// The value of a cell of the XML.
fn cell_value(cell: &str, strings: &[String]) -> Option<String> {
    let kind = cell
        .split("t=\"")
        .nth(1)
        .and_then(|rest| rest.split('"').next())
        .unwrap_or("n");
    if kind == "s" {
        let index: usize = cell
            .split("<v>")
            .nth(1)
            .and_then(|rest| rest.split("</v>").next())
            .and_then(|text| text.trim().parse().ok())
            .unwrap_or(usize::MAX);
        return strings.get(index).cloned();
    }
    if kind == "inlineStr" {
        let mut text = String::new();
        let mut inside = cell;
        while let Some(open) = inside.find("<t") {
            inside = &inside[open..];
            let Some(close) = inside.find('>') else { break };
            let after = &inside[close + 1..];
            let close_tag = after.find("</t>").unwrap_or(after.len());
            text.push_str(&decode(&after[..close_tag]));
            inside = &after[close_tag..];
        }
        return Some(text);
    }
    cell.split("<v>")
        .nth(1)
        .and_then(|rest| rest.split("</v>").next())
        .map(|text| decode(text.trim()))
}

fn export_files() -> Vec<ExportFileDto> {
    vec![
        ExportFileDto {
            name: "Реестр задач.csv".into(),
            format: "csv".into(),
            content: Some("Уровень;Ключ;Название\r\nВерхний уровень;TT-114;Проверка адреса\r\n".into()),
            sheets: None,
        },
        ExportFileDto {
            name: "TraceTeam-2026-12-07_2026-12-13.xlsx".into(),
            format: "xlsx".into(),
            content: None,
            sheets: Some(vec![
                sheet(
                    "Загрузка сотрудников",
                    &["Сотрудник", "Плановые часы", "Доступно ч", "%"],
                    vec![
                        vec![
                            Some(json!("Сидоров Алексей")),
                            Some(json!(48)),
                            Some(json!(40)),
                            Some(json!(120)),
                        ],
                        vec![
                            Some(json!("Иванов Илья")),
                            Some(json!(36)),
                            Some(json!(40)),
                            Some(json!(90)),
                        ],
                    ],
                ),
                sheet(
                    "Аналитика",
                    &["Блок", "Значение", "Часы"],
                    vec![vec![Some(json!("Итоги")), Some(json!("Верхний уровень")), Some(json!(344))]],
                ),
            ]),
        },
    ]
}

#[test]
fn the_files_are_published_only_after_a_successful_write() {
    let dir = std::env::temp_dir().join(format!("traceteam-export-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();

    let paths = write_export(&dir, &export_files()).unwrap();
    assert_eq!(paths.len(), 2);
    assert!(paths.iter().all(|path| Path::new(path).is_file()));

    // The temporary files are gone, only the final names remain.
    let names: Vec<String> = std::fs::read_dir(&dir)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().to_string())
        .collect();
    assert_eq!(names.len(), 2);
    assert!(names.contains(&"Реестр задач.csv".to_string()));
    assert!(names.contains(&"TraceTeam-2026-12-07_2026-12-13.xlsx".to_string()));
    // No PDF and no temporary file are produced.
    assert!(!names.iter().any(|name| name.ends_with(".pdf")));
    assert!(!names.iter().any(|name| name.ends_with(".part")));

    // The CSV keeps the BOM and the content of the application layer.
    let csv = std::fs::read(dir.join("Реестр задач.csv")).unwrap();
    assert_eq!(&csv[..3], &[0xEF, 0xBB, 0xBF]);
    let text = String::from_utf8(csv[3..].to_vec()).unwrap();
    assert!(text.contains("Верхний уровень;TT-114;Проверка адреса"));

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn the_book_is_read_back_by_an_independent_reader() {
    let dir = std::env::temp_dir().join(format!("traceteam-export-read-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let paths = write_export(&dir, &export_files()).unwrap();
    let book = paths.iter().find(|path| path.ends_with(".xlsx")).unwrap();

    let entries = read_archive(Path::new(book));
    assert!(entries.iter().any(|(name, _)| name == "xl/workbook.xml"));
    let strings = shared_strings(&entries);
    let rows = read_sheet(&entries, &strings);

    // The header and the rows of the first sheet match the exported data.
    assert_eq!(rows[0][0], Some("Сотрудник".to_string()));
    assert_eq!(rows[0][1], Some("Плановые часы".to_string()));
    assert_eq!(rows[1][0], Some("Сидоров Алексей".to_string()));
    assert_eq!(rows[1][1], Some("48".to_string()));
    assert_eq!(rows[1][2], Some("40".to_string()));
    assert_eq!(rows[1][3], Some("120".to_string()));
    assert_eq!(rows[2][0], Some("Иванов Илья".to_string()));
    assert_eq!(rows[2][1], Some("36".to_string()));

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn the_private_note_is_not_in_the_string_resources_of_the_book() {
    let dir = std::env::temp_dir().join(format!("traceteam-export-note-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let files = vec![ExportFileDto {
        name: "TraceTeam-note.xlsx".into(),
        format: "xlsx".into(),
        content: None,
        sheets: Some(vec![sheet(
            "Загрузка сотрудников",
            &["Сотрудник", "Плановые часы"],
            vec![vec![Some(json!("Сидоров Алексей")), Some(json!(48))]],
        )]),
    }];
    let paths = write_export(&dir, &files).unwrap();
    let entries = read_archive(Path::new(&paths[0]));
    for (name, text) in &entries {
        assert!(
            !text.contains(PRIVATE_NOTE),
            "the private note must not appear in {name}"
        );
    }

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn an_unavailable_folder_is_reported_without_any_file() {
    let missing = std::env::temp_dir().join(format!("traceteam-export-missing-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&missing);
    let error = write_export(&missing, &export_files()).unwrap_err();
    assert_eq!(error.code, "EXPORT_FOLDER_UNAVAILABLE");
    assert!(!missing.exists());
}

#[test]
fn the_name_of_a_file_without_a_path_is_accepted() {
    let dir = std::env::temp_dir().join(format!("traceteam-export-name-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let files = vec![ExportFileDto {
        name: "../escape.csv".into(),
        format: "csv".into(),
        content: Some("a;b\r\n".into()),
        sheets: None,
    }];
    let error = write_export(&dir, &files).unwrap_err();
    assert_eq!(error.code, "INVALID_FILE_NAME");
    assert!(std::fs::read_dir(&dir).unwrap().next().is_none());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn the_path_of_the_files_is_inside_the_chosen_folder() {
    let dir: PathBuf = std::env::temp_dir().join(format!("traceteam-export-path-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let paths = write_export(&dir, &export_files()).unwrap();
    for path in &paths {
        assert!(path.starts_with(dir.to_str().unwrap()));
    }
    let _ = std::fs::remove_dir_all(&dir);
}
