/* 搜索面板：按书名/作者搜索书架，并在已导入的章节正文中全文检索 */
(() => {
  'use strict';

  const invoke = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args);
  const $ = (id) => document.getElementById(id);

  let deps = {
    toast: () => {},
    openBook: () => {},
    openBookAt: () => {},
  };
  let timer = 0;
  let token = 0;
  let currentBook = null;

  function highlightSnippet(container, text, q) {
    const lower = text.toLowerCase();
    const lq = q.toLowerCase();
    let idx = lower.indexOf(lq);
    if (idx < 0 || !lq) {
      container.textContent = text;
      return;
    }
    container.textContent = '';
    let start = 0;
    while (idx >= 0 && idx < text.length) {
      container.append(document.createTextNode(text.slice(start, idx)));
      const mark = document.createElement('mark');
      mark.textContent = text.slice(idx, idx + q.length);
      container.appendChild(mark);
      start = idx + q.length;
      idx = lower.indexOf(lq, start);
    }
    container.append(document.createTextNode(text.slice(start)));
  }

  function refreshScope() {
    const sel = $('search-scope');
    if (!sel) return;
    const prev = sel.value;
    sel.replaceChildren();
    const all = document.createElement('option');
    all.value = 'all';
    all.textContent = '全部书籍';
    sel.appendChild(all);
    if (currentBook) {
      const opt = document.createElement('option');
      opt.value = String(currentBook.id);
      opt.textContent = `当前书籍：${currentBook.title}`;
      sel.appendChild(opt);
    }
    sel.value = [...sel.options].some((o) => o.value === prev) ? prev : 'all';
  }

  function onBookChanged(book) {
    currentBook = book || null;
    refreshScope();
  }

  function renderMessage(text) {
    const box = $('search-results');
    box.replaceChildren();
    if (!text) return;
    const div = document.createElement('div');
    div.className = 'shelf-empty';
    div.textContent = text;
    box.appendChild(div);
  }

  async function runSearch() {
    const input = $('search-input');
    const q = input.value.trim();
    const my = ++token;
    if (!q) {
      $('search-summary').textContent = '';
      renderMessage('');
      return;
    }
    const scope = $('search-scope').value;
    const bookId = scope === 'all' ? null : Number(scope);
    $('search-summary').textContent = '搜索中…';
    renderMessage('');
    const t0 = performance.now();
    let res;
    try {
      res = await invoke('shelf_search', { query: q, bookId: Number.isFinite(bookId) ? bookId : null });
    } catch (err) {
      if (my !== token) return;
      $('search-summary').textContent = `搜索失败: ${err}`;
      return;
    }
    if (my !== token) return;
    const ms = Math.round(performance.now() - t0);
    const books = Array.isArray(res.books) ? res.books : [];
    const hits = Array.isArray(res.hits) ? res.hits : [];
    $('search-summary').textContent = books.length || hits.length
      ? `书名/作者匹配 ${books.length} 本，正文匹配 ${hits.length} 条（${ms} ms）`
      : `未找到「${q}」相关内容（${ms} ms）`;
    if (!books.length && !hits.length) {
      renderMessage('换个关键词试试，或确认书籍已导入到书架。');
      return;
    }
    const box = $('search-results');
    const frag = document.createDocumentFragment();

    if (books.length) {
      const t = document.createElement('div');
      t.className = 'search-group-title';
      t.textContent = `书籍（${books.length}）`;
      frag.appendChild(t);
      for (const b of books) {
        const item = document.createElement('div');
        item.className = 'search-book';
        const title = document.createElement('div');
        title.className = 'search-book-title';
        title.textContent = b.title || '未命名';
        const meta = document.createElement('div');
        meta.className = 'search-book-meta';
        const bits = [];
        if (b.author) bits.push(b.author);
        bits.push(`${b.chapterCount} 章`);
        bits.push(b.sourceType === 'online' ? `在读书源 · ${b.sourceName || '书源'}` : '本地 TXT');
        if (Number(b.variantCount) > 1) bits.push(`聚合 ${b.variantCount} 个来源`);
        if (b.lastReadAt) bits.push(`读到第 ${(Number(b.lastChapter) || 0) + 1} 章`);
        meta.textContent = bits.join(' · ');
        item.append(title, meta);
        item.addEventListener('click', () => deps.openBook(b.id));
        frag.appendChild(item);
      }
    }

    if (hits.length) {
      const t = document.createElement('div');
      t.className = 'search-group-title';
      t.textContent = `正文（${hits.length}）`;
      frag.appendChild(t);
      for (const h of hits) {
        const item = document.createElement('div');
        item.className = 'search-hit';
        const src = document.createElement('div');
        src.className = 'search-hit-src';
        src.textContent = `《${h.bookTitle}》 · ${h.chapterTitle}`;
        src.title = src.textContent;
        const text = document.createElement('div');
        text.className = 'search-hit-text';
        highlightSnippet(text, h.snippet || '', q);
        item.append(src, text);
        item.addEventListener('click', () => deps.openBookAt(h.bookId, h.chapterIdx, q));
        frag.appendChild(item);
      }
    }
    box.replaceChildren(frag);
  }

  function scheduleSearch() {
    clearTimeout(timer);
    timer = setTimeout(runSearch, 260);
  }

  function init(d) {
    deps = { ...deps, ...d };
    const input = $('search-input');
    input.addEventListener('input', scheduleSearch);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        clearTimeout(timer);
        runSearch();
      }
    });
    $('search-scope').addEventListener('change', () => {
      if (input.value.trim()) runSearch();
    });
    $('search-close').addEventListener('click', () => deps.closePanel && deps.closePanel('search'));
    refreshScope();
  }

  function focus() {
    const input = $('search-input');
    input.focus();
    input.select();
  }

  window.SearchUI = { init, focus, onBookChanged, run: runSearch };
})();
