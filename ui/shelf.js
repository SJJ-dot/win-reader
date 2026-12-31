/* 书架面板：展示 SQLite 中保存的书籍，点击阅读、导入 TXT、移除书籍 */
(() => {
  'use strict';

  const invoke = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args);
  const $ = (id) => document.getElementById(id);

  let deps = {
    toast: () => {},
    openBook: () => {},
    importTxt: () => {},
    currentBookId: () => null,
  };
  let books = [];
  let loading = false;

  function fmtTime(ts) {
    if (!ts) return '';
    const d = new Date(ts * 1000);
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    if (sameDay) return `今天 ${hm}`;
    const y = new Date(now.getTime() - 86400000);
    if (d.getFullYear() === y.getFullYear() && d.getMonth() === y.getMonth() && d.getDate() === y.getDate()) return `昨天 ${hm}`;
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function progressPct(b) {
    const total = Number(b.chapterCount) || 0;
    if (!total) return 0;
    const read = Math.min(total, Math.max(1, (Number(b.lastChapter) || 0) + 1));
    return Math.round((read / total) * 100);
  }

  function render() {
    const list = $('shelf-list');
    const count = $('shelf-count');
    if (!list) return;
    count.textContent = books.length ? `${books.length} 本` : '';
    if (!books.length) {
      const empty = document.createElement('div');
      empty.className = 'shelf-empty';
      empty.textContent = loading ? '加载中…' : '书架还是空的。点击「导入本地 TXT」把小说加入书架，导入时会自动解析章节并存入数据库。';
      list.replaceChildren(empty);
      return;
    }
    const currentId = deps.currentBookId();
    const frag = document.createDocumentFragment();
    for (const b of books) {
      const card = document.createElement('div');
      card.className = 'shelf-card' + (b.id === currentId ? ' current' : '');
      card.dataset.id = String(b.id);

      const cover = document.createElement('div');
      cover.className = 'shelf-cover';
      cover.textContent = (b.title || '书').trim().charAt(0) || '书';

      const info = document.createElement('div');
      info.className = 'shelf-info';

      const title = document.createElement('div');
      title.className = 'shelf-title';
      title.textContent = b.title || '未命名';
      title.title = b.title || '';

      const meta = document.createElement('div');
      meta.className = 'shelf-meta';
      const parts = [];
      if (b.author) parts.push(b.author);
      parts.push(`${b.chapterCount} 章`);
      meta.textContent = parts.join(' · ');
      if (b.sourceType === 'online') {
        const tag = document.createElement('span');
        tag.className = 'shelf-tag';
        tag.textContent = b.sourceName || '在线';
        meta.appendChild(tag);
      }

      const prog = document.createElement('div');
      prog.className = 'shelf-progress';
      const bar = document.createElement('div');
      bar.style.width = `${progressPct(b)}%`;
      prog.appendChild(bar);

      const sub = document.createElement('div');
      sub.className = 'shelf-sub';
      const chTitle = (() => {
        const idx = Number(b.lastChapter) || 0;
        return `第 ${idx + 1} 章`;
      })();
      sub.textContent = b.lastReadAt
        ? `读到 ${chTitle} · ${fmtTime(b.lastReadAt)}`
        : `${b.sourceType === 'online' ? '加入时间' : '导入时间'} ${fmtTime(b.addedAt)}`;

      info.append(title, meta, prog, sub);

      const del = document.createElement('button');
      del.className = 'shelf-del';
      del.type = 'button';
      del.title = '从书架移除';
      del.textContent = '×';
      del.addEventListener('click', async (e) => {
        e.stopPropagation();
        const tip = b.sourceType === 'online'
          ? `确定将《${b.title}》从书架移除？`
          : `确定将《${b.title}》从书架移除？\n仅移除书架记录与已导入的章节数据，不会删除原 TXT 文件。`;
        if (!window.confirm(tip)) return;
        try {
          await invoke('shelf_delete', { id: b.id });
          deps.toast(`已从书架移除《${b.title}》`);
          await refresh();
          if (deps.onBookRemoved) deps.onBookRemoved(b.id);
        } catch (err) {
          deps.toast(`移除失败: ${err}`);
        }
      });

      card.append(cover, info, del);
      card.addEventListener('click', () => {
        deps.openBook(b.id);
      });
      frag.appendChild(card);
    }
    list.replaceChildren(frag);
  }

  async function refresh() {
    loading = true;
    try {
      const data = await invoke('shelf_list', { query: null });
      books = Array.isArray(data) ? data : [];
    } catch (err) {
      deps.toast(`加载书架失败: ${err}`);
    } finally {
      loading = false;
    }
    render();
    return books;
  }

  function init(d) {
    deps = { ...deps, ...d };
    $('shelf-close').addEventListener('click', () => deps.closePanel && deps.closePanel('shelf'));
    $('shelf-import').addEventListener('click', () => deps.importTxt());
    $('shelf-refresh').addEventListener('click', () => refresh());
    refresh();
  }

  window.ShelfUI = { init, refresh, render, getBooks: () => books };
})();
