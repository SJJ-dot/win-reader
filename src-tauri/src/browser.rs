use std::sync::mpsc;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{
    ExecuteScriptCompletedHandler, GetCookiesCompletedHandler, NavigationCompletedEventHandler,
    WebMessageReceivedEventHandler, WebResourceRequestedEventHandler,
};
use windows::core::{Interface, PCWSTR};
use windows::Win32::System::Com::{IStream, StructuredStorage::CreateStreamOnHGlobal};

use crate::python::BrowserBridge;

const BROWSER_LABEL: &str = "wreader_browser";
const VERIFY_DONE_MESSAGE: &str = "__wreader-verify-done";

/// 与 Android 端一致的“完成验证”浮层按钮：默认隐藏，验证期间由宿主打开。
const INIT_SCRIPT: &str = r#"
if (!window.__wreaderVerifyInjected) {
    window.__wreaderVerifyInjected = true;
    const btn = document.createElement('button');
    btn.id = '__wreader_verify_btn';
    btn.textContent = '✓ 完成验证';
    btn.style.cssText = 'position:fixed;top:10px;right:10px;z-index:2147483647;display:none;'
        + 'padding:9px 16px;border-radius:8px;border:none;background:#0969da;color:#fff;'
        + 'font-size:15px;font-weight:600;box-shadow:0 2px 8px rgba(0,0,0,.35);';
    btn.addEventListener('click', () => {
        window.chrome.webview.postMessage('__wreader-verify-done');
    });
    const mount = () => document.documentElement.appendChild(btn);
    if (document.documentElement) mount(); else document.addEventListener('DOMContentLoaded', mount);
    window.__wreaderShowVerify = (show) => { btn.style.display = show ? 'block' : 'none'; };
}
"#;

#[derive(Clone)]
struct Target {
    url: String,
    headers: Vec<(String, String)>,
    method: String,
    content: Option<Vec<u8>>,
}

struct Inner {
    handlers_ready: bool,
    target: Option<Target>,
    verify_tx: Option<mpsc::Sender<()>>,
    last_error: Option<String>,
}

impl Inner {
    fn new() -> Self {
        Self {
            handlers_ready: false,
            target: None,
            verify_tx: None,
            last_error: None,
        }
    }
}

static BROWSER: OnceLock<Mutex<Inner>> = OnceLock::new();

fn inner() -> &'static Mutex<Inner> {
    BROWSER.get_or_init(|| Mutex::new(Inner::new()))
}

fn wide(s: &str) -> Vec<u16> {
    let mut v: Vec<u16> = s.encode_utf16().collect();
    v.push(0);
    v
}

fn pcw(v: &[u16]) -> PCWSTR {
    PCWSTR::from_raw(v.as_ptr())
}

fn pwstr_to_string(ptr: *mut u16) -> String {
    if ptr.is_null() {
        return String::new();
    }
    let s = unsafe {
        let mut len = 0usize;
        while *ptr.add(len) != 0 {
            len += 1;
        }
        String::from_utf16_lossy(std::slice::from_raw_parts(ptr, len))
    };
    unsafe {
        windows::Win32::System::Com::CoTaskMemFree(Some(ptr as *const std::ffi::c_void));
    }
    s
}

fn bytes_to_istream(bytes: Vec<u8>) -> windows::core::Result<IStream> {
    use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};
    unsafe {
        let handle = GlobalAlloc(GMEM_MOVEABLE, bytes.len())?;
        let ptr = GlobalLock(handle);
        if ptr.is_null() {
            return Err(windows::core::Error::from_thread());
        }
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), ptr as *mut u8, bytes.len());
        let _ = GlobalUnlock(handle);
        CreateStreamOnHGlobal(handle, true)
    }
}

fn run_on_main<T: Send + 'static>(
    app: &AppHandle,
    job: impl FnOnce() -> T + Send + 'static,
) -> Result<T, String> {
    let (tx, rx) = mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(job());
    })
    .map_err(|e| e.to_string())?;
    Ok(rx.recv().map_err(|e| e.to_string())?)
}

fn ensure_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(w) = app.get_webview_window(BROWSER_LABEL) {
        return Ok(w);
    }
    let app2 = app.clone();
    let window = run_on_main(app, move || {
        WebviewWindowBuilder::new(
            &app2,
            BROWSER_LABEL,
            WebviewUrl::External("about:blank".parse().unwrap()),
        )
        .title("WReader 浏览器")
        .inner_size(960.0, 720.0)
        .visible(false)
        .skip_taskbar(true)
        .initialization_script(INIT_SCRIPT)
        .build()
    })?
    .map_err(|e| e.to_string())?;

    {
        let mut g = inner().lock().unwrap();
        if !g.handlers_ready {
            g.handlers_ready = true;
        } else {
            return Ok(window);
        }
    }
    install_handlers(&window);
    Ok(window)
}

fn install_handlers(window: &WebviewWindow) {
    window.with_webview(move |platform| {
        let controller = platform.controller();
        let core = match unsafe { controller.CoreWebView2() } {
            Ok(c) => c,
            Err(e) => {
                inner().lock().unwrap().last_error = Some(format!("获取 WebView2 失败: {e}"));
                return;
            }
        };

        unsafe {
            if let Err(e) = core.AddWebResourceRequestedFilter(
                pcw(&wide("*")),
                COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
            ) {
                inner().lock().unwrap().last_error =
                    Some(format!("注册 WebResourceRequested 过滤器失败: {e}"));
                return;
            }
        }
        let handler =
            WebResourceRequestedEventHandler::create(Box::new(|_core, args| {
                let Some(args) = args else { return Ok(()) };
                unsafe {
                    let request = args.Request()?;
                    let mut pw = windows::core::PWSTR::null();
                    let _ = request.Uri(&mut pw);
                    let uri = pwstr_to_string(pw.0);
                    let target = inner().lock().unwrap().target.clone();
                    if let Some(t) = target {
                        if uri.starts_with(&t.url) || t.url.starts_with(&uri) {
                            let method = wide(&t.method);
                            request.SetMethod(pcw(&method))?;
                            let req_headers = request.Headers()?;
                            for (k, v) in &t.headers {
                                let ku = wide(k);
                                let vu = wide(v);
                                req_headers.SetHeader(pcw(&ku), pcw(&vu))?;
                            }
                            if let Some(content) = &t.content {
                                let stream = bytes_to_istream(content.clone())?;
                                request.SetContent(&stream)?;
                            }
                        }
                    }
                }
                Ok(())
            }));
        let mut token = 0i64;
        if let Err(e) = unsafe { core.add_WebResourceRequested(&handler, &mut token) } {
            inner().lock().unwrap().last_error = Some(format!("注册请求拦截失败: {e}"));
        }

        // 验证完成消息（用户点击浮层按钮）
        let handler = WebMessageReceivedEventHandler::create(Box::new(|_core, args| {
            let Some(args) = args else { return Ok(()) };
            unsafe {
                let mut pw = windows::core::PWSTR::null();
                if args.TryGetWebMessageAsString(&mut pw).is_ok() {
                    let msg = pwstr_to_string(pw.0);
                    if msg == VERIFY_DONE_MESSAGE {
                        let tx = inner().lock().unwrap().verify_tx.take();
                        if let Some(tx) = tx {
                            let _ = tx.send(());
                        }
                    }
                }
            }
            Ok(())
        }));
        let mut token = 0i64;
        if let Err(e) = unsafe { core.add_WebMessageReceived(&handler, &mut token) } {
            inner().lock().unwrap().last_error = Some(format!("注册消息监听失败: {e}"));
        }
    });
}

fn with_core<T: Send + 'static>(
    window: &WebviewWindow,
    job: impl FnOnce(&ICoreWebView2) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let (tx, rx) = mpsc::channel();
    window
        .with_webview(move |platform| {
            let controller = platform.controller();
            let core = unsafe { controller.CoreWebView2() };
            let out = match core {
                Ok(c) => job(&c),
                Err(e) => Err(format!("获取 WebView2 失败: {e}")),
            };
            let _ = tx.send(out);
        })
        .map_err(|e| e.to_string())?;
    rx.recv().map_err(|e| e.to_string())?
}

fn set_user_agent(window: &WebviewWindow, ua: Option<&str>) -> Result<(), String> {
    let Some(ua) = ua else { return Ok(()) };
    let ua = ua.to_string();
    with_core(window, move |core| {
        let settings = unsafe { core.Settings().map_err(|e| e.to_string())? };
        let settings: ICoreWebView2Settings2 = settings.cast().map_err(|e| e.to_string())?;
        unsafe {
            settings
                .SetUserAgent(pcw(&wide(&ua)))
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    })
}

fn get_source(core: &ICoreWebView2) -> String {
    unsafe {
        let mut p = windows::core::PWSTR::null();
        let _ = core.Source(&mut p);
        pwstr_to_string(p.0)
    }
}

fn navigate_and_wait(window: &WebviewWindow, url: &str, timeout_ms: u64) -> Result<String, String> {
    let (tx, rx) = mpsc::channel::<Result<String, String>>();
    let url = url.to_string();
    with_core(window, move |core| {
        let handler = NavigationCompletedEventHandler::create(Box::new(move |core, args| {
            let mut err = String::new();
            if let Some(args) = &args {
                let mut ok = Default::default();
                if unsafe { args.IsSuccess(&mut ok) }.is_err() {
                    err = "读取导航结果失败".into();
                } else if !ok.as_bool() {
                    err = "页面加载失败".into();
                }
            }
            let url = core.as_ref().map(get_source).unwrap_or_default();
            let _ = tx.send(if err.is_empty() { Ok(url) } else { Err(err) });
            Ok(())
        }));
        let mut token = 0i64;
        unsafe {
            core.add_NavigationCompleted(&handler, &mut token)
                .map_err(|e| e.to_string())?;
            core.Navigate(pcw(&wide(&url))).map_err(|e| e.to_string())?;
        }
        Ok(())
    })?;
    rx.recv_timeout(Duration::from_millis(timeout_ms.max(1)))
        .map_err(|_| "等待页面加载超时".to_string())?
}

fn execute_script(window: &WebviewWindow, js: &str) -> Result<String, String> {
    let (tx, rx) = mpsc::channel::<Result<String, String>>();
    let js = js.to_string();
    with_core(window, move |core| {
        let handler = ExecuteScriptCompletedHandler::create(Box::new(move |hr, result| {
            match hr {
                Ok(()) => {
                    let _ = tx.send(Ok(result));
                }
                Err(e) => {
                    let _ = tx.send(Err(e.to_string()));
                }
            }
            Ok(())
        }));
        unsafe {
            core.ExecuteScript(pcw(&wide(&js)), &handler)
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    })?;
    rx.recv().map_err(|e| e.to_string())?
}

fn read_source(window: &WebviewWindow) -> Result<String, String> {
    with_core(window, |core| Ok(get_source(core)))
}

fn show_verify_overlay(window: &WebviewWindow, show: bool) {
    let _ = execute_script(
        window,
        &format!("window.__wreaderShowVerify && __wreaderShowVerify({});", show),
    );
}

pub struct WebView2Bridge {
    app: AppHandle,
}

impl WebView2Bridge {
    pub fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

fn split_ua(headers: &[(String, String)]) -> (Option<String>, Vec<(String, String)>) {
    let ua = headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("user-agent"))
        .map(|(_, v)| v.clone());
    let rest: Vec<(String, String)> = headers
        .iter()
        .filter(|(k, _)| !k.eq_ignore_ascii_case("user-agent"))
        .cloned()
        .collect();
    (ua, rest)
}

impl BrowserBridge for WebView2Bridge {
    fn web_get(
        &self,
        url: &str,
        headers: &[(String, String)],
        java_script: &str,
        timeout_ms: u64,
    ) -> Result<(String, String), String> {
        let window = ensure_window(&self.app)?;
        let (ua, rest) = split_ua(headers);
        set_user_agent(&window, ua.as_deref())?;
        inner().lock().unwrap().target = Some(Target {
            url: url.to_string(),
            headers: rest,
            method: "GET".into(),
            content: None,
        });
        navigate_and_wait(&window, url, timeout_ms)?;
        let final_url = read_source(&window)?;
        let html = execute_script(&window, java_script)?;
        let html = serde_json::from_str::<String>(&html).unwrap_or(html);
        Ok((final_url, html))
    }

    fn web_post(
        &self,
        url: &str,
        post_data: &str,
        headers: &[(String, String)],
        java_script: &str,
        timeout_ms: u64,
        encoding: &str,
    ) -> Result<(String, String), String> {
        let window = ensure_window(&self.app)?;
        let (ua, rest) = split_ua(headers);
        set_user_agent(&window, ua.as_deref())?;
        let content = crate::encode_post(post_data, encoding)?;
        inner().lock().unwrap().target = Some(Target {
            url: url.to_string(),
            headers: rest,
            method: "POST".into(),
            content: Some(content),
        });
        navigate_and_wait(&window, url, timeout_ms)?;
        let final_url = read_source(&window)?;
        let html = execute_script(&window, java_script)?;
        let html = serde_json::from_str::<String>(&html).unwrap_or(html);
        Ok((final_url, html))
    }

    fn verification_get(
        &self,
        url: &str,
        headers: &[(String, String)],
        post_data: Option<&str>,
        _verification_key: &str,
    ) -> Result<(String, String), String> {
        let window = ensure_window(&self.app)?;
        let (ua, rest) = split_ua(headers);
        set_user_agent(&window, ua.as_deref())?;
        let content = match post_data {
            Some(data) if !data.is_empty() => Some(crate::encode_post(data, "UTF-8")?),
            _ => None,
        };
        inner().lock().unwrap().target = Some(Target {
            url: url.to_string(),
            headers: rest,
            method: if content.is_some() {
                "POST".into()
            } else {
                "GET".into()
            },
            content,
        });

        let (tx, rx) = mpsc::channel();
        inner().lock().unwrap().verify_tx = Some(tx);

        navigate_and_wait(&window, url, 30000)?;
        let _ = window.show();
        show_verify_overlay(&window, true);

        let wait_result =
            rx.recv_timeout(Duration::from_secs(300))
                .map_err(|_| "等待人机验证超时".to_string());

        let _ = window.hide();
        show_verify_overlay(&window, false);
        wait_result?;

        let final_url = read_source(&window)?;
        let html = execute_script(&window, "document.documentElement.outerHTML")?;
        let html = serde_json::from_str::<String>(&html).unwrap_or(html);
        Ok((final_url, html))
    }

    fn get_cookie(&self, url: &str) -> Result<String, String> {
        let window = ensure_window(&self.app)?;
        let uri = url.to_string();
        let (tx, rx) = mpsc::channel::<Result<String, String>>();
        with_core(&window, move |core| {
            let manager: ICoreWebView2CookieManager = unsafe {
                core.cast::<ICoreWebView2_2>()
                    .map_err(|e| e.to_string())?
                    .CookieManager()
                    .map_err(|e| e.to_string())?
            };
            let handler = GetCookiesCompletedHandler::create(Box::new(move |hr, list| {
                match hr {
                    Ok(()) => {
                        let mut out = Vec::new();
                        if let Some(list) = list {
                            unsafe {
                                let mut count = 0u32;
                                let _ = list.Count(&mut count);
                                for i in 0..count {
                                    if let Ok(cookie) = list.GetValueAtIndex(i) {
                                        let mut np = windows::core::PWSTR::null();
                                        let _ = cookie.Name(&mut np);
                                        let name = pwstr_to_string(np.0);
                                        let mut vp = windows::core::PWSTR::null();
                                        let _ = cookie.Value(&mut vp);
                                        let value = pwstr_to_string(vp.0);
                                        out.push(format!("{name}={value}"));
                                    }
                                }
                            }
                        }
                        let _ = tx.send(Ok(out.join("; ")));
                    }
                    Err(e) => {
                        let _ = tx.send(Err(e.to_string()));
                    }
                }
                Ok(())
            }));
            unsafe {
                manager
                    .GetCookies(pcw(&wide(&uri)), &handler)
                    .map_err(|e| e.to_string())?;
            }
            Ok(())
        })?;
        rx.recv().map_err(|e| e.to_string())?
    }

    fn set_cookie(&self, url: &str, cookies: &str) -> Result<(), String> {
        let window = ensure_window(&self.app)?;
        let uri = url.to_string();
        let pairs: Vec<(String, String)> = cookies
            .split(';')
            .filter_map(|p| {
                let p = p.trim();
                let (k, v) = p.split_once('=')?;
                Some((k.trim().to_string(), v.trim().to_string()))
            })
            .collect();
        with_core(&window, move |core| {
            let manager: ICoreWebView2CookieManager = unsafe {
                core.cast::<ICoreWebView2_2>()
                    .map_err(|e| e.to_string())?
                    .CookieManager()
                    .map_err(|e| e.to_string())?
            };
            for (name, value) in pairs {
                unsafe {
                    let cookie = manager
                        .CreateCookie(
                            pcw(&wide(&name)),
                            pcw(&wide(&value)),
                            pcw(&wide(&uri)),
                            pcw(&wide("/")),
                        )
                        .map_err(|e| e.to_string())?;
                    manager
                        .AddOrUpdateCookie(&cookie)
                        .map_err(|e| e.to_string())?;
                }
            }
            Ok(())
        })
    }
}
