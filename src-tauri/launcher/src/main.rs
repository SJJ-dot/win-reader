//! WReader 单文件启动器：
//! 内嵌 `wreader-app.exe`（主程序）与 Python 运行时 zip，
//! 首次启动解压到自身目录，随后启动主程序。此后每次启动仅在内容变化时重写。

use std::fs;
use std::path::PathBuf;
use std::process::Command;

const APP_EXE: &[u8] = include_bytes!("../../wreader-app.exe");
const RUNTIME_ZIP: &[u8] = include_bytes!("../../runtime.zip");

fn fnv1a(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for b in bytes {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

fn payload_stamp() -> String {
    format!("{:016x}{:016x}", fnv1a(APP_EXE), fnv1a(RUNTIME_ZIP))
}

fn dir_writable(dir: &std::path::Path) -> bool {
    let probe = dir.join(".launcher_write_probe");
    match fs::write(&probe, b"ok") {
        Ok(()) => {
            let _ = fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

fn write_atomic(path: &std::path::Path, bytes: &[u8]) -> Result<(), String> {
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, bytes).map_err(|e| format!("写入 {} 失败: {e}", path.display()))?;
    fs::rename(&tmp, path).map_err(|e| format!("替换 {} 失败: {e}", path.display()))
}

fn extract_runtime_zip(base: &std::path::Path) -> Result<(), String> {
    let cursor = std::io::Cursor::new(RUNTIME_ZIP);
    let mut archive =
        zip::ZipArchive::new(cursor).map_err(|e| format!("读取内嵌运行时失败: {e}"))?;
    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| format!("读取内嵌运行时条目失败: {e}"))?;
        let out_path = base.join(entry.mangled_name().to_path_buf());
        if entry.is_dir() {
            fs::create_dir_all(&out_path).map_err(|e| format!("创建目录失败: {e}"))?;
        } else {
            if let Some(parent) = out_path.parent() {
                fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
            }
            let mut out_file =
                fs::File::create(&out_path).map_err(|e| format!("创建文件失败: {e}"))?;
            std::io::copy(&mut entry, &mut out_file)
                .map_err(|e| format!("解压运行时失败: {e}"))?;
        }
    }
    Ok(())
}

fn main() {
    let exe = match std::env::current_exe() {
        Ok(p) => p,
        Err(e) => {
            eprintln!("launcher: 无法获取自身路径: {e}");
            return;
        }
    };
    let Some(dir) = exe.parent() else { return };

    let stamp_path = dir.join(".payload.stamp");
    let stamp = payload_stamp();
    let up_to_date = fs::read_to_string(&stamp_path)
        .map(|s| s.trim() == stamp)
        .unwrap_or(false)
        && dir.join("wreader-app.exe").is_file()
        && dir.join("python312.dll").is_file()
        && dir.join("python3.dll").is_file();

    if !up_to_date {
        if let Err(e) = (|| -> Result<(), String> {
            let app_path = dir.join("wreader-app.exe");
            let app_tmp = dir.join("wreader-app.tmp");
            fs::write(&app_tmp, APP_EXE).map_err(|e| format!("写入主程序失败: {e}"))?;
            if app_path.exists() {
                fs::rename(&app_path, dir.join("wreader.old.exe"))
                    .map_err(|e| format!("备份旧主程序失败: {e}"))?;
            }
            fs::rename(&app_tmp, &app_path).map_err(|e| format!("替换主程序失败: {e}"))?;

            // 运行时必须解压到 exe 同目录：主程序在加载时即静态导入 python3.dll，Windows 只会从 exe 所在目录解析，不会等主程序设置 PATH
            extract_runtime_zip(dir)?;
            fs::write(&stamp_path, &stamp).map_err(|e| format!("写入标记失败: {e}"))?;
            Ok(())
        })() {
            eprintln!("launcher: {e}");
            return;
        }
    }

    let app_path = dir.join("wreader-app.exe");
    let mut cmd = Command::new(&app_path);
    cmd.args(std::env::args().skip(1));
    cmd.current_dir(std::env::current_dir().unwrap_or_else(|_| dir.to_path_buf()));
    match cmd.spawn() {
        Ok(_) => {}
        Err(e) => eprintln!("launcher: 启动主程序失败: {e}"),
    }
}
