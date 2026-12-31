//! SQLite 持久层桥接：实际 SQL 与表结构位于内嵌 Python 模块 `wreader_db.py`，
//! 这里提供类型化的 Rust 包装，供 Tauri 命令与窗口状态逻辑调用。

use pyo3::prelude::*;

macro_rules! py_json {
    ($func:literal $(, $arg:expr)*) => {{
        Python::with_gil(|py| {
            let module = py
                .import("wreader_db")
                .map_err(|e| format!("加载数据库模块失败: {}", e.value(py)))?;
            let result = module
                .call_method1($func, ($($arg,)*))
                .map_err(|e| e.value(py).to_string())?;
            result.extract::<String>().map_err(|e| e.to_string())
        })
    }};
}

macro_rules! py_ok {
    ($func:literal $(, $arg:expr)*) => {{
        Python::with_gil(|py| {
            let module = py
                .import("wreader_db")
                .map_err(|e| format!("加载数据库模块失败: {}", e.value(py)))?;
            module
                .call_method1($func, ($($arg,)*))
                .map_err(|e| e.value(py).to_string())?;
            Ok(())
        })
    }};
}

pub fn init(path: &str) -> Result<String, String> {
    py_json!("init", path)
}

pub fn close() -> Result<(), String> {
    py_ok!("close")
}

pub fn get_settings() -> Result<String, String> {
    py_json!("get_settings")
}

pub fn get_setting(key: &str) -> Result<String, String> {
    py_json!("get_setting", key)
}

pub fn set_settings(json: &str) -> Result<(), String> {
    py_ok!("set_settings", json)
}

pub fn import_txt_file(path: &str, title: &str) -> Result<String, String> {
    py_json!("import_txt_file", path, title)
}

pub fn import_txt_content(
    title: &str,
    content: &str,
    encoding: &str,
    size: u64,
) -> Result<String, String> {
    py_json!("import_txt_content", title, content, encoding, size)
}

pub fn list_books(query: &str) -> Result<String, String> {
    py_json!("list_books", query)
}

pub fn get_book(id: i64) -> Result<String, String> {
    py_json!("get_book", id)
}

pub fn get_chapter(book_id: i64, idx: i64) -> Result<String, String> {
    py_json!("get_chapter", book_id, idx)
}

pub fn set_chapter_content(book_id: i64, idx: i64, content: &str) -> Result<(), String> {
    py_ok!("set_chapter_content", book_id, idx, content)
}

pub fn save_progress(book_id: i64, chapter: i64, scroll: i64) -> Result<(), String> {
    py_ok!("save_progress", book_id, chapter, scroll)
}

pub fn activate_book(book_id: i64) -> Result<String, String> {
    py_json!("activate_book", book_id)
}

pub fn delete_book(id: i64) -> Result<String, String> {
    py_json!("delete_book", id)
}

pub fn update_book(id: i64, title: &str, author: &str) -> Result<(), String> {
    py_ok!("update_book", id, title, author)
}

pub fn search_books(query: &str, book_id: i64, limit: i64) -> Result<String, String> {
    py_json!("search_books", query, book_id, limit)
}

pub fn add_online_book(payload_json: &str) -> Result<String, String> {
    py_json!("add_online_book", payload_json)
}

pub fn bs_list() -> Result<String, String> {
    py_json!("bs_list")
}

pub fn bs_get(id: i64) -> Result<String, String> {
    py_json!("bs_get", id)
}

pub fn bs_get_by_name(name: &str) -> Result<String, String> {
    py_json!("bs_get_by_name", name)
}

pub fn bs_import(items_json: &str, default_group: &str) -> Result<String, String> {
    py_json!("bs_import", items_json, default_group)
}

pub fn bs_save(src_json: &str) -> Result<String, String> {
    py_json!("bs_save", src_json)
}

pub fn bs_toggle(id: i64, enable: bool) -> Result<(), String> {
    py_ok!("bs_toggle", id, enable)
}

pub fn bs_delete(id: i64) -> Result<(), String> {
    py_ok!("bs_delete", id)
}

pub fn bs_count() -> Result<i64, String> {
    Python::with_gil(|py| {
        let module = py
            .import("wreader_db")
            .map_err(|e| format!("加载数据库模块失败: {}", e.value(py)))?;
        let result = module
            .call_method1("bs_count", ())
            .map_err(|e| e.value(py).to_string())?;
        result.extract::<i64>().map_err(|e| e.to_string())
    })
}

pub fn migrate(config_json: &str, items_json: &str) -> Result<String, String> {
    py_json!("migrate", config_json, items_json)
}
