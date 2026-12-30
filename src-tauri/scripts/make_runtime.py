"""生成内嵌 Python 运行时 zip（供 wreader.exe include_bytes! 内嵌）。

用法：
  python make_runtime.py --python-home <独立 CPython 目录> --site-packages <依赖目录> --output <runtime.zip>

内容：
  python3.dll / python312.dll / vcruntime*.dll
  Lib/**（剔除 test、idlelib、tkinter、turtledemo、__pycache__ 等）
  DLLs/**（剔除 tkinter/tcl 相关与测试模块）
  site-packages/**（剔除 dist-info、__pycache__、bin 脚本）
"""

import argparse
import os
import zipfile

TOP_DLLS = ("python3.dll", "python312.dll", "vcruntime140.dll", "vcruntime140_1.dll")
LIB_EXCLUDE = {
    "test", "idlelib", "tkinter", "turtledemo", "site-packages",
    "__pycache__", "lib2to3", "curses", "config-3.12",
}
DLL_EXCLUDE_KEYWORDS = ("tcl", "tk", "_test")


def collect(python_home: str, site_packages: str) -> list[tuple[str, str]]:
    entries: list[tuple[str, str]] = []

    for name in TOP_DLLS:
        path = os.path.join(python_home, name)
        if os.path.isfile(path):
            entries.append((path, name))

    lib = os.path.join(python_home, "Lib")
    for root, dirs, files in os.walk(lib):
        dirs[:] = [d for d in dirs if d not in LIB_EXCLUDE]
        for f in files:
            if f.endswith((".pyc", ".pyo")):
                continue
            full = os.path.join(root, f)
            rel = os.path.relpath(full, python_home)
            entries.append((full, rel))

    dlls = os.path.join(python_home, "DLLs")
    if os.path.isdir(dlls):
        for f in os.listdir(dlls):
            lowered = f.lower()
            if any(k in lowered for k in DLL_EXCLUDE_KEYWORDS):
                continue
            full = os.path.join(dlls, f)
            if os.path.isfile(full):
                entries.append((full, os.path.join("DLLs", f)))

    if site_packages and os.path.isdir(site_packages):
        for root, dirs, files in os.walk(site_packages):
            dirs[:] = [d for d in dirs if d != "__pycache__"]
            for f in files:
                if f.endswith(".dist-info") or f.endswith((".exe", ".pem")):
                    continue
                full = os.path.join(root, f)
                rel = os.path.relpath(full, site_packages)
                entries.append((full, os.path.join("site-packages", rel)))

    return entries


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--python-home", required=True)
    parser.add_argument("--site-packages", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()

    entries = collect(args.python_home, args.site_packages)
    entries.sort(key=lambda item: item[1].replace("\\", "/"))

    output_dir = os.path.dirname(os.path.abspath(args.output))
    os.makedirs(output_dir, exist_ok=True)

    with zipfile.ZipFile(args.output, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for source, arcname in entries:
            arc = arcname.replace("\\", "/")
            zf.write(source, arc)

    size = os.path.getsize(args.output)
    print(f"runtime zip: {args.output} ({size / 1024 / 1024:.1f} MiB, {len(entries)} files)")


if __name__ == "__main__":
    main()
