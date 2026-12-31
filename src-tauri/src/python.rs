use pyo3::prelude::*;
use pyo3::types::{PyDict, PyModule};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};

/// 与 Android 端宿主桥等价的浏览器能力，由 WebView2 实现注入。
pub trait BrowserBridge: Send + Sync {
    fn web_get(
        &self,
        url: &str,
        headers: &[(String, String)],
        java_script: &str,
        timeout_ms: u64,
    ) -> Result<(String, String), String>;
    fn web_post(
        &self,
        url: &str,
        post_data: &str,
        headers: &[(String, String)],
        java_script: &str,
        timeout_ms: u64,
        encoding: &str,
    ) -> Result<(String, String), String>;
    fn verification_get(
        &self,
        url: &str,
        headers: &[(String, String)],
        post_data: Option<&str>,
        verification_key: &str,
    ) -> Result<(String, String), String>;
    fn get_cookie(&self, url: &str) -> Result<String, String>;
    fn set_cookie(&self, url: &str, cookies: &str) -> Result<(), String>;
}

static BRIDGE: OnceLock<Mutex<Option<Arc<dyn BrowserBridge>>>> = OnceLock::new();

pub fn set_browser_bridge(bridge: Arc<dyn BrowserBridge>) {
    *BRIDGE
        .get_or_init(|| Mutex::new(None))
        .lock()
        .unwrap() = Some(bridge);
}

fn bridge() -> PyResult<Arc<dyn BrowserBridge>> {
    BRIDGE
        .get()
        .and_then(|m| m.lock().ok().and_then(|g| g.clone()))
        .ok_or_else(|| pyo3::exceptions::PyRuntimeError::new_err("浏览器桥未初始化"))
}

fn headers_from_py(headers: Option<&Bound<'_, PyDict>>) -> PyResult<Vec<(String, String)>> {
    let Some(dict) = headers else { return Ok(Vec::new()) };
    let mut out = Vec::new();
    for (k, v) in dict.iter() {
        out.push((k.extract::<String>()?, v.extract::<String>()?));
    }
    Ok(out)
}

fn response_json(url: &str, html: &str) -> String {
    serde_json::json!({ "url": url, "html": html }).to_string()
}

#[pyfunction]
fn log(msg: &str) {
    eprintln!("[py] {msg}");
}

#[pyfunction]
#[pyo3(signature = (url, headers=None, java_script="document.documentElement.outerHTML", timeout=20000))]
fn web_get(
    url: &str,
    headers: Option<&Bound<'_, PyDict>>,
    java_script: &str,
    timeout: u64,
) -> PyResult<String> {
    let (final_url, html) = bridge()?
        .web_get(url, &headers_from_py(headers)?, java_script, timeout)
        .map_err(pyo3::exceptions::PyRuntimeError::new_err)?;
    Ok(response_json(&final_url, &html))
}

#[pyfunction]
#[pyo3(signature = (url, post_data="", headers=None, java_script="document.documentElement.outerHTML", timeout=20000, encoding="UTF-8"))]
fn web_post(
    url: &str,
    post_data: &str,
    headers: Option<&Bound<'_, PyDict>>,
    java_script: &str,
    timeout: u64,
    encoding: &str,
) -> PyResult<String> {
    let (final_url, html) = bridge()?
        .web_post(
            url,
            post_data,
            &headers_from_py(headers)?,
            java_script,
            timeout,
            encoding,
        )
        .map_err(pyo3::exceptions::PyRuntimeError::new_err)?;
    Ok(response_json(&final_url, &html))
}

#[pyfunction]
#[pyo3(signature = (url, headers=None, html="", encoding="utf-8", verification_key=""))]
fn verification_activity_get(
    url: &str,
    headers: Option<&Bound<'_, PyDict>>,
    html: &str,
    encoding: &str,
    verification_key: &str,
) -> PyResult<String> {
    let _ = (html, encoding);
    let (final_url, page_html) = bridge()?
        .verification_get(url, &headers_from_py(headers)?, None, verification_key)
        .map_err(pyo3::exceptions::PyRuntimeError::new_err)?;
    Ok(response_json(&final_url, &page_html))
}

#[pyfunction]
#[pyo3(signature = (url, post_data="", verification_key=""))]
fn verification_activity_post(
    url: &str,
    post_data: &str,
    verification_key: &str,
) -> PyResult<String> {
    let (final_url, page_html) = bridge()?
        .verification_get(url, &[], Some(post_data), verification_key)
        .map_err(pyo3::exceptions::PyRuntimeError::new_err)?;
    Ok(response_json(&final_url, &page_html))
}

#[pyfunction]
#[pyo3(signature = (url, headers=None, html=""))]
fn start_verification_activity(
    url: &str,
    headers: Option<&Bound<'_, PyDict>>,
    html: &str,
) -> PyResult<String> {
    let _ = html;
    bridge()?
        .verification_get(url, &headers_from_py(headers)?, None, "")
        .map(|_| String::new())
        .map_err(pyo3::exceptions::PyRuntimeError::new_err)
}

#[pyfunction]
fn get_cookie(url: &str) -> PyResult<String> {
    bridge()?
        .get_cookie(url)
        .map_err(pyo3::exceptions::PyRuntimeError::new_err)
}

#[pyfunction]
fn set_cookie(url: &str, cookies: &str) -> PyResult<()> {
    bridge()?
        .set_cookie(url, cookies)
        .map_err(pyo3::exceptions::PyRuntimeError::new_err)
}

const HOST_SCRIPTS: &[(&str, &str)] = &[
    ("exec_script", include_str!("../python/exec_script.py")),
    ("log", include_str!("../python/log.py")),
    ("SessionManager", include_str!("../python/SessionManager.py")),
    ("WebViewClient", include_str!("../python/WebViewClient.py")),
    ("wreader_db", include_str!("../python/wreader_db.py")),
];

/// 初始化内嵌 CPython 3.12，注入 wreader_bridge 与 Android 等价的宿主 Python 模块。
pub fn init_python() -> Result<(), String> {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(PathBuf::from))
        .unwrap_or_else(|| PathBuf::from("."));

    let dev_py_home = exe_dir
        .join("..")
        .join("..")
        .join("..")
        .join("..")
        .join(".build-tools")
        .join("python")
        .join("cpython-3.12.16-windows-x86_64-none");
    let py_home = std::env::var("WREADER_PYTHON_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|_| {
            if dev_py_home.join("python.exe").exists() {
                dev_py_home.clone()
            } else if exe_dir.join("python312.dll").exists() {
                // 单文件模式：启动器把运行时解压到 exe 同目录（python3.dll 必须与 exe 相邻才能被加载器解析）
                exe_dir.clone()
            } else if exe_dir.join("runtime").join("python312.dll").exists() {
                // 兼容旧布局：运行时位于 runtime 子目录
                exe_dir.join("runtime")
            } else {
                exe_dir.clone()
            }
        });
    let site_packages = std::env::var("WREADER_PYTHON_SITE")
        .map(PathBuf::from)
        .unwrap_or_else(|_| {
            let dev_site = dev_py_home.join("..").join("site-packages");
            if dev_site.join("requests").exists() {
                dev_site
            } else {
                py_home.join("site-packages")
            }
        });

    if !py_home.join("python312.dll").exists() {
        return Err(format!(
            "未找到 Python 运行时: {}（需通过启动器启动，或设置 WREADER_PYTHON_HOME）",
            py_home.display()
        ));
    }

    std::env::set_var("PYTHONHOME", &py_home);
    let mut py_path = vec![
        py_home.join("Lib").to_string_lossy().into_owned(),
        py_home.join("DLLs").to_string_lossy().into_owned(),
        site_packages.to_string_lossy().into_owned(),
    ];
    if let Ok(extra) = std::env::var("PYTHONPATH") {
        py_path.push(extra);
    }
    std::env::set_var("PYTHONPATH", py_path.join(";"));
    // python3.dll / python312.dll 的加载依赖 PATH 中的运行时目录
    let old_path = std::env::var("PATH").unwrap_or_default();
    if !old_path
        .split(';')
        .any(|p| PathBuf::from(p).canonicalize().map(|c| c == py_home).unwrap_or(false))
    {
        std::env::set_var("PATH", format!("{};{}", py_home.display(), old_path));
    }

    pyo3::prepare_freethreaded_python();

    Python::with_gil(|py| -> PyResult<()> {
        let bridge_mod = PyModule::new(py, "wreader_bridge")?;
        bridge_mod.add_function(wrap_pyfunction!(log, &bridge_mod)?)?;
        bridge_mod.add_function(wrap_pyfunction!(web_get, &bridge_mod)?)?;
        bridge_mod.add_function(wrap_pyfunction!(web_post, &bridge_mod)?)?;
        bridge_mod.add_function(wrap_pyfunction!(verification_activity_get, &bridge_mod)?)?;
        bridge_mod.add_function(wrap_pyfunction!(verification_activity_post, &bridge_mod)?)?;
        bridge_mod.add_function(wrap_pyfunction!(start_verification_activity, &bridge_mod)?)?;
        bridge_mod.add_function(wrap_pyfunction!(get_cookie, &bridge_mod)?)?;
        bridge_mod.add_function(wrap_pyfunction!(set_cookie, &bridge_mod)?)?;

        let sys = py.import("sys")?;
        let modules = sys.getattr("modules")?;
        modules.set_item("wreader_bridge", &bridge_mod)?;

        for (name, source) in HOST_SCRIPTS {
            let module = PyModule::new(py, name)?;
            modules.set_item(name, &module)?;
            let dict = module.dict();
            let code = std::ffi::CString::new(*source).map_err(|_| {
                pyo3::exceptions::PyValueError::new_err("宿主脚本包含 NUL 字节")
            })?;
            py.run(code.as_c_str(), Some(&dict), Some(&dict))?;
        }
        Ok(())
    })
    .map_err(|e| format!("初始化 Python 宿主模块失败: {e}"))
}

/// 与 Android exec_script.exec_script 等价：执行书源脚本的指定函数并返回 JSON 字符串。
pub fn exec_script(script: &str, func: &str, arg: Option<&str>, arg2: Option<&str>) -> Result<String, String> {
    Python::with_gil(|py| {
        let module = py.import("exec_script").map_err(|e| e.to_string())?;
        let args = (script, func, arg, arg2);
        let result = module.call_method1("exec_script", args).map_err(|e| e.to_string())?;
        result.extract::<String>().map_err(|e| e.to_string())
    })
}

pub fn warm_up_dns(hosts: Vec<String>) -> Result<usize, String> {
    Python::with_gil(|py| {
        let module = py.import("exec_script").map_err(|e| e.to_string())?;
        let result = module.call_method1("warm_up_dns", (hosts,)).map_err(|e| e.to_string())?;
        result.extract::<usize>().map_err(|e| e.to_string())
    })
}

pub fn abort_task(key: &str) -> Result<bool, String> {
    Python::with_gil(|py| {
        let module = py.import("exec_script").map_err(|e| e.to_string())?;
        let result = module.call_method1("abort", (key,)).map_err(|e| e.to_string())?;
        result.extract::<bool>().map_err(|e| e.to_string())
    })
}

/// 与 Android 端等价：登记任务 -> 执行 -> 注销，支持脚本任务取消。
pub fn exec_script_task(
    script: &str,
    func: &str,
    arg: Option<&str>,
    arg2: Option<&str>,
    key: Option<&str>,
) -> Result<String, String> {
    Python::with_gil(|py| {
        let module = py.import("exec_script").map_err(|e| e.to_string())?;
        if let Some(k) = key {
            module
                .call_method1("set_current_task", (k,))
                .map_err(|e| e.to_string())?;
        }
        let result = (|| -> PyResult<String> {
            let value = match (arg, arg2) {
                (None, _) => module.call_method1("exec_script", (script, func))?,
                (Some(a), None) => module.call_method1("exec_script", (script, func, a))?,
                (Some(a), Some(b)) => module.call_method1("exec_script", (script, func, a, b))?,
            };
            value.extract::<String>()
        })();
        if let Some(k) = key {
            let _ = module.call_method1("clear_current_task", (k,));
        }
        result.map_err(|e| e.to_string())
    })
}

/// 解码 default.json.gzip（base64 + gzip）为 JSON 文本。
pub fn decode_gzip_b64(text: &str) -> Result<String, String> {
    Python::with_gil(|py| {
        let base64 = py.import("base64").map_err(|e| e.to_string())?;
        let gzip = py.import("gzip").map_err(|e| e.to_string())?;
        let raw = base64
            .call_method1("b64decode", (text,))
            .map_err(|e| e.to_string())?;
        let decompressed = gzip
            .call_method1("decompress", (raw,))
            .map_err(|e| e.to_string())?;
        decompressed
            .call_method1("decode", ("utf-8",))
            .map_err(|e| e.to_string())?
            .extract::<String>()
            .map_err(|e| e.to_string())
    })
}
