use serde::{Deserialize, Serialize};
use std::collections::HashMap;

use crate::db;
use crate::python;

fn default_version() -> u32 {
    1
}
fn default_true() -> bool {
    true
}
fn default_delay() -> i32 {
    -1
}

/// 单个书源（导入解析 / 编辑保存 / 数据库往返共用）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SourceInput {
    #[serde(default)]
    pub id: i64,
    #[serde(default, alias = "source")]
    pub name: String,
    #[serde(default, alias = "grp")]
    pub group: String,
    #[serde(default)]
    pub js: String,
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub original: bool,
    #[serde(default = "default_true")]
    pub enable: bool,
    #[serde(rename = "requestDelay", alias = "request_delay", default = "default_delay")]
    pub request_delay: i32,
    #[serde(default)]
    pub website: String,
    #[serde(default)]
    pub comment: String,
}

/// 书源导入文件（兼容 camelCase / snake_case，以及顶层直接是数组的情况）
#[derive(Debug, Default, Deserialize)]
#[allow(dead_code)]
struct ImportFile {
    #[serde(default)]
    group: Option<String>,
    #[serde(default, alias = "bookSource", alias = "book_source")]
    book_source: Vec<serde_json::Value>,
    #[serde(default, alias = "pySource", alias = "py_source")]
    py_source: Vec<SourceInput>,
}

/// 解析导入文本（JSON 或 base64+gzip），返回 (默认分组, 书源列表)
fn parse_import(text: &str) -> Result<(String, Vec<SourceInput>), String> {
    let trimmed = text
        .trim()
        .trim_start_matches('\u{feff}')
        .trim();
    if trimmed.is_empty() {
        return Err("导入内容为空".into());
    }
    // 兼容 default.json.gzip（base64 + gzip）格式
    let decoded = if trimmed.starts_with('{') || trimmed.starts_with('[') {
        trimmed.to_string()
    } else {
        python::decode_gzip_b64(trimmed)?
    };
    let decoded = decoded.trim().trim_start_matches('\u{feff}').trim();
    if decoded.starts_with('[') {
        let items: Vec<SourceInput> =
            serde_json::from_str(decoded).map_err(|e| format!("书源 JSON 解析失败: {e}"))?;
        return Ok((String::new(), items));
    }
    let file: ImportFile =
        serde_json::from_str(decoded).map_err(|e| format!("书源 JSON 解析失败: {e}"))?;
    Ok((file.group.unwrap_or_default(), file.py_source))
}

#[tauri::command]
pub async fn bs_list() -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let text = db::bs_list()?;
        serde_json::from_str(&text).map_err(|e| format!("书源列表解析失败: {e}"))
    })
    .await
    .map_err(|e| format!("任务执行异常: {e}"))?
}

#[tauri::command]
pub async fn bs_get(id: i64) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let text = db::bs_get(id)?;
        serde_json::from_str(&text).map_err(|e| format!("书源解析失败: {e}"))
    })
    .await
    .map_err(|e| format!("任务执行异常: {e}"))?
}

#[tauri::command]
pub async fn bs_import_json(text: String) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (group, items) = parse_import(&text)?;
        let valid = items
            .iter()
            .filter(|s| !s.name.trim().is_empty() && !s.js.trim().is_empty())
            .count();
        if valid == 0 {
            return Err("未在导入内容中找到有效的书源（需要包含 pySource 列表，且每项有 source 与 js）".into());
        }
        let items_json = serde_json::to_string(&items).map_err(|e| e.to_string())?;
        let out = db::bs_import(&items_json, &group)?;
        serde_json::from_str(&out).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("导入任务异常: {e}"))?
}

#[tauri::command]
pub async fn bs_save(source: SourceInput) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let payload = serde_json::to_string(&source).map_err(|e| e.to_string())?;
        let out = db::bs_save(&payload)?;
        serde_json::from_str(&out).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("保存任务异常: {e}"))?
}

#[tauri::command]
pub async fn bs_toggle(id: i64, enable: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || db::bs_toggle(id, enable))
        .await
        .map_err(|e| format!("任务执行异常: {e}"))?
}

#[tauri::command]
pub async fn bs_delete(id: i64) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || db::bs_delete(id))
        .await
        .map_err(|e| format!("任务执行异常: {e}"))?
}

#[tauri::command]
pub async fn bs_source_count() -> Result<i64, String> {
    tauri::async_runtime::spawn_blocking(db::bs_count)
        .await
        .map_err(|e| format!("任务执行异常: {e}"))?
}

#[derive(Debug, Deserialize)]
pub struct BsCallParams {
    /// 书源名称
    pub source: String,
    pub func: String,
    #[serde(default)]
    pub param: Option<String>,
    #[serde(default)]
    pub param2: Option<String>,
}

/// 与 Android ScriptCallTargets 一致的任务标识推导
fn task_key(source_name: &str, func: &str, param: Option<&str>) -> Option<String> {
    match func {
        "search" => Some(format!("search:{source_name}")),
        "getDetails" => Some(format!("details:{}", param.unwrap_or_default())),
        "getChapterContent" => Some(format!("content:{}", param.unwrap_or_default())),
        _ => None,
    }
}

#[tauri::command]
pub async fn bs_call(params: BsCallParams) -> Result<String, String> {
    let raw = db::bs_get_by_name(&params.source)?;
    let src: serde_json::Value =
        serde_json::from_str(&raw).map_err(|e| format!("书源解析失败: {e}"))?;
    if !src["enable"].as_bool().unwrap_or(false) {
        return Err(format!("书源已停用: {}", params.source));
    }
    let script = src["js"].as_str().unwrap_or("").to_string();
    let func = params.func.clone();
    let key = task_key(&params.source, &func, params.param.as_deref());

    tauri::async_runtime::spawn_blocking(move || {
        python::exec_script_task(
            &script,
            &func,
            params.param.as_deref(),
            params.param2.as_deref(),
            key.as_deref(),
        )
    })
    .await
    .map_err(|e| format!("任务执行异常: {e}"))?
}

#[tauri::command]
pub fn bs_abort(key: String) -> Result<bool, String> {
    python::abort_task(&key)
}

/// 解析旧版 booksource.json 中的书源列表（供迁移使用）
pub fn normalize_legacy_sources(text: &str) -> String {
    if text.trim().is_empty() {
        return "[]".into();
    }
    let (group, items) = match parse_import(text) {
        Ok(v) => v,
        Err(_) => return "[]".into(),
    };
    let mut list: Vec<serde_json::Value> = Vec::new();
    let mut seen: HashMap<String, usize> = HashMap::new();
    for mut item in items {
        if item.name.trim().is_empty() || item.js.trim().is_empty() {
            continue;
        }
        if item.group.is_empty() {
            item.group = group.clone();
        }
        let value = serde_json::to_value(&item).unwrap_or(serde_json::Value::Null);
        if let Some(&idx) = seen.get(&item.name) {
            list[idx] = value;
        } else {
            seen.insert(item.name.clone(), list.len());
            list.push(value);
        }
    }
    serde_json::to_string(&list).unwrap_or_else(|_| "[]".into())
}
