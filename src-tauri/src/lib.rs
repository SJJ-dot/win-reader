use std::collections::HashMap;
use std::fs;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

mod booksource;
mod browser;
mod db;
mod python;
mod shelf;

use booksource::{
    bs_abort, bs_call, bs_delete, bs_get, bs_import_json, bs_list, bs_save, bs_source_count,
    bs_toggle,
};
use shelf::{
    import_txt_content, import_txt_path, shelf_activate_book, shelf_add_online, shelf_delete,
    shelf_get_book, shelf_get_chapter, shelf_list, shelf_save_progress, shelf_search,
    shelf_update,
};

fn encode_post(data: &str, encoding: &str) -> Result<Vec<u8>, String> {
    let encoding = encoding_rs::Encoding::for_label(encoding.as_bytes())
        .unwrap_or(encoding_rs::UTF_8);
    Ok(encoding.encode(data).0.into_owned())
}
const GITHUB_REPO: &str = "SJJ-dot/win-reader";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[serde(default)]
pub struct ThemeConfig {
    /// dark / light / green / warm / custom
    pub mode: String,
    pub bg: String,
    pub fg: String,
    pub toolbar_bg: String,
    pub accent: String,
    pub muted: String,
}

impl Default for ThemeConfig {
    fn default() -> Self {
        Self {
            mode: "dark".into(),
            bg: "#1e1e1e".into(),
            fg: "#d4d4d4".into(),
            toolbar_bg: "#252526".into(),
            accent: "#007acc".into(),
            muted: "#858585".into(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadingProgress {
    pub chapter: usize,
    pub scroll_top: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowBounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[serde(default)]
pub struct ReaderConfig {
    pub theme: ThemeConfig,
    pub font_size: u32,
    pub line_height: f32,
    pub paragraph_gap: u32,
    pub letter_spacing: f32,
    pub max_width: u32,
    pub page_padding: u32,
    pub font_family: String,
    /// 旧版 JSON 配置遗留字段，仅用于迁移兼容
    pub last_file: Option<String>,
    /// 旧版 JSON 配置遗留字段，仅用于迁移兼容
    pub progress: HashMap<String, ReadingProgress>,
    /// 最后阅读的书籍 ID（存于 SQLite settings 表）
    pub last_book_id: Option<i64>,
    pub window: Option<WindowBounds>,
}

impl Default for ReaderConfig {
    fn default() -> Self {
        Self {
            theme: ThemeConfig::default(),
            font_size: 20,
            line_height: 1.8,
            paragraph_gap: 12,
            letter_spacing: 0.02,
            max_width: 860,
            page_padding: 8,
            font_family: String::new(),
            last_file: None,
            progress: HashMap::new(),
            last_book_id: None,
            window: None,
        }
    }
}

fn exe_dir() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    exe.parent().map(|p| p.to_path_buf())
}

/// exe 同目录下的位置指针文件，记录自定义配置目录
fn pointer_path(app: &AppHandle) -> Option<PathBuf> {
    exe_dir().map(|d| d.join("config.location"))
}

fn dir_writable(dir: &PathBuf) -> bool {
    let test = dir.join(".wreader-write-test");
    match fs::OpenOptions::new().create_new(true).write(true).open(&test) {
        Ok(_) => {
            let _ = fs::remove_file(&test);
            true
        }
        Err(_) => false,
    }
}

/// 解析配置目录：位置指针 > exe 同目录（不可写则回退 app_config_dir）
pub(crate) fn resolve_config_dir(app: &AppHandle) -> Result<PathBuf, String> {
    if let Some(ptr) = pointer_path(app) {
        if let Ok(text) = fs::read_to_string(&ptr) {
            let dir = PathBuf::from(text.trim());
            if !text.trim().is_empty() && dir.is_dir() {
                return Ok(dir);
            }
        }
    }
    if let Some(dir) = exe_dir() {
        if dir_writable(&dir) {
            return Ok(dir);
        }
    }
    app.path()
        .app_config_dir()
        .map_err(|e| format!("无法获取配置目录: {e}"))
}

/// 旧版 JSON 配置文件名跟随 exe 文件名：wreader.exe -> wreader_config.json（仅迁移时读取）
fn config_file_name() -> String {
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.file_stem().map(|s| s.to_string_lossy().into_owned()))
        .map(|stem| format!("{stem}_config.json"))
        .unwrap_or_else(|| "config.json".into())
}

/// SQLite 数据库文件名跟随 exe 文件名：wreader.exe -> wreader.db
fn db_file_name() -> String {
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.file_stem().map(|s| s.to_string_lossy().into_owned()))
        .map(|stem| format!("{stem}.db"))
        .unwrap_or_else(|| "wreader.db".into())
}

fn db_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = resolve_config_dir(app)?;
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建数据目录: {e}"))?;
    Ok(dir.join(db_file_name()))
}

/// 启动时初始化 SQLite，并把旧版 JSON 配置 / 书源文件迁移进数据库
fn init_storage(app: &AppHandle) -> Result<(), String> {
    let path = db_path(app)?;
    db::init(&path.to_string_lossy())?;
    let migrated = db::get_setting("migrated").map(|v| v == "true").unwrap_or(false);
    if !migrated {
        let dir = resolve_config_dir(app)?;
        let mut legacy_candidates = vec![dir.join(config_file_name()), dir.join("config.json")];
        if let Ok(legacy_dir) = app.path().app_config_dir() {
            legacy_candidates.push(legacy_dir.join("config.json"));
        }
        let mut cfg_text = String::new();
        for cand in legacy_candidates {
            if let Ok(text) = fs::read_to_string(&cand) {
                if !text.trim().is_empty() {
                    cfg_text = text;
                    break;
                }
            }
        }
        let bs_text = fs::read_to_string(dir.join("booksource.json")).unwrap_or_default();
        let items_json = booksource::normalize_legacy_sources(&bs_text);
        let summary = db::migrate(&cfg_text, &items_json)?;
        eprintln!("[db] 旧数据迁移完成: {summary}");
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigLocation {
    /// 数据库文件完整路径
    pub path: String,
    /// 是否为用户自定义位置
    pub custom: bool,
}

#[tauri::command]
async fn pick_txt_file(app: AppHandle) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let picked = app
            .dialog()
            .file()
            .add_filter("Text Files", &["txt"])
            .blocking_pick_file();
        Ok(picked.map(|p| p.to_string()))
    })
    .await
    .map_err(|e| format!("文件对话框异常: {e}"))?
}

#[tauri::command]
async fn pick_config_dir(app: AppHandle) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let picked = app.dialog().file().blocking_pick_folder();
        Ok(picked.map(|p| p.to_string()))
    })
    .await
    .map_err(|e| format!("文件夹对话框异常: {e}"))?
}

#[tauri::command]
fn get_config_location(app: AppHandle) -> Result<ConfigLocation, String> {
    let path = db_path(&app)?;
    let custom = pointer_path(&app).map(|p| p.exists()).unwrap_or(false);
    Ok(ConfigLocation {
        path: path.to_string_lossy().into_owned(),
        custom,
    })
}

/// dir 为 None 时恢复默认（exe 同目录）；切换位置时把 SQLite 数据库文件整体迁移过去
#[tauri::command]
fn set_config_location(app: AppHandle, dir: Option<String>) -> Result<String, String> {
    let old_path = db_path(&app)?;
    let ptr = pointer_path(&app);
    let prev_ptr: Option<String> = ptr.as_ref().and_then(|p| fs::read_to_string(p).ok());
    let target_dir = match dir.as_deref().map(str::trim) {
        Some(d) if !d.is_empty() => {
            let target = PathBuf::from(d);
            fs::create_dir_all(&target).map_err(|e| format!("无法创建目标目录: {e}"))?;
            if !dir_writable(&target) {
                return Err("目标目录不可写".into());
            }
            let ptr = ptr.as_ref().ok_or("无法获取程序目录")?;
            fs::write(ptr, target.to_string_lossy().as_bytes())
                .map_err(|e| format!("无法写入位置记录: {e}"))?;
            target
        }
        _ => {
            if let Some(ptr) = ptr.as_ref() {
                let _ = fs::remove_file(ptr);
            }
            let exe = exe_dir().ok_or("无法获取程序目录")?;
            if !dir_writable(&exe) {
                return Err("程序目录不可写，无法恢复默认位置".into());
            }
            exe
        }
    };
    let new_path = target_dir.join(db_file_name());
    if old_path == new_path {
        return Ok(new_path.to_string_lossy().into_owned());
    }
    // 先关闭连接释放文件句柄，再移动数据库文件
    let _ = db::close();
    let mut move_err: Option<String> = None;
    if old_path.exists() {
        if fs::rename(&old_path, &new_path).is_err() {
            if let Err(e) = fs::copy(&old_path, &new_path) {
                move_err = Some(format!("数据库迁移失败: {e}"));
            }
        }
    }
    if let Some(err) = move_err {
        // 迁移失败：恢复位置指针并重新打开原数据库
        if let Some(p) = ptr.as_ref() {
            match &prev_ptr {
                Some(text) => {
                    let _ = fs::write(p, text.as_bytes());
                }
                None => {
                    let _ = fs::remove_file(p);
                }
            }
        }
        let _ = db::init(&old_path.to_string_lossy());
        return Err(err);
    }
    let _ = fs::remove_file(&old_path);
    for suffix in ["-wal", "-shm", "-journal"] {
        let mut os = old_path.as_os_str().to_os_string();
        os.push(suffix);
        let _ = fs::remove_file(PathBuf::from(os));
    }
    db::init(&new_path.to_string_lossy())?;
    Ok(new_path.to_string_lossy().into_owned())
}

#[tauri::command]
fn load_config(_app: AppHandle) -> Result<ReaderConfig, String> {
    let text = db::get_settings()?;
    let value: serde_json::Value =
        serde_json::from_str(&text).unwrap_or_else(|_| serde_json::json!({}));
    Ok(serde_json::from_value(value).unwrap_or_default())
}

#[tauri::command]
fn save_config(_app: AppHandle, config: ReaderConfig) -> Result<(), String> {
    let mut value = serde_json::to_value(&config).map_err(|e| format!("配置序列化失败: {e}"))?;
    if let Some(obj) = value.as_object_mut() {
        // 进度存在 books 表，窗口位置只由后端维护，均不随配置覆盖
        obj.remove("progress");
        obj.remove("lastFile");
        obj.remove("window");
    }
    db::set_settings(&value.to_string())
}

/// 窗口以隐藏方式创建，恢复上次位置后再显示，避免先出现默认位置再跳动的闪烁
fn restore_window_bounds(app: &AppHandle) {
    let Some(win) = app.get_webview_window("main") else { return };
    if let Ok(text) = db::get_settings() {
        if let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) {
            if let Ok(cfg) = serde_json::from_value::<ReaderConfig>(value) {
                if let Some(b) = cfg.window {
                    if b.maximized {
                        let _ = win.maximize();
                    } else if b.width >= 420 && b.height >= 280 {
                        let _ = win.set_position(tauri::PhysicalPosition::new(b.x, b.y));
                        let _ = win.set_size(tauri::PhysicalSize::new(b.width, b.height));
                    }
                }
            }
        }
    }
    let _ = win.show();
}

fn save_window_bounds(app: &AppHandle) {
    let Some(win) = app.get_webview_window("main") else { return };
    let maximized = win.is_maximized().unwrap_or(false);
    if let (Ok(pos), Ok(size)) = (win.outer_position(), win.inner_size()) {
        let bounds = WindowBounds {
            x: pos.x,
            y: pos.y,
            width: size.width,
            height: size.height,
            maximized,
        };
        if let Ok(json) = serde_json::to_string(&serde_json::json!({ "window": bounds })) {
            let _ = db::set_settings(&json);
        }
    }
}

fn parse_version(s: &str) -> Vec<u32> {
    s.trim()
        .trim_start_matches(['v', 'V'])
        .split('.')
        .map(|p| p.split('-').next().unwrap_or("").trim().parse().unwrap_or(0))
        .collect()
}

fn is_newer(latest: &str, current: &str) -> bool {
    let mut a = parse_version(latest);
    let mut b = parse_version(current);
    let n = a.len().max(b.len());
    a.resize(n, 0);
    b.resize(n, 0);
    a > b
}

/// 解析 Releases Atom 源第一条 entry：返回 (版本 tag, 链接)
fn parse_atom(text: &str) -> Option<(String, String)> {
    let entry = text.split("<entry>").nth(1)?;
    let title = entry
        .split("<title>")
        .nth(1)?
        .split("</title>")
        .next()?
        .trim()
        .to_string();
    if title.is_empty() {
        return None;
    }
    let link = entry.split("href=\"").nth(1)?.split('"').next()?.to_string();
    Some((title, link))
}

fn http_agent() -> ureq::Agent {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .tls_config(
            ureq::tls::TlsConfig::builder()
                .provider(ureq::tls::TlsProvider::NativeTls)
                .build(),
        )
        .build()
        .into();
    agent
}

fn fetch_update_info(current: &str) -> Result<UpdateInfo, String> {
    let mut tag = None;
    let mut html_url = None;
    let mut exe_url = None;
    let mut body = None;

    // GitHub API（匿名请求有限流）
    let api = format!("https://api.github.com/repos/{GITHUB_REPO}/releases/latest");
    if let Ok(mut resp) = http_agent().get(&api)
        .header("User-Agent", "WReader")
        .header("Accept", "application/vnd.github+json")
        .call()
    {
        if let Ok(json) = resp.body_mut().read_json::<serde_json::Value>() {
            if let Some(t) = json.get("tag_name").and_then(|v| v.as_str()) {
                tag = Some(t.to_string());
                html_url = json
                    .get("html_url")
                    .and_then(|v| v.as_str())
                    .map(String::from);
                body = json
                    .get("body")
                    .and_then(|v| v.as_str())
                    .map(String::from);
                // 附件里找单文件 exe（自动升级用）
                if let Some(assets) = json.get("assets").and_then(|v| v.as_array()) {
                    for a in assets {
                        let name = a.get("name").and_then(|v| v.as_str()).unwrap_or("");
                        if name.eq_ignore_ascii_case("wreader.exe") {
                            exe_url = a
                                .get("browser_download_url")
                                .and_then(|v| v.as_str())
                                .map(String::from);
                            break;
                        }
                    }
                }
            }
        }
    }

    // 回退：Releases Atom 源（无 API 配额限制）
    if tag.is_none() {
        let atom = format!("https://github.com/{GITHUB_REPO}/releases.atom");
        if let Ok(mut resp) = http_agent().get(&atom).header("User-Agent", "WReader").call() {
            if let Ok(text) = resp.body_mut().read_to_string() {
                if let Some((t, link)) = parse_atom(&text) {
                    tag = Some(t);
                    html_url = Some(link);
                }
            }
        }
    }

    let tag = tag.ok_or_else(|| "无法获取版本信息（网络不可用或被限流）".to_string())?;
    let latest = tag.trim_start_matches(['v', 'V']).to_string();
    let html_url =
        Some(html_url.unwrap_or_else(|| format!("https://github.com/{GITHUB_REPO}/releases")));
    let exe_url = Some(exe_url.unwrap_or_else(|| {
        format!("https://github.com/{GITHUB_REPO}/releases/download/{tag}/wreader.exe")
    }));
    let has_update = is_newer(&tag, current);
    Ok(UpdateInfo {
        current: current.to_string(),
        latest: Some(latest),
        tag: Some(tag),
        html_url,
        exe_url,
        body,
        has_update,
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub current: String,
    pub latest: Option<String>,
    pub tag: Option<String>,
    pub html_url: Option<String>,
    /// Release 附件中单文件 exe 的下载地址
    pub exe_url: Option<String>,
    /// Release 说明（Markdown 原文）
    pub body: Option<String>,
    pub has_update: bool,
}

#[tauri::command]
async fn check_update(app: AppHandle) -> Result<UpdateInfo, String> {
    let current = app.package_info().version.to_string();
    tauri::async_runtime::spawn_blocking(move || fetch_update_info(&current))
        .await
        .map_err(|e| format!("检查更新异常: {e}"))?
}

#[tauri::command]
fn py_exec_script(script: String, func: String, arg: Option<String>, arg2: Option<String>) -> Result<String, String> {
    python::exec_script(&script, &func, arg.as_deref(), arg2.as_deref())
}

#[tauri::command]
fn app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

#[tauri::command]
fn open_release_page(app: AppHandle, url: String) -> Result<(), String> {
    if !url.starts_with("https://") {
        return Err("非法链接".into());
    }
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| format!("打开链接失败: {e}"))
}

// ================= 自动升级 =================

#[derive(Debug, Default)]
pub struct DownloadState {
    pub running: bool,
    pub finished: bool,
    pub done: u64,
    pub total: u64,
    pub error: Option<String>,
    pub path: Option<PathBuf>,
}

type SharedDownload = Arc<Mutex<DownloadState>>;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgress {
    pub running: bool,
    pub finished: bool,
    pub done: u64,
    pub total: u64,
    pub error: Option<String>,
}

/// 探测服务器是否支持 Range；支持则返回总字节数
fn probe_range(url: &str) -> Option<u64> {
    let resp = http_agent().get(url)
        .header("User-Agent", "WReader")
        .header("Range", "bytes=0-0")
        .call()
        .ok()?;
    let total: u64 = resp
        .headers()
        .get("content-range")?
        .to_str()
        .ok()?
        .rsplit('/')
        .next()?
        .trim()
        .parse()
        .ok()?;
    Some(total)
}

fn download_chunk(
    url: &str,
    start: u64,
    end: u64,
    file: &fs::File,
    done: &AtomicU64,
) -> Result<(), String> {
    let mut resp = http_agent().get(url)
        .header("User-Agent", "WReader")
        .header("Range", &format!("bytes={start}-{end}"))
        .call()
        .map_err(|e| format!("下载请求失败: {e}"))?;
    let mut reader = resp.into_body().into_reader();
    let mut file = file;
    file.seek(SeekFrom::Start(start))
        .map_err(|e| format!("文件定位失败: {e}"))?;
    let mut buf = [0u8; 64 * 1024];
    let mut pos = start;
    loop {
        let n = reader
            .read(&mut buf)
            .map_err(|e| format!("下载中断: {e}"))?;
        if n == 0 {
            break;
        }
        file.write_all(&buf[..n])
            .map_err(|e| format!("写入文件失败: {e}"))?;
        pos += n as u64;
        done.store(pos, Ordering::Relaxed);
    }
    if pos != end + 1 {
        return Err(format!("分块下载不完整（{pos}/{end}）"));
    }
    Ok(())
}

fn run_download(url: &str, final_path: PathBuf, state: &SharedDownload) -> Result<(), String> {
    let tmp = final_path.with_extension("exe.part");
    let _ = fs::remove_file(&tmp);
    let total = probe_range(url);

    let set_progress = |st: &SharedDownload, done: u64| {
        if let Ok(mut s) = st.lock() {
            s.done = done;
            s.total = total.unwrap_or(done);
        }
    };

    if let Some(total) = total.filter(|t| *t > 2 * 1024 * 1024) {
        // 多线程 Range 分块下载（单块 >= 1MB，最多 8 线程）
        let threads = ((total / (1024 * 1024) + 1) as usize).clamp(2, 8);
        let chunk = total / threads as u64;
        let file = fs::OpenOptions::new()
            .create(true)
            .write(true)
            .open(&tmp)
            .map_err(|e| format!("无法创建临时文件: {e}"))?;
        file.set_len(total).map_err(|e| format!("无法预分配文件: {e}"))?;
        let done = Arc::new(AtomicU64::new(0));
        let mut handles = Vec::new();
        for i in 0..threads {
            let start = i as u64 * chunk;
            let end = if i == threads - 1 { total - 1 } else { (i as u64 + 1) * chunk - 1 };
            let url = url.to_string();
            // Windows 上 try_clone 共享文件指针，多线程 seek+write 会互相覆盖，需各自打开句柄
            let file = fs::OpenOptions::new()
                .write(true)
                .open(&tmp)
                .map_err(|e| format!("无法打开文件: {e}"))?;
            let done = Arc::clone(&done);
            handles.push(std::thread::spawn(move || {
                download_chunk(&url, start, end, &file, &done)
            }));
        }
        let mut first_error = None;
        for h in handles {
            if let Err(e) = h.join().unwrap_or_else(|_| Err("下载线程崩溃".into())) {
                first_error.get_or_insert(e);
            }
        }
        if let Some(e) = first_error {
            let _ = fs::remove_file(&tmp);
            return Err(e);
        }
        set_progress(state, total);
    } else {
        // 单线程下载
        let mut resp = http_agent().get(url)
            .header("User-Agent", "WReader")
            .call()
            .map_err(|e| format!("下载请求失败: {e}"))?;
        let mut reader = resp.into_body().into_reader();
        let mut file = fs::File::create(&tmp).map_err(|e| format!("无法创建临时文件: {e}"))?;
        let done = AtomicU64::new(0);
        let mut buf = [0u8; 64 * 1024];
        let mut pos = 0u64;
        loop {
            let n = reader.read(&mut buf).map_err(|e| format!("下载中断: {e}"))?;
            if n == 0 {
                break;
            }
            file.write_all(&buf[..n])
                .map_err(|e| format!("写入文件失败: {e}"))?;
            pos += n as u64;
            done.store(pos, Ordering::Relaxed);
            set_progress(state, pos);
        }
        if pos == 0 {
            let _ = fs::remove_file(&tmp);
            return Err("下载文件为空".into());
        }
    }

    let size = fs::metadata(&tmp).map_err(|e| format!("读取文件失败: {e}"))?.len();
    if size == 0 {
        let _ = fs::remove_file(&tmp);
        return Err("下载文件为空".into());
    }
    let _ = fs::remove_file(&final_path);
    fs::rename(&tmp, &final_path).map_err(|e| format!("无法保存更新文件: {e}"))?;
    Ok(())
}

#[tauri::command]
fn download_update(url: String, state: tauri::State<SharedDownload>) -> Result<(), String> {
    if !url.starts_with("https://") {
        return Err("非法下载链接".into());
    }
    let exe_dir = exe_dir().ok_or("无法获取程序目录")?;
    if !dir_writable(&exe_dir) {
        return Err("程序目录不可写，无法自动升级（可手动下载替换）".into());
    }
    let current = std::env::current_exe().map_err(|e| format!("无法获取程序路径: {e}"))?;
    let stem = current
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "wreader".into());
    let final_path = exe_dir.join(format!("{stem}.update.exe"));

    {
        let mut st = state.lock().map_err(|_| "状态异常")?;
        if st.running {
            return Err("下载已在进行中".into());
        }
        *st = DownloadState {
            running: true,
            ..Default::default()
        };
    }

    let shared = Arc::clone(state.inner());
    std::thread::spawn(move || {
        let result = run_download(&url, final_path.clone(), &shared);
        let mut st = shared.lock().unwrap();
        st.running = false;
        match result {
            Ok(()) => {
                st.finished = true;
                st.path = Some(final_path);
            }
            Err(e) => st.error = Some(e),
        }
    });
    Ok(())
}

#[tauri::command]
fn update_status(state: tauri::State<SharedDownload>) -> Result<DownloadProgress, String> {
    let st = state.lock().map_err(|_| "状态异常")?;
    Ok(DownloadProgress {
        running: st.running,
        finished: st.finished,
        done: st.done,
        total: st.total,
        error: st.error.clone(),
    })
}

/// 用下载好的新 exe 替换自身并重启
#[tauri::command]
fn apply_update(app: AppHandle, state: tauri::State<SharedDownload>) -> Result<(), String> {
    let new_exe = {
        let st = state.lock().map_err(|_| "状态异常")?;
        st.path
            .clone()
            .filter(|p| p.exists())
            .ok_or("更新文件不存在，请重新检查更新")?
    };
    let current = std::env::current_exe().map_err(|e| format!("无法获取程序路径: {e}"))?;
    let backup = current.with_file_name(
        current
            .file_stem()
            .map(|s| format!("{}.old.exe", s.to_string_lossy()))
            .unwrap_or_else(|| "wreader.old.exe".into()),
    );
    // 运行中的 exe 允许重命名：当前进程改名 -> 新文件顶替 -> 重启
    let _ = fs::remove_file(&backup);
    fs::rename(&current, &backup).map_err(|e| format!("无法重命名旧程序: {e}"))?;
    if let Err(e) = fs::rename(&new_exe, &current) {
        let _ = fs::rename(&backup, &current);
        return Err(format!("无法替换程序: {e}"));
    }
    if let Err(e) = std::process::Command::new(&current).spawn() {
        let _ = fs::rename(&backup, &current);
        return Err(format!("无法启动新版本: {e}"));
    }
    // 给新进程一点启动时间再退出旧进程
    std::thread::sleep(Duration::from_millis(300));
    app.exit(0);
    Ok(())
}

/// 启动时清理上次升级的残留文件
fn cleanup_after_update() {
    std::thread::spawn(|| {
        for _ in 0..10 {
            let Ok(exe) = std::env::current_exe() else { return };
            let Some(dir) = exe.parent() else { return };
            let stem = exe
                .file_stem()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_else(|| "wreader".into());
            let mut gone = true;
            for name in [format!("{stem}.old.exe"), format!("{stem}.update.exe"), format!("{stem}.update.exe.part")] {
                let f = dir.join(&name);
                if f.exists() {
                    let _ = fs::remove_file(&f);
                    if f.exists() {
                        gone = false;
                    }
                }
            }
            if gone {
                return;
            }
            std::thread::sleep(Duration::from_millis(500));
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(Arc::new(Mutex::new(DownloadState::default())) as SharedDownload)
        .setup(|app| {
            python::set_browser_bridge(std::sync::Arc::new(
                crate::browser::WebView2Bridge::new(app.handle().clone()),
            ));
            if let Err(e) = python::init_python() {
                eprintln!("[python] {e}");
            }
            if let Err(e) = init_storage(app.handle()) {
                eprintln!("[db] {e}");
            }
            restore_window_bounds(app.handle());
            cleanup_after_update();
            Ok(())
        })
        .on_window_event(|window, event| {
            match event {
                tauri::WindowEvent::Resized(_) => {
                    static LAST_MAXIMIZED: AtomicBool = AtomicBool::new(false);
                    let maximized = window.is_maximized().unwrap_or(false);
                    if LAST_MAXIMIZED.swap(maximized, Ordering::SeqCst) != maximized {
                        if let Some(wv) = window.app_handle().get_webview_window("main") {
                            let _ = wv.eval(format!("window.__syncMaxButton?.({});", maximized));
                        }
                    }
                }
                tauri::WindowEvent::CloseRequested { .. } => {
                    save_window_bounds(window.app_handle());
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            py_exec_script,
            bs_list,
            bs_get,
            bs_save,
            bs_import_json,
            bs_toggle,
            bs_delete,
            bs_call,
            bs_abort,
            bs_source_count,
            shelf_add_online,
            import_txt_path,
            import_txt_content,
            shelf_list,
            shelf_get_book,
            shelf_get_chapter,
            shelf_delete,
            shelf_activate_book,
            shelf_update,
            shelf_save_progress,
            shelf_search,
            pick_txt_file,
            load_config,
            save_config,
            pick_config_dir,
            get_config_location,
            set_config_location,
            check_update,
            open_release_page,
            app_version,
            download_update,
            update_status,
            apply_update,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
