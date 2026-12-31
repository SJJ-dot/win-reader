/* 书源管理页面：导入、列表管理（增删改查/启用切换/筛选）、编辑脚本、单个书源测试页 */
(() => {
  'use strict';

  const invoke = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args);
  const $ = (id) => document.getElementById(id);

  let deps = {
    toast: () => {},
    refreshBsSummary: () => {},
    refreshShelf: () => {},
  };

  const el = {};
  let list = [];            // 书源元信息列表
  let editing = null;       // 正在编辑的书源（含 js），新建时为 null
  let testing = null;       // 正在测试的书源
  let busy = false;
  let runToken = 0;
  let currentTaskKey = '';
  const test = {
    searched: false,
    results: [],
    detail: null,
    chapters: [],
    activeBookUrl: '',
    activeChapterUrl: '',
    content: '',
    contentMeta: '',
  };

  const TEMPLATE = `# 书源脚本模板：实现以下三个函数即可完成搜索、详情与正文抓取
import requests
from bs4 import BeautifulSoup
from log import log

HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                  "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
}


def search(query):
    """搜索书籍：返回 [{"bookTitle": "", "bookAuthor": "", "bookUrl": ""}]"""
    return []


def getDetails(url):
    """书籍详情：返回 {"title": "", "author": "", "intro": "", "chapterList": [{"title": "", "url": ""}]}"""
    return {"title": "", "author": "", "intro": "", "chapterList": []}


def getChapterContent(url):
    """章节正文：返回纯文本"""
    return ""
`;

  function cacheEls() {
    el.modal = $('source-modal');
    el.count = $('src-count');
    el.viewList = $('src-view-list');
    el.viewEdit = $('src-view-edit');
    el.viewTest = $('src-view-test');
    el.btnImport = $('src-btn-import');
    el.importFile = $('src-import-file');
    el.btnPaste = $('src-btn-paste');
    el.btnNew = $('src-btn-new');
    el.filter = $('src-filter');
    el.list = $('src-list');
    el.empty = $('src-empty');
    el.close = $('src-close');
    // 编辑
    el.editBack = $('src-edit-back');
    el.editTitle = $('src-edit-title');
    el.editCancel = $('src-edit-cancel');
    el.editSave = $('src-edit-save');
    el.editSaveTest = $('src-edit-save-test');
    el.fEnable = $('src-f-enable');
    el.fName = $('src-f-name');
    el.fGroup = $('src-f-group');
    el.fWebsite = $('src-f-website');
    el.fDelay = $('src-f-delay');
    el.fComment = $('src-f-comment');
    el.fJs = $('src-f-js');
    // 测试
    el.testBack = $('src-test-back');
    el.testName = $('src-test-name');
    el.testTags = $('src-test-tags');
    el.testKeyword = $('src-test-keyword');
    el.testRun = $('src-test-run');
    el.testAbort = $('src-test-abort');
    el.testStatus = $('src-test-status');
    el.testSearchSec = $('src-test-search-sec');
    el.testSearchCount = $('src-test-search-count');
    el.testResults = $('src-test-results');
    el.testDetailSec = $('src-test-detail-sec');
    el.testDetailMeta = $('src-test-detail-meta');
    el.testDetail = $('src-test-detail');
    el.testContentSec = $('src-test-content-sec');
    el.testContentMeta = $('src-test-content-meta');
    el.testContent = $('src-test-content');
    // 粘贴
    el.pasteDialog = $('paste-dialog');
    el.pasteText = $('paste-text');
    el.pasteCancel = $('paste-cancel');
    el.pasteOk = $('paste-ok');
  }

  // ==================== 视图切换 ====================

  function setView(name) {
    el.viewList.hidden = name !== 'list';
    el.viewEdit.hidden = name !== 'edit';
    el.viewTest.hidden = name !== 'test';
  }

  async function open() {
    el.modal.hidden = false;
    setView('list');
    await refreshList();
  }

  function close() {
    if (busy) abortCurrent();
    el.modal.hidden = true;
    el.pasteDialog.hidden = true;
  }

  function isOpen() {
    return el.modal && !el.modal.hidden;
  }

  // ==================== 列表 ====================

  async function refreshList() {
    try {
      const data = await invoke('bs_list', {});
      list = Array.isArray(data) ? data : [];
    } catch (err) {
      deps.toast(`加载书源列表失败: ${err}`);
      list = [];
    }
    renderList();
  }

  function renderList() {
    const q = (el.filter.value || '').trim().toLowerCase();
    const enabledCount = list.filter((s) => s.enable).length;
    el.count.textContent = list.length ? `共 ${list.length} 个书源，已启用 ${enabledCount} 个` : '';
    const items = list.filter((s) => {
      if (!q) return true;
      return [s.name, s.group, s.website, s.comment].some((v) => (v || '').toLowerCase().includes(q));
    });

    if (!items.length) {
      el.list.replaceChildren();
      el.empty.hidden = false;
      el.empty.textContent = list.length
        ? `没有匹配「${el.filter.value.trim()}」的书源`
        : '暂无书源。可点击「导入书源」选择 JSON 文件，或「新建书源」手动编写脚本。';
      return;
    }
    el.empty.hidden = true;
    const frag = document.createDocumentFragment();
    for (const s of items) {
      const row = document.createElement('div');
      row.className = 'src-row';
      row.dataset.id = String(s.id);

      const enableWrap = document.createElement('label');
      enableWrap.className = 'src-enable';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = !!s.enable;
      cb.title = s.enable ? '点击停用' : '点击启用';
      cb.addEventListener('change', () => toggleSource(s, cb.checked));
      enableWrap.appendChild(cb);

      const main = document.createElement('div');
      main.className = 'src-main';
      const name = document.createElement('div');
      name.className = 'src-name' + (s.enable ? '' : ' disabled');
      name.textContent = s.name;
      const ver = document.createElement('span');
      ver.className = 'src-ver';
      ver.textContent = `v${s.version}`;
      name.appendChild(ver);
      const sub = document.createElement('div');
      sub.className = 'src-sub';
      const bits = [s.group || '未分组'];
      if (s.website) bits.push(s.website);
      bits.push(`脚本 ${s.jsLength} 字符`);
      if (s.comment) bits.push(s.comment);
      sub.textContent = bits.join(' · ');
      sub.title = sub.textContent;
      main.append(name, sub);

      const ops = document.createElement('div');
      ops.className = 'src-ops';
      for (const [act, label, cls] of [['test', '测试', 'mini-btn'], ['edit', '编辑', 'mini-btn'], ['del', '删除', 'mini-btn danger']]) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = cls;
        b.dataset.act = act;
        b.textContent = label;
        ops.appendChild(b);
      }

      row.append(enableWrap, main, ops);
      frag.appendChild(row);
    }
    el.list.replaceChildren(frag);
  }

  async function toggleSource(s, enable) {
    try {
      await invoke('bs_toggle', { id: s.id, enable });
      s.enable = enable;
      deps.refreshBsSummary();
    } catch (err) {
      deps.toast(`切换书源失败: ${err}`);
    }
    renderList();
  }

  async function removeSource(s) {
    if (!window.confirm(`确定删除书源「${s.name}」？`)) return;
    try {
      await invoke('bs_delete', { id: s.id });
      deps.toast(`已删除书源：${s.name}`);
      await refreshList();
      deps.refreshBsSummary();
    } catch (err) {
      deps.toast(`删除失败: ${err}`);
    }
  }

  // ==================== 导入 ====================

  function bytesToBase64(bytes) {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  async function importText(text) {
    if (!text || !String(text).trim()) {
      deps.toast('导入内容为空');
      return false;
    }
    try {
      const summary = await invoke('bs_import_json', { text });
      deps.toast(`书源导入完成：新增 ${summary.added}，更新 ${summary.updated}，当前共 ${summary.total} 个`);
      await refreshList();
      deps.refreshBsSummary();
      return true;
    } catch (err) {
      deps.toast(`书源导入失败: ${err}`);
      return false;
    }
  }

  async function onImportFileChange() {
    const file = el.importFile.files && el.importFile.files[0];
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let text;
      if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
        // 原始 gzip 文件：转 base64 交给后端解压
        text = bytesToBase64(bytes);
      } else {
        text = new TextDecoder('utf-8').decode(bytes);
      }
      await importText(text);
    } catch (err) {
      deps.toast(`读取书源文件失败: ${err}`);
    } finally {
      el.importFile.value = '';
    }
  }

  // ==================== 编辑 ====================

  async function openEdit(id) {
    let src = null;
    if (id) {
      try {
        src = await invoke('bs_get', { id });
      } catch (err) {
        deps.toast(`读取书源失败: ${err}`);
        return;
      }
    }
    editing = src;
    el.editTitle.textContent = src ? `编辑书源：${src.name}` : '新建书源';
    el.fName.value = src ? src.name : '';
    el.fGroup.value = src ? src.group || '' : '';
    el.fWebsite.value = src ? src.website || '' : '';
    el.fDelay.value = src ? src.requestDelay : -1;
    el.fComment.value = src ? src.comment || '' : '';
    el.fEnable.checked = src ? !!src.enable : true;
    el.fJs.value = src ? src.js || '' : TEMPLATE;
    setView('edit');
    el.fName.focus();
  }

  async function saveEdit() {
    const delayRaw = Number(el.fDelay.value);
    const payload = {
      id: editing ? editing.id : 0,
      name: el.fName.value.trim(),
      group: el.fGroup.value.trim(),
      website: el.fWebsite.value.trim(),
      comment: el.fComment.value.trim(),
      requestDelay: Number.isFinite(delayRaw) ? Math.round(delayRaw) : -1,
      enable: el.fEnable.checked,
      original: editing ? !!editing.original : false,
      version: editing ? editing.version : 1,
      js: el.fJs.value,
    };
    if (!payload.name) {
      deps.toast('请填写书源名称');
      el.fName.focus();
      return null;
    }
    if (!payload.js.trim()) {
      deps.toast('书源脚本不能为空');
      el.fJs.focus();
      return null;
    }
    try {
      const saved = await invoke('bs_save', { source: payload });
      editing = saved;
      return saved;
    } catch (err) {
      deps.toast(`保存失败: ${err}`);
      return null;
    }
  }

  // ==================== 单个书源测试页 ====================

  async function openTest(src) {
    testing = src;
    test.searched = false;
    test.results = [];
    test.detail = null;
    test.chapters = [];
    test.activeBookUrl = '';
    test.activeChapterUrl = '';
    test.content = '';
    test.contentMeta = '';
    setView('test');
    el.testName.textContent = src.name;
    el.testTags.textContent = `v${src.version} · ${src.group || '未分组'}${src.website ? ' · ' + src.website : ''}`;
    setStatus('输入关键词后点击「测试搜索」，会依次验证 search → getDetails → getChapterContent。', '');
    renderTest();
    el.testKeyword.focus();
  }

  function setStatus(text, type) {
    el.testStatus.textContent = text;
    el.testStatus.className = 'src-test-status small' + (type ? ` ${type}` : '');
  }

  function setBusy(b) {
    busy = b;
    el.testRun.disabled = b;
    el.testRun.textContent = b ? '测试中…' : '测试搜索';
    el.testAbort.hidden = !b;
  }

  function parseResult(raw) {
    if (typeof raw !== 'string') return raw;
    const text = raw.trim();
    if (!text) throw new Error('返回内容为空');
    try {
      return JSON.parse(text);
    } catch (e) {
      throw new Error(`返回值不是合法 JSON：${text.slice(0, 160)}`);
    }
  }

  function resetTestResult() {
    test.searched = false;
    test.results = [];
    test.detail = null;
    test.chapters = [];
    test.activeBookUrl = '';
    test.activeChapterUrl = '';
    test.content = '';
    test.contentMeta = '';
  }

  async function doSearch() {
    if (!testing || busy) return;
    const kw = el.testKeyword.value.trim();
    if (!kw) {
      deps.toast('请输入测试关键词');
      el.testKeyword.focus();
      return;
    }
    const token = ++runToken;
    resetTestResult();
    renderTest();
    setBusy(true);
    setStatus(`正在搜索「${kw}」…`, 'busy');
    const t0 = performance.now();
    currentTaskKey = `search:${testing.name}`;
    try {
      const raw = await invoke('bs_call', { params: { source: testing.name, func: 'search', param: kw } });
      if (token !== runToken) return;
      const ms = Math.round(performance.now() - t0);
      const results = parseResult(raw);
      if (!Array.isArray(results)) throw new Error('search 应返回数组（[{"bookTitle","bookAuthor","bookUrl"}]）');
      test.searched = true;
      test.results = results;
      const okCount = results.filter((r) => r && r.bookUrl).length;
      setStatus(`搜索完成：返回 ${results.length} 条（${okCount} 条带 bookUrl），用时 ${ms} ms${results.length ? '。点击结果继续验证 getDetails 与正文。' : ''}`, 'ok');
    } catch (err) {
      if (token !== runToken) return;
      test.searched = true;
      setStatus(`搜索失败（${Math.round(performance.now() - t0)} ms）：${err}`, 'err');
    } finally {
      if (token === runToken) setBusy(false);
    }
    renderTest();
  }

  async function loadDetails(book) {
    if (!testing || busy) return;
    const url = book.bookUrl;
    if (!url) {
      setStatus('该搜索结果缺少 bookUrl，无法加载详情', 'err');
      return;
    }
    const token = ++runToken;
    test.activeBookUrl = url;
    test.detail = null;
    test.chapters = [];
    test.activeChapterUrl = '';
    test.content = '';
    test.contentMeta = '';
    renderTest();
    setBusy(true);
    setStatus(`正在加载详情：${url}`, 'busy');
    const t0 = performance.now();
    currentTaskKey = `details:${url}`;
    try {
      const raw = await invoke('bs_call', { params: { source: testing.name, func: 'getDetails', param: url } });
      if (token !== runToken) return;
      const ms = Math.round(performance.now() - t0);
      const d = parseResult(raw);
      if (!d || typeof d !== 'object') throw new Error('getDetails 应返回对象');
      const chapters = Array.isArray(d.chapterList) ? d.chapterList : [];
      test.detail = {
        title: d.title || book.bookTitle || '（无标题）',
        author: d.author || book.bookAuthor || '',
        intro: d.intro || '',
        coverUrl: d.coverUrl || '',
        bookUrl: url,
      };
      test.chapters = chapters;
      setStatus(`详情加载成功：《${test.detail.title}》共 ${chapters.length} 章，用时 ${ms} ms${chapters.length ? '。点击章节验证 getChapterContent。' : '（章节列表为空）'}`, chapters.length ? 'ok' : 'err');
    } catch (err) {
      if (token !== runToken) return;
      setStatus(`详情加载失败（${Math.round(performance.now() - t0)} ms）：${err}`, 'err');
    } finally {
      if (token === runToken) setBusy(false);
    }
    renderTest();
  }

  async function loadContent(ch) {
    if (!testing || busy) return;
    const url = ch.url;
    if (!url) {
      setStatus('该章节缺少 url，无法加载正文', 'err');
      return;
    }
    const token = ++runToken;
    test.activeChapterUrl = url;
    test.content = '';
    test.contentMeta = `《${ch.title}》加载中…`;
    renderTest();
    setBusy(true);
    setStatus(`正在加载章节正文：${ch.title}`, 'busy');
    const t0 = performance.now();
    currentTaskKey = `content:${url}`;
    try {
      const raw = await invoke('bs_call', { params: { source: testing.name, func: 'getChapterContent', param: url } });
      if (token !== runToken) return;
      const text = typeof raw === 'string' ? raw : String(raw);
      test.content = text;
      test.contentMeta = `《${ch.title}》 · ${text.length} 字符 · ${Math.round(performance.now() - t0)} ms`;
      setStatus(`章节正文加载成功：${text.length} 字符，用时 ${Math.round(performance.now() - t0)} ms`, text.trim() ? 'ok' : 'err');
    } catch (err) {
      if (token !== runToken) return;
      test.content = '';
      test.contentMeta = `《${ch.title}》加载失败`;
      setStatus(`章节正文加载失败（${Math.round(performance.now() - t0)} ms）：${err}`, 'err');
    } finally {
      if (token === runToken) setBusy(false);
    }
    renderTest();
  }

  async function abortCurrent() {
    if (!busy) return;
    runToken++;
    const key = currentTaskKey;
    setBusy(false);
    try {
      await invoke('bs_abort', { key });
    } catch (e) { /* 忽略 */ }
    setStatus('已取消当前测试任务', '');
  }

  async function addToShelf() {
    if (!testing || !test.detail || busy) return;
    const payload = {
      sourceId: testing.id || 0,
      sourceName: testing.name,
      bookUrl: test.detail.bookUrl,
      title: test.detail.title,
      author: test.detail.author,
      intro: test.detail.intro,
      coverUrl: test.detail.coverUrl || '',
      chapters: test.chapters.map((c) => ({ title: c.title || '', url: c.url || '' })),
    };
    if (!payload.chapters.length) {
      deps.toast('章节列表为空，无法加入书架');
      return;
    }
    try {
      const meta = await invoke('shelf_add_online', { payload });
      deps.toast(`已加入书架：《${meta.title}》共 ${meta.chapterCount} 章`);
      deps.refreshShelf();
    } catch (err) {
      deps.toast(`加入书架失败: ${err}`);
    }
  }

  function renderTest() {
    // ① 搜索结果
    el.testSearchSec.hidden = !test.searched;
    el.testSearchCount.textContent = test.searched ? `（${test.results.length} 条）` : '';
    const resFrag = document.createDocumentFragment();
    test.results.forEach((r, i) => {
      const card = document.createElement('div');
      card.className = 'test-result' + (r.bookUrl && r.bookUrl === test.activeBookUrl ? ' active' : '');
      const title = document.createElement('div');
      title.className = 'test-result-title';
      title.textContent = `${i + 1}. ${(r && r.bookTitle) || '（无书名）'}`;
      const sub = document.createElement('div');
      sub.className = 'test-result-sub';
      const author = (r && r.bookAuthor) || '未知作者';
      sub.textContent = `${author} · ${(r && r.bookUrl) || '缺少 bookUrl'}`;
      card.append(title, sub);
      if (r && r.bookUrl) {
        card.title = '点击加载详情与章节';
        card.addEventListener('click', () => loadDetails(r));
      }
      resFrag.appendChild(card);
    });
    el.testResults.replaceChildren(resFrag);

    // ② 书籍详情
    el.testDetailSec.hidden = !test.detail;
    if (test.detail) {
      el.testDetailMeta.textContent = `（${test.chapters.length} 章）`;
      const frag = document.createDocumentFragment();
      const head = document.createElement('div');
      head.className = 'src-detail-head';
      const info = document.createElement('div');
      info.className = 'src-detail-info';
      const t = document.createElement('div');
      t.className = 'src-detail-title';
      t.textContent = test.detail.title;
      const a = document.createElement('div');
      a.className = 'src-detail-author';
      a.textContent = `${test.detail.author || '未知作者'} · ${test.chapters.length} 章`;
      info.append(t, a);
      const add = document.createElement('button');
      add.type = 'button';
      add.className = 'primary-btn';
      add.textContent = '加入书架';
      add.disabled = !test.chapters.length;
      add.addEventListener('click', addToShelf);
      head.append(info, add);
      frag.appendChild(head);
      if (test.detail.intro) {
        const intro = document.createElement('p');
        intro.className = 'src-detail-intro';
        intro.textContent = test.detail.intro;
        frag.appendChild(intro);
      }
      if (test.chapters.length) {
        const listBox = document.createElement('div');
        listBox.className = 'test-chapter-list';
        const limit = Math.min(test.chapters.length, 200);
        for (let i = 0; i < limit; i++) {
          const ch = test.chapters[i] || {};
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'test-chapter' + (ch.url && ch.url === test.activeChapterUrl ? ' active' : '');
          btn.dataset.idx = String(i);
          const idx = document.createElement('span');
          idx.className = 'tc-idx';
          idx.textContent = String(i + 1);
          const name = document.createElement('span');
          name.className = 'tc-title';
          name.textContent = ch.title || '（无标题）';
          btn.append(idx, name);
          btn.title = ch.url || '';
          btn.addEventListener('click', () => loadContent(ch));
          listBox.appendChild(btn);
        }
        if (test.chapters.length > limit) {
          const more = document.createElement('div');
          more.className = 'muted small';
          more.style.padding = '6px 4px';
          more.textContent = `仅列出前 ${limit} 章，共 ${test.chapters.length} 章`;
          listBox.appendChild(more);
        }
        frag.appendChild(listBox);
      }
      el.testDetail.replaceChildren(frag);
    } else {
      el.testDetail.replaceChildren();
    }

    // ③ 章节正文
    el.testContentSec.hidden = !test.activeChapterUrl;
    el.testContentMeta.textContent = test.contentMeta || '';
    el.testContent.textContent = test.activeChapterUrl ? (test.content || '加载中…') : '';
  }

  // ==================== 事件绑定 ====================

  function bindEvents() {
    el.close.addEventListener('click', close);
    el.btnImport.addEventListener('click', () => el.importFile.click());
    el.importFile.addEventListener('change', onImportFileChange);
    el.filter.addEventListener('input', renderList);

    el.btnNew.addEventListener('click', () => openEdit(null));

    el.btnPaste.addEventListener('click', () => {
      el.pasteText.value = '';
      el.pasteDialog.hidden = false;
      el.pasteText.focus();
    });
    el.pasteCancel.addEventListener('click', () => { el.pasteDialog.hidden = true; });
    el.pasteOk.addEventListener('click', async () => {
      const text = el.pasteText.value;
      if (!text.trim()) {
        deps.toast('请先粘贴书源 JSON');
        return;
      }
      el.pasteDialog.hidden = true;
      await importText(text);
    });

    el.list.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-act]');
      if (!btn) return;
      const row = btn.closest('.src-row');
      if (!row) return;
      const s = list.find((x) => x.id === Number(row.dataset.id));
      if (!s) return;
      const act = btn.dataset.act;
      if (act === 'edit') openEdit(s.id);
      else if (act === 'test') openTest(s);
      else if (act === 'del') removeSource(s);
    });

    el.editBack.addEventListener('click', async () => { setView('list'); await refreshList(); });
    el.editCancel.addEventListener('click', async () => { setView('list'); await refreshList(); });
    el.editSave.addEventListener('click', async () => {
      const saved = await saveEdit();
      if (!saved) return;
      deps.toast(`书源「${saved.name}」已保存（v${saved.version}）`);
      await refreshList();
      deps.refreshBsSummary();
      setView('list');
    });
    el.editSaveTest.addEventListener('click', async () => {
      const saved = await saveEdit();
      if (!saved) return;
      deps.toast(`书源「${saved.name}」已保存（v${saved.version}），开始测试`);
      await refreshList();
      deps.refreshBsSummary();
      await openTest(saved);
    });

    el.testBack.addEventListener('click', async () => {
      if (busy) await abortCurrent();
      setView('list');
      await refreshList();
    });
    el.testRun.addEventListener('click', doSearch);
    el.testAbort.addEventListener('click', abortCurrent);
    el.testKeyword.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        doSearch();
      }
    });
  }

  function init(d) {
    deps = { ...deps, ...d };
    cacheEls();
    bindEvents();
  }

  window.SourceUI = { init, open, close, isOpen };
})();
