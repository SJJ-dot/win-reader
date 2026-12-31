//! 书架与阅读数据命令：本地 TXT 导入（章节查找入库）、书架列表、章节读取、正文搜索、阅读进度。

use serde_json::Value;

use crate::db;
use crate::python;

fn parse_value(text: &str) -> Result<Value, String> {
    serde_json::from_str(text).map_err(|e| format!("数据解析失败: {e}"))
}

/// 导入本地 TXT：读取文件、探测编码、查找章节并全部写入 SQLite。返回书籍信息
#[tauri::command]
pub async fn import_txt_path(path: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || parse_value(&db::import_txt_file(&path, "")?))
        .await
        .map_err(|e| format!("导入任务异常: {e}"))?
}

/// 导入拖放进窗口的 TXT 内容
#[tauri::command]
pub async fn import_txt_content(
    title: String,
    content: String,
    encoding: String,
    size: u64,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        parse_value(&db::import_txt_content(&title, &content, &encoding, size)?)
    })
    .await
    .map_err(|e| format!("导入任务异常: {e}"))?
}

/// 书架列表（按最近阅读/加入时间排序），query 可按书名、作者筛选
#[tauri::command]
pub async fn shelf_list(query: Option<String>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        parse_value(&db::list_books(query.as_deref().unwrap_or(""))?)
    })
    .await
    .map_err(|e| format!("任务执行异常: {e}"))?
}

/// 书籍详情 + 章节目录（不含正文）
#[tauri::command]
pub async fn shelf_get_book(id: i64) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || parse_value(&db::get_book(id)?))
        .await
        .map_err(|e| format!("任务执行异常: {e}"))?
}

/// 读取章节正文；在线书籍正文未缓存时调用书源抓取并写回数据库
#[tauri::command]
pub async fn shelf_get_chapter(book_id: i64, idx: i64) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let text = db::get_chapter(book_id, idx)?;
        let mut ch = parse_value(&text)?;
        let content_empty = ch["content"].as_str().map(|s| s.trim().is_empty()).unwrap_or(true);
        let url = ch["url"].as_str().unwrap_or("").to_string();
        if content_empty && !url.is_empty() {
            let book = parse_value(&db::get_book(book_id)?)?;
            let source_id = book["book"]["sourceId"].as_i64().unwrap_or(0);
            let source_name = book["book"]["sourceName"].as_str().unwrap_or("").to_string();
            // 优先按 id 取书源；书源被删后重新导入会生成新 id，此时按保存的书源名称兜底
            let mut fetched_src = if source_id > 0 {
                db::bs_get(source_id).ok()
            } else {
                None
            };
            if fetched_src.is_none() && !source_name.is_empty() {
                fetched_src = db::bs_get_by_name(&source_name).ok();
            }
            let src_raw = fetched_src.ok_or_else(|| {
                if source_id <= 0 && source_name.is_empty() {
                    "该书籍缺少书源信息，无法加载在线章节".to_string()
                } else {
                    "原书源已被删除，无法加载在线章节".to_string()
                }
            })?;
            let src = parse_value(&src_raw)?;
            let script = src["js"].as_str().unwrap_or("").to_string();
            if !src["enable"].as_bool().unwrap_or(false) {
                return Err(format!("书源已停用: {source_name}"));
            }
            let key = format!("content:{url}");
            let fetched =
                python::exec_script_task(&script, "getChapterContent", Some(&url), None, Some(&key))?;
            let text = if fetched.is_empty() {
                String::new()
            } else if fetched.starts_with('"') {
                // 脚本返回 JSON 字符串（带引号）时还原
                serde_json::from_str::<String>(&fetched).unwrap_or(fetched)
            } else {
                fetched
            };
            let cleaned = text.trim().to_string();
            if cleaned.is_empty() {
                return Err("书源返回的章节内容为空".into());
            }
            db::set_chapter_content(book_id, idx, &cleaned)?;
            ch["content"] = Value::String(cleaned);
        }
        Ok(ch)
    })
    .await
    .map_err(|e| format!("任务执行异常: {e}"))?
}

/// 在线书源书籍加入书架（书籍元信息与带 URL 的章节目录来自书源测试页）
#[tauri::command]
pub async fn shelf_add_online(payload: Value) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let text = db::add_online_book(&payload.to_string())?;
        parse_value(&text)
    })
    .await
    .map_err(|e| format!("任务执行异常: {e}"))?
}

#[tauri::command]
pub async fn shelf_delete(id: i64) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || parse_value(&db::delete_book(id)?))
        .await
        .map_err(|e| format!("任务执行异常: {e}"))?
}

/// 把指定书籍设为所在书名聚合组的「在读书源」，返回合并了组阅读进度的书籍信息
#[tauri::command]
pub async fn shelf_activate_book(id: i64) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || parse_value(&db::activate_book(id)?))
        .await
        .map_err(|e| format!("任务执行异常: {e}"))?
}

#[tauri::command]
pub async fn shelf_update(id: i64, title: String, author: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || db::update_book(id, &title, &author))
        .await
        .map_err(|e| format!("任务执行异常: {e}"))?
}

#[tauri::command]
pub async fn shelf_save_progress(book_id: i64, chapter: i64, scroll_top: i64) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || db::save_progress(book_id, chapter, scroll_top))
        .await
        .map_err(|e| format!("任务执行异常: {e}"))?
}

/// 搜索：书名/作者匹配的书籍 + 正文匹配的章节片段
#[tauri::command]
pub async fn shelf_search(query: String, book_id: Option<i64>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let q = query.trim();
        if q.is_empty() {
            return Ok(serde_json::json!({ "books": [], "hits": [] }));
        }
        parse_value(&db::search_books(q, book_id.unwrap_or(0), 200)?)
    })
    .await
    .map_err(|e| format!("任务执行异常: {e}"))?
}
