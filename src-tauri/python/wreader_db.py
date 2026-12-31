"""WReader SQLite 持久层。

所有应用数据都存放在同一个 SQLite 数据库文件中：
  settings      —— 配置项（主题、排版、窗口位置、最后打开的书等），按 key 分条存储
  books         —— 书籍信息（本地 TXT 与在线书源书籍）
  chapters      —— 章节标题与正文（本地 TXT 在导入时完成章节查找并入库）
  book_sources  —— 书源（脚本、分组、启用状态等）

本模块作为宿主模块注册进内嵌 CPython（见 python.rs），Rust 侧通过 db.rs 调用。
对外函数统一接收/返回 JSON 字符串或简单标量。
"""

import json
import os
import re
import sqlite3
import threading
import time

_lock = threading.RLock()
_conn = None

_SCHEMA = """
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS books (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  author TEXT NOT NULL DEFAULT '',
  source_type TEXT NOT NULL DEFAULT 'local',
  path TEXT,
  source_id INTEGER NOT NULL DEFAULT 0,
  source_name TEXT NOT NULL DEFAULT '',
  book_url TEXT NOT NULL DEFAULT '',
  cover_url TEXT NOT NULL DEFAULT '',
  intro TEXT NOT NULL DEFAULT '',
  encoding TEXT NOT NULL DEFAULT '',
  file_size INTEGER NOT NULL DEFAULT 0,
  chapter_count INTEGER NOT NULL DEFAULT 0,
  added_at INTEGER NOT NULL DEFAULT 0,
  last_read_at INTEGER NOT NULL DEFAULT 0,
  last_chapter INTEGER NOT NULL DEFAULT 0,
  last_scroll INTEGER NOT NULL DEFAULT 0,
  group_key TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_books_path ON books(path) WHERE path IS NOT NULL AND path <> '';
CREATE INDEX IF NOT EXISTS idx_books_url ON books(book_url);
CREATE TABLE IF NOT EXISTS reading_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title_key TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  active_book_id INTEGER NOT NULL DEFAULT 0,
  last_chapter INTEGER NOT NULL DEFAULT 0,
  last_scroll INTEGER NOT NULL DEFAULT 0,
  last_read_at INTEGER NOT NULL DEFAULT 0,
  added_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS chapters (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  UNIQUE(book_id, idx)
);
CREATE TABLE IF NOT EXISTS book_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  grp TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  enable INTEGER NOT NULL DEFAULT 1,
  js TEXT NOT NULL DEFAULT '',
  website TEXT NOT NULL DEFAULT '',
  comment TEXT NOT NULL DEFAULT '',
  request_delay INTEGER NOT NULL DEFAULT -1,
  original INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);
"""


# ==================== 连接管理 ====================

def _db():
    if _conn is None:
        raise ValueError("数据库尚未初始化")
    return _conn


def init(path):
    """打开（或创建）数据库并初始化表结构。"""
    global _conn
    path = str(path)
    parent = os.path.dirname(os.path.abspath(path))
    if parent and not os.path.isdir(parent):
        os.makedirs(parent, exist_ok=True)
    with _lock:
        if _conn is not None:
            try:
                _conn.close()
            except Exception:
                pass
            _conn = None
        conn = sqlite3.connect(path, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        conn.executescript(_SCHEMA)
        _migrate_schema(conn)
        conn.commit()
        _conn = conn
    return path


def close():
    """关闭数据库连接（切换存储位置前调用，释放文件句柄）。"""
    global _conn
    with _lock:
        if _conn is not None:
            try:
                _conn.commit()
            except Exception:
                pass
            try:
                _conn.close()
            except Exception:
                pass
            _conn = None
    return True


# ==================== 配置项（settings 表） ====================

def get_settings():
    with _lock:
        conn = _db()
        rows = conn.execute("SELECT key, value FROM settings").fetchall()
    out = {}
    for r in rows:
        try:
            out[r["key"]] = json.loads(r["value"])
        except Exception:
            out[r["key"]] = r["value"]
    return json.dumps(out, ensure_ascii=False)


def get_setting(key):
    with _lock:
        conn = _db()
        row = conn.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
    return row["value"] if row is not None else "null"


def set_settings(values_json):
    """批量写入配置项：values_json 为 {key: value} 对象。"""
    data = json.loads(values_json)
    if not isinstance(data, dict):
        raise ValueError("配置数据格式错误")
    with _lock:
        conn = _db()
        for k, v in data.items():
            conn.execute(
                "INSERT INTO settings(key, value) VALUES(?, ?) "
                "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                (str(k), json.dumps(v, ensure_ascii=False)),
            )
        conn.commit()
    return True


# ==================== 章节解析 ====================

# 与前端旧版 CHAPTER_RE 保持一致：第X章/节/回/卷/集/部/篇/话，或 序章/楔子/引子/尾声/终章/后记/前言/番外
_CHAPTER_RE = re.compile(
    r"^[ \t\u3000]*(?:第\s*[0-9零〇一二两三四五六七八九十百千万亿]+\s*"
    r"[章节回卷集部篇话](?:[ \t\u3000:：.、·\-—].{0,90}|$)"
    r"|(?:序章|楔子|引子|尾声|终章|后记|前言|番外)(?:[ \t\u3000:：.、·\-—].{0,90}|$))\s*$"
)
_HEAD_STARTS = "第序楔引尾终后前番"


def _is_heading(line):
    s = line.strip()
    if not s or len(s) > 100:
        return False
    if s[0] not in _HEAD_STARTS:
        return False
    return _CHAPTER_RE.fullmatch(line) is not None


def _parse_chapters(content, fallback_title):
    """按行扫描章节标题，返回 [(title, text)]；相邻同名且其一为空白时去重。"""
    chapters = []  # 每项为 [title, [lines]]
    current = None
    for raw in content.split("\n"):
        line = raw.rstrip()
        if _is_heading(line):
            current = [line.strip(), []]
            chapters.append(current)
        else:
            if current is None:
                current = [fallback_title or "正文", []]
                chapters.append(current)
            current[1].append(line)

    result = []
    for title, lines in chapters:
        text = "\n".join(lines).strip("\n")
        result.append((title, text))
    if not result:
        result.append((fallback_title or "正文", content.strip()))

    # 相邻章节标题相同且其中一章为空白时，去掉重复的空白章节
    # （常见于「第X章 xx」标题行连续出现两次：目录行 + 正文标题行）
    deduped = []
    for title, text in result:
        if deduped:
            prev_title, prev_text = deduped[-1]
            blank = not text.strip()
            prev_blank = not prev_text.strip()
            if prev_title == title and (blank or prev_blank):
                if prev_blank and not blank:
                    deduped[-1] = (title, text)
                continue
        deduped.append((title, text))
    return deduped


def _normalize_text(text):
    if "\r" in text:
        text = text.replace("\r\n", "\n").replace("\r", "\n")
    if "\ufeff" in text:
        text = text.replace("\ufeff", "")
    return text


def _decode(raw):
    if raw.startswith(b"\xef\xbb\xbf"):
        return _normalize_text(raw[3:].decode("utf-8", "replace")), "UTF-8 BOM"
    if raw.startswith(b"\xff\xfe"):
        return _normalize_text(raw[2:].decode("utf-16-le", "replace")), "UTF-16LE"
    if raw.startswith(b"\xfe\xff"):
        return _normalize_text(raw[2:].decode("utf-16-be", "replace")), "UTF-16BE"
    try:
        return _normalize_text(raw.decode("utf-8")), "UTF-8"
    except UnicodeDecodeError:
        return _normalize_text(raw.decode("gb18030", "replace")), "GB18030/GBK"


# ==================== 书籍分组（按书名聚合）与在读书源记录 ====================
# 网络书源书籍与本地导入 TXT 共用一套聚合逻辑：
#   books.group_key       —— 书籍所属聚合组的键（由书名归一化得到）
#   reading_records       —— 每个书名（title_key）一条阅读记录：在读书源 active_book_id
#                            + 阅读进度 last_chapter / last_scroll / last_read_at

def _title_key(title):
    """书名归一化：去首尾空白、合并连续空白（含全角空格）、转小写，作为聚合/分组键。"""
    s = str(title or "").strip()
    s = re.sub(r"[\s\u3000]+", " ", s).strip().lower()
    return s or "未命名"


def _migrate_schema(conn):
    """旧库升级：books 补充 group_key 列，并为所有历史书籍补齐阅读记录。"""
    cols = {r["name"] for r in conn.execute("PRAGMA table_info(books)").fetchall()}
    if "group_key" not in cols:
        conn.execute("ALTER TABLE books ADD COLUMN group_key TEXT NOT NULL DEFAULT ''")
    _sync_groups(conn)


def _sync_groups(conn):
    """保证：每本书都有 group_key；每个书名组都有且只有一条阅读记录，active_book_id 指向组内书籍。"""
    rows = conn.execute("SELECT * FROM books ORDER BY id").fetchall()
    for r in rows:
        key = (r["group_key"] or "").strip() or _title_key(r["title"])
        if key != r["group_key"]:
            conn.execute("UPDATE books SET group_key=? WHERE id=?", (key, r["id"]))
    keys = [r[0] for r in conn.execute("SELECT DISTINCT group_key FROM books").fetchall()]
    for rec in conn.execute("SELECT * FROM reading_records").fetchall():
        if rec["title_key"] not in keys:
            conn.execute("DELETE FROM reading_records WHERE title_key=?", (rec["title_key"],))
    for key in keys:
        members = conn.execute("SELECT * FROM books WHERE group_key=? ORDER BY id", (key,)).fetchall()
        if not members:
            continue
        rec = conn.execute("SELECT * FROM reading_records WHERE title_key=?", (key,)).fetchone()
        if rec is None:
            # 历史数据无法区分在读书源：优先最近阅读的，其次有阅读进度的，否则取最早导入的
            active = members[0]
            best = (int(active["last_read_at"] or 0), int(active["last_chapter"] or 0) + int(active["last_scroll"] or 0))
            for b in members[1:]:
                score = (int(b["last_read_at"] or 0), int(b["last_chapter"] or 0) + int(b["last_scroll"] or 0))
                if score > best:
                    best = score
                    active = b
            conn.execute(
                "INSERT INTO reading_records(title_key, title, active_book_id, last_chapter, last_scroll, last_read_at, added_at) "
                "VALUES(?,?,?,?,?,?,?)",
                (
                    key,
                    active["title"],
                    active["id"],
                    int(active["last_chapter"] or 0),
                    int(active["last_scroll"] or 0),
                    int(active["last_read_at"] or 0),
                    min(int(b["added_at"] or 0) for b in members),
                ),
            )
        else:
            ids = [b["id"] for b in members]
            if rec["active_book_id"] not in ids:
                conn.execute(
                    "UPDATE reading_records SET active_book_id=? WHERE title_key=?",
                    (members[0]["id"], key),
                )


def _ensure_record(conn, key, title, now):
    rec = conn.execute("SELECT * FROM reading_records WHERE title_key=?", (key,)).fetchone()
    if rec is None:
        conn.execute(
            "INSERT INTO reading_records(title_key, title, active_book_id, added_at) VALUES(?,?,0,?)",
            (key, (str(title or "").strip() or "未命名"), int(now)),
        )
        rec = conn.execute("SELECT * FROM reading_records WHERE title_key=?", (key,)).fetchone()
    return rec


def _ensure_group(conn, title, now):
    key = _title_key(title)
    rec = _ensure_record(conn, key, title, now)
    return key, rec


def _attach_book(conn, book_id, title, activate=False):
    """把书籍挂到书名聚合组；activate=True 或该组还没有在读书源时，将其设为在读书源。"""
    now = int(time.time())
    key, rec = _ensure_group(conn, title, now)
    conn.execute("UPDATE books SET group_key=? WHERE id=?", (key, int(book_id)))
    if activate or not rec["active_book_id"]:
        conn.execute("UPDATE reading_records SET active_book_id=? WHERE title_key=?", (int(book_id), key))
    return key


def _get_record(conn, key):
    if not key:
        return None
    return conn.execute("SELECT * FROM reading_records WHERE title_key=?", (key,)).fetchone()


def _meta(row, rec=None):
    keys = row.keys()
    d = {
        "id": row["id"],
        "title": row["title"],
        "author": row["author"],
        "sourceType": row["source_type"],
        "path": row["path"] or "",
        "sourceId": row["source_id"],
        "sourceName": row["source_name"],
        "bookUrl": row["book_url"],
        "coverUrl": row["cover_url"],
        "intro": row["intro"],
        "encoding": row["encoding"],
        "fileSize": row["file_size"],
        "chapterCount": row["chapter_count"],
        "addedAt": row["added_at"],
        "lastReadAt": row["last_read_at"],
        "lastChapter": row["last_chapter"],
        "lastScroll": row["last_scroll"],
        "groupKey": (row["group_key"] if "group_key" in keys else "") or _title_key(row["title"]),
    }
    if rec is not None:
        # 阅读进度以书名组的阅读记录（在读书源）为准
        d["lastChapter"] = rec["last_chapter"]
        d["lastScroll"] = rec["last_scroll"]
        d["lastReadAt"] = rec["last_read_at"]
    return d


def _insert_chapters(conn, book_id, chapters):
    conn.execute("DELETE FROM chapters WHERE book_id=?", (book_id,))
    conn.executemany(
        "INSERT INTO chapters(book_id, idx, title, content, url) VALUES(?,?,?,?,?)",
        (
            (book_id, i, ch[0], ch[1], ch[2] if len(ch) > 2 else "")
            for i, ch in enumerate(chapters)
        ),
    )


def _apply_legacy_progress(conn, book_id, path):
    """旧版 JSON 配置里的阅读进度（按文件路径记录）迁移到对应书籍。"""
    if not path:
        return
    row = conn.execute("SELECT value FROM settings WHERE key='legacyProgress'").fetchone()
    if row is None:
        return
    try:
        data = json.loads(row["value"])
    except Exception:
        return
    if not isinstance(data, dict) or path not in data:
        return
    prog = data.pop(path) or {}
    try:
        ch = int(prog.get("chapter") or 0)
        scroll = int(prog.get("scrollTop") or 0)
    except Exception:
        ch, scroll = 0, 0
    conn.execute(
        "UPDATE books SET last_chapter=?, last_scroll=? WHERE id=?",
        (max(0, ch), max(0, scroll), book_id),
    )
    brow = conn.execute("SELECT group_key FROM books WHERE id=?", (book_id,)).fetchone()
    if brow is not None and brow["group_key"]:
        conn.execute(
            "UPDATE reading_records SET last_chapter=?, last_scroll=? WHERE title_key=?",
            (max(0, ch), max(0, scroll), brow["group_key"]),
        )
    conn.execute(
        "UPDATE settings SET value=? WHERE key='legacyProgress'",
        (json.dumps(data, ensure_ascii=False),),
    )


def _store_local_book(path, title, encoding, size, content):
    fallback = title or "未命名"
    chapters = _parse_chapters(content, fallback)
    now = int(time.time())
    with _lock:
        conn = _db()
        row = None
        if path:
            row = conn.execute(
                "SELECT * FROM books WHERE path=? AND source_type='local' LIMIT 1", (path,)
            ).fetchone()
        else:
            # 拖放入口没有磁盘路径，同名则视为同一本书的重新导入
            row = conn.execute(
                "SELECT * FROM books WHERE source_type='local' AND (path IS NULL OR path='') "
                "AND title=? ORDER BY id DESC LIMIT 1",
                (fallback,),
            ).fetchone()
        if row is not None:
            book_id = row["id"]
            last_ch = min(int(row["last_chapter"] or 0), max(0, len(chapters) - 1))
            conn.execute(
                "UPDATE books SET title=?, encoding=?, file_size=?, chapter_count=?, last_chapter=? WHERE id=?",
                (fallback, encoding, int(size), len(chapters), last_ch, book_id),
            )
            _insert_chapters(conn, book_id, chapters)
            _attach_book(conn, book_id, fallback, activate=False)
        else:
            cur = conn.execute(
                "INSERT INTO books(title, source_type, path, encoding, file_size, chapter_count, added_at) "
                "VALUES(?, 'local', ?, ?, ?, ?, ?)",
                (fallback, path or None, encoding, int(size), len(chapters), now),
            )
            book_id = cur.lastrowid
            _insert_chapters(conn, book_id, chapters)
            _attach_book(conn, book_id, fallback, activate=False)
            _apply_legacy_progress(conn, book_id, path)
        conn.commit()
        row = conn.execute("SELECT * FROM books WHERE id=?", (book_id,)).fetchone()
        rec = _get_record(conn, row["group_key"])
        return json.dumps(_meta(row, rec), ensure_ascii=False)


def import_txt_file(path, title=""):
    """读取本地 TXT -> 自动探测编码 -> 章节查找 -> 写入数据库。返回书籍信息 JSON。"""
    path = str(path)
    if not os.path.isfile(path):
        raise ValueError("文件不存在: %s" % path)
    size = os.path.getsize(path)
    limit = 150 * 1024 * 1024
    if size > limit:
        raise ValueError("文件超过 150 MB，暂不支持导入")
    with open(path, "rb") as f:
        raw = f.read()
    content, encoding = _decode(raw)
    name = title or os.path.splitext(os.path.basename(path))[0] or "未命名"
    return _store_local_book(path, name, encoding, size, content)


def import_txt_content(title, content, encoding, size):
    """导入拖放进来（无磁盘路径）的 TXT 内容。"""
    text = _normalize_text(str(content or ""))
    name = (title or "").strip() or "未命名"
    return _store_local_book("", name, encoding or "UTF-8", int(size or 0), text)


def list_books(query=""):
    """书架列表（按书名聚合成组）：每组返回在读书源的书籍信息（合并组阅读进度）+ 组内全部版本 variants。"""
    q = (query or "").strip().lower()
    with _lock:
        conn = _db()
        rows = conn.execute("SELECT * FROM books ORDER BY id").fetchall()
        recs = {r["title_key"]: r for r in conn.execute("SELECT * FROM reading_records").fetchall()}
    groups = {}
    order = []
    for r in rows:
        key = r["group_key"] or _title_key(r["title"])
        if key not in groups:
            groups[key] = []
            order.append(key)
        groups[key].append(r)
    out = []
    for key in order:
        members = groups[key]
        rec = recs.get(key)
        active = None
        if rec is not None:
            active = next((b for b in members if b["id"] == rec["active_book_id"]), None)
        if active is None:
            active = members[0]
        if q:
            hay = [active["title"] or "", active["author"] or ""]
            for b in members:
                hay.append(b["title"] or "")
                hay.append(b["author"] or "")
            if not any(q in h.lower() for h in hay):
                continue
        meta = _meta(active, rec)
        variants = []
        for b in members:
            variants.append(_meta(b, rec if b["id"] == active["id"] else None))
        meta["groupKey"] = key
        meta["variantCount"] = len(members)
        meta["variants"] = variants
        out.append(meta)
    out.sort(
        key=lambda m: (
            int(m["lastReadAt"] or 0) if int(m["lastReadAt"] or 0) > 0 else int(m["addedAt"] or 0),
            int(m["id"] or 0),
        ),
        reverse=True,
    )
    return json.dumps(out, ensure_ascii=False)


def get_book(book_id):
    with _lock:
        conn = _db()
        row = conn.execute("SELECT * FROM books WHERE id=?", (int(book_id),)).fetchone()
        if row is None:
            raise ValueError("书籍不存在")
        key = row["group_key"] or _title_key(row["title"])
        rec = _get_record(conn, key)
        chs = conn.execute(
            "SELECT idx, title FROM chapters WHERE book_id=? ORDER BY idx", (row["id"],)
        ).fetchall()
        members = conn.execute("SELECT * FROM books WHERE group_key=? ORDER BY id", (key,)).fetchall()
    active_id = rec["active_book_id"] if rec is not None else row["id"]
    variants = []
    for b in members or [row]:
        variants.append(_meta(b, rec if b["id"] == active_id else None))
    return json.dumps(
        {
            "book": _meta(row, rec),
            "chapters": [{"idx": r["idx"], "title": r["title"]} for r in chs],
            "variants": variants,
            "activeBookId": active_id,
        },
        ensure_ascii=False,
    )


def get_chapter(book_id, idx):
    with _lock:
        conn = _db()
        row = conn.execute(
            "SELECT idx, title, content, url FROM chapters WHERE book_id=? AND idx=?",
            (int(book_id), int(idx)),
        ).fetchone()
    if row is None:
        raise ValueError("章节不存在")
    return json.dumps(
        {"idx": row["idx"], "title": row["title"], "content": row["content"], "url": row["url"]},
        ensure_ascii=False,
    )


def set_chapter_content(book_id, idx, content):
    with _lock:
        conn = _db()
        conn.execute(
            "UPDATE chapters SET content=? WHERE book_id=? AND idx=?",
            (content, int(book_id), int(idx)),
        )
        conn.commit()
    return True


def save_progress(book_id, chapter, scroll):
    """保存在读进度：更新该书名组的阅读记录（在读书源 = book_id），并同步写入书籍行。"""
    now = int(time.time())
    book_id = int(book_id)
    with _lock:
        conn = _db()
        row = conn.execute("SELECT * FROM books WHERE id=?", (book_id,)).fetchone()
        if row is None:
            return True
        key = row["group_key"] or _title_key(row["title"])
        rec = _get_record(conn, key)
        if rec is None:
            conn.execute(
                "INSERT INTO reading_records(title_key, title, active_book_id, last_chapter, last_scroll, last_read_at, added_at) "
                "VALUES(?,?,?,?,?,?,?)",
                (key, row["title"], book_id, int(chapter), int(scroll), now, int(row["added_at"] or now)),
            )
        else:
            conn.execute(
                "UPDATE reading_records SET active_book_id=?, last_chapter=?, last_scroll=?, last_read_at=? WHERE title_key=?",
                (book_id, int(chapter), int(scroll), now, key),
            )
        conn.execute(
            "UPDATE books SET last_chapter=?, last_scroll=?, last_read_at=? WHERE id=?",
            (int(chapter), int(scroll), now, book_id),
        )
        conn.execute(
            "INSERT INTO settings(key, value) VALUES('lastBookId', ?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (json.dumps(book_id),),
        )
        conn.commit()
    return True


def activate_book(book_id):
    """把指定书籍设为所在书名组的「在读书源」，返回合并了组进度后的书籍信息 JSON。"""
    book_id = int(book_id)
    now = int(time.time())
    with _lock:
        conn = _db()
        row = conn.execute("SELECT * FROM books WHERE id=?", (book_id,)).fetchone()
        if row is None:
            raise ValueError("书籍不存在")
        key = (row["group_key"] or "").strip() or _title_key(row["title"])
        rec = _ensure_record(conn, key, row["title"], now)
        conn.execute("UPDATE books SET group_key=? WHERE id=?", (key, book_id))
        conn.execute("UPDATE reading_records SET active_book_id=? WHERE title_key=?", (book_id, key))
        conn.commit()
        rec = _get_record(conn, key)
    return json.dumps(_meta(row, rec), ensure_ascii=False)


def delete_book(book_id):
    """删除书籍：删除该书籍所在书名聚合组内的全部书籍（整组）及其章节与阅读记录。"""
    book_id = int(book_id)
    with _lock:
        conn = _db()
        row = conn.execute("SELECT * FROM books WHERE id=?", (book_id,)).fetchone()
        if row is None:
            return json.dumps({"deleted": 0, "groupKey": "", "bookIds": []})
        key = row["group_key"] or _title_key(row["title"])
        ids = [r["id"] for r in conn.execute("SELECT id FROM books WHERE group_key=?", (key,)).fetchall()]
        if book_id not in ids:
            ids.append(book_id)
        placeholders = ",".join("?" * len(ids))
        conn.execute("DELETE FROM chapters WHERE book_id IN (%s)" % placeholders, ids)
        conn.execute("DELETE FROM reading_records WHERE title_key=?", (key,))
        conn.execute("DELETE FROM books WHERE group_key=?", (key,))
        conn.execute("DELETE FROM books WHERE id=?", (book_id,))
        srow = conn.execute("SELECT value FROM settings WHERE key='lastBookId'").fetchone()
        if srow is not None:
            try:
                if json.loads(srow["value"]) in ids:
                    conn.execute("DELETE FROM settings WHERE key='lastBookId'")
            except Exception:
                pass
        conn.commit()
    return json.dumps({"deleted": len(ids), "groupKey": key, "bookIds": ids}, ensure_ascii=False)


def update_book(book_id, title, author):
    title = (title or "").strip()
    if not title:
        raise ValueError("书名不能为空")
    with _lock:
        conn = _db()
        cur = conn.execute(
            "UPDATE books SET title=?, author=? WHERE id=?",
            (title, (author or "").strip(), int(book_id)),
        )
        if cur.rowcount == 0:
            raise ValueError("书籍不存在")
        _attach_book(conn, int(book_id), title, activate=False)
        _sync_groups(conn)
        conn.commit()
    return True


def search_content(query, book_id=0, limit=200):
    """正文搜索：逐章匹配关键字并截取上下文片段。"""
    q = (query or "").strip()
    if not q:
        return "[]"
    limit = max(1, min(int(limit or 200), 1000))
    esc = q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    like = "%" + esc + "%"
    sql = (
        "SELECT c.book_id AS book_id, c.idx AS idx, c.title AS chapter_title, c.content AS content, "
        "b.title AS book_title FROM chapters c JOIN books b ON b.id = c.book_id "
        "WHERE c.content LIKE ? ESCAPE '\\'"
    )
    args = [like]
    if book_id:
        sql += " AND c.book_id = ?"
        args.append(int(book_id))
    sql += " ORDER BY CASE WHEN b.last_read_at > 0 THEN b.last_read_at ELSE b.added_at END DESC, b.id DESC, c.idx ASC"

    lower_q = q.lower()
    qlen = len(q)
    hits = []
    with _lock:
        conn = _db()
        for r in conn.execute(sql, args):
            if len(hits) >= limit:
                break
            content = r["content"] or ""
            pos = content.find(q)
            if pos < 0:
                pos = content.lower().find(lower_q)
            if pos < 0:
                continue
            start = max(0, pos - 32)
            end = min(len(content), pos + qlen + 64)
            snippet = re.sub(r"\s+", " ", content[start:end]).strip()
            if start > 0:
                snippet = "…" + snippet
            if end < len(content):
                snippet = snippet + "…"
            hits.append(
                {
                    "bookId": r["book_id"],
                    "bookTitle": r["book_title"],
                    "chapterIdx": r["idx"],
                    "chapterTitle": r["chapter_title"],
                    "snippet": snippet,
                }
            )
    return json.dumps(hits, ensure_ascii=False)


def search_books(query, book_id=0, limit=200):
    with _lock:
        books = list_books(query)
        hits = search_content(query, book_id, limit)
    return json.dumps({"books": json.loads(books), "hits": json.loads(hits)}, ensure_ascii=False)


def _online_chapters_unchanged(conn, book_id, clean):
    rows = conn.execute("SELECT title, url FROM chapters WHERE book_id=? ORDER BY idx", (book_id,)).fetchall()
    if len(rows) != len(clean):
        return False
    for r, ch in zip(rows, clean):
        if (r["title"] or "") != ch[0] or (r["url"] or "") != ch[2]:
            return False
    return True


def add_online_book(payload_json):
    """在线书源书籍加入书架：保存书籍元信息与带 URL 的章节目录（正文按需抓取后缓存）。
    payload 可带 activate=true 表示把它设为该书名组的在读书源；同名（归一化后）书籍共用同一书名组。"""
    d = json.loads(payload_json)
    title = (d.get("title") or "").strip() or "未命名"
    author = (d.get("author") or "").strip()
    intro = d.get("intro") or ""
    cover = d.get("coverUrl") or ""
    book_url = (d.get("bookUrl") or "").strip()
    source_id = int(d.get("sourceId") or 0)
    source_name = d.get("sourceName") or ""
    chapters = d.get("chapters") or []
    activate = bool(d.get("activate"))
    if not book_url:
        raise ValueError("缺少书籍地址")
    clean = []
    for i, ch in enumerate(chapters):
        if not isinstance(ch, dict):
            continue
        # _insert_chapters 的元组布局为 (title, content, url)：在线章节正文为空，按需抓取后回填
        clean.append(
            (
                (ch.get("title") or "").strip() or ("第%d章" % (i + 1)),
                "",
                (ch.get("url") or "").strip(),
            )
        )
    if not clean:
        raise ValueError("章节列表为空，无法加入书架")
    now = int(time.time())
    with _lock:
        conn = _db()
        row = conn.execute(
            "SELECT * FROM books WHERE source_type='online' AND book_url=? LIMIT 1", (book_url,)
        ).fetchone()
        if row is not None:
            book_id = row["id"]
            conn.execute(
                "UPDATE books SET title=?, author=?, intro=?, cover_url=?, source_id=?, source_name=?, chapter_count=? WHERE id=?",
                (title, author, intro, cover, source_id, source_name, len(clean), book_id),
            )
            # 目录未变化时保留已缓存的章节正文，避免重复加入书架把缓存清空
            if not _online_chapters_unchanged(conn, book_id, clean):
                _insert_chapters(conn, book_id, clean)
        else:
            cur = conn.execute(
                "INSERT INTO books(title, author, source_type, source_id, source_name, book_url, cover_url, intro, chapter_count, added_at) "
                "VALUES(?, ?, 'online', ?, ?, ?, ?, ?, ?, ?)",
                (title, author, source_id, source_name, book_url, cover, intro, len(clean), now),
            )
            book_id = cur.lastrowid
            _insert_chapters(conn, book_id, clean)
        _attach_book(conn, book_id, title, activate=activate)
        conn.commit()
        row = conn.execute("SELECT * FROM books WHERE id=?", (book_id,)).fetchone()
        rec = _get_record(conn, row["group_key"])
        return json.dumps(_meta(row, rec), ensure_ascii=False)


# ==================== 书源（book_sources 表） ====================

def _src_meta(row):
    return {
        "id": row["id"],
        "name": row["name"],
        "group": row["grp"],
        "version": row["version"],
        "enable": bool(row["enable"]),
        "website": row["website"],
        "comment": row["comment"],
        "requestDelay": row["request_delay"],
        "original": bool(row["original"]),
        "updatedAt": row["updated_at"],
        "jsLength": len(row["js"]),
    }


def _src_full(row):
    d = _src_meta(row)
    d["js"] = row["js"]
    return d


def bs_list():
    with _lock:
        rows = _db().execute("SELECT * FROM book_sources ORDER BY id").fetchall()
    return json.dumps([_src_meta(r) for r in rows], ensure_ascii=False)


def bs_get(src_id):
    with _lock:
        row = _db().execute("SELECT * FROM book_sources WHERE id=?", (int(src_id),)).fetchone()
    if row is None:
        raise ValueError("书源不存在")
    return json.dumps(_src_full(row), ensure_ascii=False)


def bs_get_by_name(name):
    with _lock:
        row = _db().execute("SELECT * FROM book_sources WHERE name=?", (str(name),)).fetchone()
    if row is None:
        raise ValueError("书源不存在: %s" % name)
    return json.dumps(_src_full(row), ensure_ascii=False)


def _norm_item(it, default_group=""):
    name = (it.get("name") or it.get("source") or "").strip()
    js = it.get("js") or ""
    grp = it.get("group") if it.get("group") is not None else it.get("grp")
    if grp is None or grp == "":
        grp = default_group or ""
    delay = it.get("requestDelay")
    if delay is None:
        delay = it.get("request_delay")
    try:
        delay = int(delay) if delay is not None else -1
    except Exception:
        delay = -1
    return {
        "name": name,
        "group": str(grp or ""),
        "version": int(it.get("version") or 1) if str(it.get("version") or "1").isdigit() else 1,
        "enable": True if it.get("enable") is None else bool(it.get("enable")),
        "js": js,
        "website": str(it.get("website") or ""),
        "comment": str(it.get("comment") or ""),
        "requestDelay": delay,
        "original": bool(it.get("original")),
    }


def bs_import(items_json, default_group=""):
    """导入书源（增量合并）：按名称新增/更新；同名脚本变化时版本号 +1；不影响本次未导入的已有书源。"""
    items = json.loads(items_json)
    if not isinstance(items, list):
        raise ValueError("书源数据格式错误")
    now = int(time.time())
    added = updated = 0
    with _lock:
        conn = _db()
        rows = conn.execute("SELECT * FROM book_sources").fetchall()
        existing = {r["name"]: r for r in rows}
        for raw in items:
            if not isinstance(raw, dict):
                continue
            it = _norm_item(raw, default_group)
            name, js = it["name"], it["js"]
            if not name or not js.strip():
                continue
            old = existing.get(name)
            if old is None:
                cur = conn.execute(
                    "INSERT INTO book_sources(name, grp, version, enable, js, website, comment, request_delay, original, updated_at) "
                    "VALUES(?,?,?,?,?,?,?,?,?,?)",
                    (name, it["group"], it["version"], 1 if it["enable"] else 0, js, it["website"], it["comment"], it["requestDelay"], 1 if it["original"] else 0, now),
                )
                existing[name] = conn.execute("SELECT * FROM book_sources WHERE id=?", (cur.lastrowid,)).fetchone()
                added += 1
            else:
                if old["js"] != js:
                    conn.execute(
                        "UPDATE book_sources SET grp=?, version=?, enable=?, js=?, website=?, comment=?, request_delay=?, original=?, updated_at=? WHERE id=?",
                        (it["group"], int(old["version"]) + 1, 1 if it["enable"] else 0, js, it["website"], it["comment"], it["requestDelay"], 1 if it["original"] else 0, now, old["id"]),
                    )
                    existing[name] = conn.execute("SELECT * FROM book_sources WHERE id=?", (old["id"],)).fetchone()
                updated += 1
        total = conn.execute("SELECT COUNT(*) AS c FROM book_sources").fetchone()["c"]
        conn.commit()
    return json.dumps({"added": added, "updated": updated, "removed": 0, "total": total})


def bs_save(src_json):
    """新建或编辑单个书源。返回保存后的完整书源 JSON。"""
    d = json.loads(src_json)
    name = (d.get("name") or "").strip()
    js = d.get("js") or ""
    if not name:
        raise ValueError("书源名称不能为空")
    if not js.strip():
        raise ValueError("书源脚本不能为空")
    grp = str(d.get("group") or "")
    website = str(d.get("website") or "")
    comment = str(d.get("comment") or "")
    try:
        delay = int(d.get("requestDelay") if d.get("requestDelay") is not None else -1)
    except Exception:
        delay = -1
    enable = 1 if d.get("enable", True) else 0
    original = 1 if d.get("original") else 0
    sid = int(d.get("id") or 0)
    now = int(time.time())
    with _lock:
        conn = _db()
        dup = conn.execute("SELECT id FROM book_sources WHERE name=? AND id<>?", (name, sid)).fetchone()
        if dup is not None:
            raise ValueError("已存在同名书源: %s" % name)
        if sid:
            old = conn.execute("SELECT * FROM book_sources WHERE id=?", (sid,)).fetchone()
            if old is None:
                raise ValueError("书源不存在")
            version = int(old["version"]) + 1 if old["js"] != js else int(old["version"])
            conn.execute(
                "UPDATE book_sources SET name=?, grp=?, version=?, enable=?, js=?, website=?, comment=?, request_delay=?, original=?, updated_at=? WHERE id=?",
                (name, grp, version, enable, js, website, comment, delay, original, now, sid),
            )
        else:
            cur = conn.execute(
                "INSERT INTO book_sources(name, grp, version, enable, js, website, comment, request_delay, original, updated_at) "
                "VALUES(?,?,1,?,?,?,?,?,?,?)",
                (name, grp, enable, js, website, comment, delay, original, now),
            )
            sid = cur.lastrowid
        conn.commit()
        row = conn.execute("SELECT * FROM book_sources WHERE id=?", (sid,)).fetchone()
    return json.dumps(_src_full(row), ensure_ascii=False)


def bs_toggle(src_id, enable):
    with _lock:
        conn = _db()
        cur = conn.execute(
            "UPDATE book_sources SET enable=?, updated_at=? WHERE id=?",
            (1 if enable else 0, int(time.time()), int(src_id)),
        )
        if cur.rowcount == 0:
            raise ValueError("书源不存在")
        conn.commit()
    return True


def bs_delete(src_id):
    with _lock:
        conn = _db()
        cur = conn.execute("DELETE FROM book_sources WHERE id=?", (int(src_id),))
        if cur.rowcount == 0:
            raise ValueError("书源不存在")
        conn.commit()
    return True


def bs_count():
    with _lock:
        return _db().execute("SELECT COUNT(*) AS c FROM book_sources").fetchone()["c"]


# ==================== 旧版数据迁移 ====================

def migrate(config_json="", items_json=""):
    """把旧版 JSON 配置、booksource.json 书源迁入 SQLite（只执行一次）。"""
    result = {"config": False, "sources": 0, "importedBook": None}
    now = int(time.time())
    with _lock:
        conn = _db()
        cfg = None
        if config_json:
            try:
                cfg = json.loads(config_json)
            except Exception:
                cfg = None
        has_settings = conn.execute("SELECT COUNT(*) AS c FROM settings").fetchone()["c"] > 0
        if isinstance(cfg, dict):
            if not has_settings:
                last_file = cfg.pop("lastFile", None)
                progress = cfg.pop("progress", None)
                progress = progress if isinstance(progress, dict) else {}
                for k, v in cfg.items():
                    conn.execute(
                        "INSERT INTO settings(key, value) VALUES(?, ?) "
                        "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                        (str(k), json.dumps(v, ensure_ascii=False)),
                    )
                if progress:
                    conn.execute(
                        "INSERT INTO settings(key, value) VALUES('legacyProgress', ?) "
                        "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                        (json.dumps(progress, ensure_ascii=False),),
                    )
                result["config"] = True
                # 上次正在读的本地 TXT 直接导入书架，实现无缝迁移
                if isinstance(last_file, str) and last_file and os.path.isfile(last_file):
                    try:
                        meta = json.loads(import_txt_file(last_file, ""))
                        conn.execute(
                            "INSERT INTO settings(key, value) VALUES('lastBookId', ?) "
                            "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                            (json.dumps(meta["id"]),),
                        )
                        result["importedBook"] = meta["title"]
                    except Exception:
                        pass
        if items_json:
            try:
                items = json.loads(items_json)
            except Exception:
                items = []
            if isinstance(items, list):
                for raw in items:
                    if not isinstance(raw, dict):
                        continue
                    it = _norm_item(raw)
                    if not it["name"] or not it["js"].strip():
                        continue
                    exists = conn.execute(
                        "SELECT id FROM book_sources WHERE name=?", (it["name"],)
                    ).fetchone()
                    if exists is not None:
                        continue
                    conn.execute(
                        "INSERT INTO book_sources(name, grp, version, enable, js, website, comment, request_delay, original, updated_at) "
                        "VALUES(?,?,?,?,?,?,?,?,?,?)",
                        (it["name"], it["group"], it["version"], 1 if it["enable"] else 0, it["js"], it["website"], it["comment"], it["requestDelay"], 1 if it["original"] else 0, now),
                    )
                    result["sources"] += 1
        conn.execute(
            "INSERT INTO settings(key, value) VALUES('migrated', 'true') "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value"
        )
        conn.commit()
    return json.dumps(result, ensure_ascii=False)
