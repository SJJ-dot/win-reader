use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use tauri::AppHandle;

use crate::python;
use crate::resolve_config_dir;

fn default_version() -> u32 {
    1
}
fn default_true() -> bool {
    true
}
fn default_delay() -> i32 {
    -1
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PySource {
    pub source: String,
    #[serde(default)]
    pub js: String,
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub original: bool,
    #[serde(default = "default_true")]
    pub enable: bool,
    #[serde(rename = "requestDelay", default = "default_delay")]
    pub request_delay: i32,
    #[serde(default)]
    pub website: String,
    #[serde(default)]
    pub comment: String,
}

#[derive(Debug, Serialize, Deserialize, Default)]
struct BookSourceFile {
    #[serde(default)]
    group: Option<String>,
    #[serde(default)]
    book_source: Vec<serde_json::Value>,
    #[serde(default)]
    py_source: Vec<PySource>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SourceInfo {
    pub name: String,
    pub version: u32,
    pub enable: bool,
}

#[derive(Debug, Serialize)]
pub struct ImportSummary {
    pub added: usize,
    pub updated: usize,
    pub removed: usize,
    pub total: usize,
}

fn sources_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = resolve_config_dir(app)?;
    Ok(dir.join("booksource.json"))
}

fn load_file(app: &AppHandle) -> BookSourceFile {
    let path = match sources_path(app) {
        Ok(p) => p,
        Err(_) => return BookSourceFile::default(),
    };
    fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn save_file(app: &AppHandle, file: &BookSourceFile) -> Result<(), String> {
    let path = sources_path(app)?;
    let json = serde_json::to_string_pretty(file).map_err(|e| format!("序列化书源失败: {e}"))?;
    fs::write(path, json).map_err(|e| format!("保存书源失败: {e}"))
}

#[tauri::command]
pub fn bs_list(app: AppHandle) -> Result<Vec<SourceInfo>, String> {
    let file = load_file(&app);
    Ok(file
        .py_source
        .iter()
        .map(|s| SourceInfo {
            name: s.source.clone(),
            version: s.version,
            enable: s.enable,
        })
        .collect())
}

#[tauri::command]
pub fn bs_import_json(app: AppHandle, text: String) -> Result<ImportSummary, String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err("导入内容为空".into());
    }
    // 兼容 default.json.gzip（base64 + gzip）格式
    let decoded = if trimmed.starts_with('{') {
        trimmed.to_string()
    } else {
        python::decode_gzip_b64(trimmed)?
    };
    let incoming: BookSourceFile =
        serde_json::from_str(&decoded).map_err(|e| format!("书源 JSON 解析失败: {e}"))?;

    let mut file = load_file(&app);
    let mut added = 0usize;
    let mut updated = 0usize;
    let mut removed = 0usize;

    let mut existing: std::collections::HashMap<String, PySource> = file
        .py_source
        .iter()
        .map(|s| (s.source.clone(), s.clone()))
        .collect();

    for src in incoming.py_source {
        if src.source.trim().is_empty() || src.js.trim().is_empty() {
            continue;
        }
        match existing.remove(&src.source) {
            None => {
                added += 1;
                file.py_source.push(src);
            }
            Some(old) => {
                if old.js != src.js {
                    let mut new = src;
                    new.version = old.version + 1;
                    let idx = file
                        .py_source
                        .iter()
                        .position(|s| s.source == new.source)
                        .unwrap();
                    file.py_source[idx] = new;
                }
                updated += 1;
            }
        }
    }
    if !existing.is_empty() {
        removed = existing.len();
        file.py_source.retain(|s| !existing.contains_key(&s.source));
    }

    let total = file.py_source.len();
    if file.group.is_none() {
        file.group = incoming.group;
    }
    save_file(&app, &file)?;
    Ok(ImportSummary {
        added,
        updated,
        removed,
        total,
    })
}

#[tauri::command]
pub fn bs_toggle(app: AppHandle, name: String, enable: bool) -> Result<(), String> {
    let mut file = load_file(&app);
    match file.py_source.iter_mut().find(|s| s.source == name) {
        Some(s) => {
            s.enable = enable;
            save_file(&app, &file)
        }
        None => Err(format!("书源不存在: {name}")),
    }
}

#[tauri::command]
pub fn bs_delete(app: AppHandle, name: String) -> Result<usize, String> {
    let mut file = load_file(&app);
    let before = file.py_source.len();
    file.py_source.retain(|s| s.source != name);
    let removed = before - file.py_source.len();
    if removed == 0 {
        return Err(format!("书源不存在: {name}"));
    }
    save_file(&app, &file)?;
    Ok(removed)
}

#[derive(Debug, Deserialize)]
pub struct BsCallParams {
    pub source: String,
    pub func: String,
    #[serde(default)]
    pub param: Option<String>,
    #[serde(default)]
    pub param2: Option<String>,
}

/// 与 Android ScriptCallTargets 一致的任务标识推导
fn task_key(source_id: &str, func: &str, param: Option<&str>) -> Option<String> {
    match func {
        "search" => Some(format!("search:{source_id}")),
        "getDetails" => Some(format!("details:{}", param.unwrap_or_default())),
        "getChapterContent" => Some(format!("content:{}", param.unwrap_or_default())),
        _ => None,
    }
}

#[tauri::command]
pub async fn bs_call(
    app: AppHandle,
    params: BsCallParams,
) -> Result<String, String> {
    let file = load_file(&app);
    let src = file
        .py_source
        .iter()
        .find(|s| s.source == params.source)
        .ok_or_else(|| format!("书源不存在: {}", params.source))?;
    if !src.enable {
        return Err(format!("书源已停用: {}", params.source));
    }
    let script = src.js.clone();
    let func = params.func.clone();
    let key = task_key(&params.source, &func, params.param.as_deref());

    tauri::async_runtime::spawn_blocking(move || {
        python::exec_script_task(&script, &func, params.param.as_deref(), params.param2.as_deref(), key.as_deref())
    })
    .await
    .map_err(|e| format!("任务执行异常: {e}"))?
}

#[tauri::command]
pub fn bs_abort(key: String) -> Result<bool, String> {
    python::abort_task(&key)
}

#[tauri::command]
pub fn bs_source_count(app: AppHandle) -> Result<usize, String> {
    Ok(load_file(&app).py_source.len())
}
