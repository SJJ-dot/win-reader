(() => {
  'use strict';

  const invoke = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args);

  const PRESETS = {
    dark:  { label: '深色', bg: '#1e1e1e', fg: '#d4d4d4', toolbarBg: '#252526', accent: '#007acc', muted: '#858585' },
    light: { label: '浅色', bg: '#ffffff', fg: '#24292f', toolbarBg: '#f3f4f6', accent: '#0969da', muted: '#57606a' },
    green: { label: '护眼', bg: '#f1f6e9', fg: '#2e3b2e', toolbarBg: '#e4ecd8', accent: '#3f7d3f', muted: '#6b7d6b' },
    warm:  { label: '暖夜', bg: '#26221c', fg: '#dccdb8', toolbarBg: '#312b23', accent: '#c98a4b', muted: '#9a8a74' },
  };

  const FONT_STACKS = {
    '': 'system-ui, "Microsoft YaHei", "PingFang SC", "Segoe UI", sans-serif',
    yahei: '"Microsoft YaHei", "微软雅黑", sans-serif',
    song: 'SimSun, "宋体", "NSimSun", serif',
    hei: '"SimHei", "黑体", sans-serif',
    mono: 'Consolas, "Courier New", monospace',
  };

  const FONT_LABELS = {
    '': '系统默认',
    yahei: '微软雅黑',
    song: '宋体',
    hei: '黑体',
    mono: '等宽字体',
  };

  const $ = (id) => document.getElementById(id);

  const el = {
    btnShelf: $('btn-shelf'), btnNetSearch: $('btn-netsearch'), btnSearch: $('btn-search'),
    btnToc: $('btn-toc'), btnOpen: $('btn-open'), btnFontDec: $('btn-font-dec'),
    btnFontInc: $('btn-font-inc'), btnPrev: $('btn-prev'), btnNext: $('btn-next'),
    btnMode: $('btn-mode'), btnTheme: $('btn-theme'),
    tocPanel: $('toc-panel'), tocCount: $('toc-count'), tocFilter: $('toc-filter'), tocList: $('toc-list'),
    btnTocClose: $('btn-toc-close'),
    shelfPanel: $('shelf-panel'), searchPanel: $('search-panel'), netSearchPanel: $('netsearch-panel'),
    reader: $('reader'), emptyState: $('empty-state'), btnEmptyOpen: $('btn-empty-open'),
    chapter: $('chapter'), chapterTitle: $('chapter-title'), chapterBody: $('chapter-body'),
    btnBottomPrev: $('btn-bottom-prev'), btnBottomNext: $('btn-bottom-next'),
    settingsPanel: $('settings-panel'), btnSettingsClose: $('btn-settings-close'),
    bsSummary: $('bs-summary'), btnBsManage: $('btn-bs-manage'),
    presetList: $('preset-list'), colorBg: $('color-bg'), colorFg: $('color-fg'),
    colorToolbar: $('color-toolbar'), colorAccent: $('color-accent'), colorMuted: $('color-muted'),
    rangeFont: $('range-font'), valFont: $('val-font'), rangeLine: $('range-line'), valLine: $('val-line'),
    rangeGap: $('range-gap'), valGap: $('val-gap'), rangeSpacing: $('range-spacing'), valSpacing: $('val-spacing'), rangeWidth: $('range-width'), valWidth: $('val-width'),
    rangePad: $('range-pad'), valPad: $('val-pad'),
    selectFont: $('select-font'), btnReset: $('btn-reset'),
    progressFill: $('progress-fill'),
    toast: $('toast'), dropMask: $('drop-mask'),
    btnMin: $('btn-min'), btnMax: $('btn-max'), btnClose: $('btn-close'),
    configPath: $('config-path'), btnConfigDir: $('btn-config-dir'), btnConfigReset: $('btn-config-reset'),
    valVersion: $('val-version'), btnCheckUpdate: $('btn-check-update'),
    btnOpenRelease: $('btn-open-release'), updateStatus: $('update-status'),
    updateDialog: $('update-dialog'), updateText: $('update-text'),
    updateProgressRow: $('update-progress-row'), btnUpdateDownload: $('btn-update-download'),
    btnUpdateLater: $('btn-update-later'), btnOpenRepo: $('btn-open-repo'),
    updateNotes: $('update-notes'),
    vscrollbar: $('vscrollbar'), vscrollThumb: $('vscroll-thumb'),
  };

  function defaultConfig() {
    return {
      theme: { mode: 'dark', ...PRESETS.dark },
      fontSize: 20,
      lineHeight: 1.8,
      paragraphGap: 12,
      letterSpacing: 0.02,
      maxWidth: 860,
      pagePadding: 8,
      fontFamily: '',
      lastBookId: null,
    };
  }

  const state = {
    config: defaultConfig(),
    book: null,          // 当前书籍元信息（来自 SQLite）
    chapters: [],        // [{ idx, title }]
    chapterIndex: 0,
    chapterSeq: 0,
    tocItems: [],
    configTimer: null,
    progressTimer: null,
    toastTimer: null,
    statusRaf: 0,
  };

  function showToast(message) {
    el.toast.textContent = message;
    el.toast.hidden = false;
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => { el.toast.hidden = true; }, 3600);
  }

  function normalizeConfig(raw) {
    const base = defaultConfig();
    if (!raw || typeof raw !== 'object') return base;
    const themeRaw = raw.theme && typeof raw.theme === 'object' ? raw.theme : {};
    const fallback = PRESETS[themeRaw.mode] || PRESETS.dark;
    const color = (v, def) => /^#[0-9a-fA-F]{6}$/.test(v || '') ? v : def;
    const num = (v, def, min, max) => {
      const n = Number(v);
      return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
    };
    const lastBookId = Number.isFinite(Number(raw.lastBookId)) && Number(raw.lastBookId) > 0 ? Number(raw.lastBookId) : null;
    return {
      theme: {
        mode: themeRaw.mode || 'dark',
        bg: color(themeRaw.bg, fallback.bg),
        fg: color(themeRaw.fg, fallback.fg),
        toolbarBg: color(themeRaw.toolbarBg, fallback.toolbarBg),
        accent: color(themeRaw.accent, fallback.accent),
        muted: color(themeRaw.muted, fallback.muted),
      },
      fontSize: Math.round(num(raw.fontSize, 20, 12, 48)),
      lineHeight: num(raw.lineHeight, 1.8, 1.2, 2.6),
      paragraphGap: Math.round(num(raw.paragraphGap, 12, 0, 40)),
      letterSpacing: num(raw.letterSpacing, 0.02, -0.05, 0.5),
      maxWidth: Math.round(num(raw.maxWidth, 860, 480, 1400)),
      pagePadding: Math.round(num(raw.pagePadding, 8, 0, 48)),
      fontFamily: Object.prototype.hasOwnProperty.call(FONT_STACKS, raw.fontFamily) ? raw.fontFamily : '',
      lastBookId,
    };
  }

  function luminance(hex) {
    const r = parseInt(hex.slice(1, 3), 16) / 255;
    const g = parseInt(hex.slice(3, 5), 16) / 255;
    const b = parseInt(hex.slice(5, 7), 16) / 255;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  function scheduleConfigSave() {
    clearTimeout(state.configTimer);
    state.configTimer = setTimeout(() => {
      invoke('save_config', { config: state.config }).catch((err) => showToast(`保存配置失败: ${err}`));
    }, 250);
  }

  function scheduleProgressSave() {
    if (!state.book) return;
    const bookId = state.book.id;
    clearTimeout(state.progressTimer);
    state.progressTimer = setTimeout(() => {
      if (!state.book || state.book.id !== bookId) return;
      invoke('shelf_save_progress', {
        bookId,
        chapter: state.chapterIndex,
        scrollTop: Math.max(0, Math.round(el.reader.scrollTop)),
      }).then(() => {
        // 书架面板正打开时同步刷新阅读进度显示
        if (window.ShelfUI && el.shelfPanel && !el.shelfPanel.hidden) window.ShelfUI.refresh();
      }).catch(() => {});
    }, 500);
  }

  function applyConfig() {
    const cfg = state.config;
    const t = cfg.theme;
    const root = document.documentElement.style;
    root.setProperty('--bg', t.bg);
    root.setProperty('--fg', t.fg);
    root.setProperty('--toolbar-bg', t.toolbarBg);
    root.setProperty('--accent', t.accent);
    root.setProperty('--muted', t.muted);
    root.setProperty('--font-size', `${cfg.fontSize}px`);
    root.setProperty('--line-height', String(cfg.lineHeight));
    root.setProperty('--paragraph-gap', `${cfg.paragraphGap}px`);
    root.setProperty('--letter-spacing', `${cfg.letterSpacing.toFixed(2)}em`);
    root.setProperty('--max-width', `${cfg.maxWidth}px`);
    root.setProperty('--page-padding', `${cfg.pagePadding}px`);
    root.setProperty('--font-family', FONT_STACKS[cfg.fontFamily] || FONT_STACKS['']);
    document.body.dataset.theme = t.mode;

    el.colorBg.value = t.bg;
    el.colorFg.value = t.fg;
    el.colorToolbar.value = t.toolbarBg;
    el.colorAccent.value = t.accent;
    el.colorMuted.value = t.muted;

    el.rangeFont.value = cfg.fontSize;
    el.valFont.textContent = `${cfg.fontSize} px`;
    el.rangeLine.value = cfg.lineHeight;
    el.valLine.textContent = Number(cfg.lineHeight).toFixed(1);
    el.rangeGap.value = cfg.paragraphGap;
    el.valGap.textContent = `${cfg.paragraphGap} px`;
    el.rangeSpacing.value = cfg.letterSpacing;
    el.valSpacing.textContent = `${cfg.letterSpacing.toFixed(2)} em`;
    el.rangeWidth.value = cfg.maxWidth;
    el.valWidth.textContent = `${cfg.maxWidth} px`;
    el.rangePad.value = cfg.pagePadding;
    el.valPad.textContent = `${cfg.pagePadding} px`;
    el.selectFont.value = cfg.fontFamily;

    el.btnMode.textContent = luminance(t.bg) > 0.5 ? '☀' : '☾';
    for (const btn of el.presetList.querySelectorAll('.preset-btn')) {
      btn.classList.toggle('active', btn.dataset.mode === t.mode);
    }
  }

  function changeFontSize(delta) {
    const next = Math.min(48, Math.max(12, state.config.fontSize + delta));
    if (next === state.config.fontSize) return;
    state.config.fontSize = next;
    applyConfig();
    scheduleConfigSave();
    updateStatus();
  }

  // ==================== 目录 ====================

  function renderToc() {
    const frag = document.createDocumentFragment();
    state.tocItems = [];
    state.chapters.forEach((ch, i) => {
      const btn = document.createElement('button');
      btn.className = 'toc-item';
      btn.type = 'button';
      btn.dataset.index = String(i);
      const num = document.createElement('span');
      num.className = 'toc-num';
      num.textContent = String(i + 1);
      const title = document.createElement('span');
      title.className = 'toc-title';
      title.textContent = ch.title;
      btn.append(num, title);
      frag.appendChild(btn);
      state.tocItems.push(btn);
    });
    el.tocList.replaceChildren(frag);
    el.tocCount.textContent = `${state.chapters.length} 章`;
    filterToc();
  }

  function filterToc() {
    const q = el.tocFilter.value.trim().toLowerCase();
    state.tocItems.forEach((btn, i) => {
      const title = state.chapters[i].title.toLowerCase();
      btn.hidden = q !== '' && !title.includes(q) && !String(i + 1).includes(q);
    });
  }

  function updateStatus() {
    if (!state.book || !state.chapters.length) {
      el.progressFill.style.width = '0%';
      return;
    }
    const total = state.chapters.length;
    const maxScroll = Math.max(1, el.reader.scrollHeight - el.reader.clientHeight);
    const ratio = Math.min(1, Math.max(0, el.reader.scrollTop / maxScroll));
    const percent = total ? ((state.chapterIndex + ratio) / total) * 100 : 0;
    el.progressFill.style.width = `${percent}%`;
    const chTitle = state.chapters[state.chapterIndex] ? state.chapters[state.chapterIndex].title : '';
    document.title = `${state.book.title} - ${chTitle} - WReader`;
  }

  // 覆盖式滚动条：不占内容宽度，滚动时短暂显示
  function updateVScroll() {
    const r = el.reader;
    if (r.scrollHeight <= r.clientHeight + 1) {
      el.vscrollbar.classList.remove('show');
      return;
    }
    const trackH = r.clientHeight;
    const thumbH = Math.max(28, Math.round(trackH * r.clientHeight / r.scrollHeight));
    const ratio = r.scrollTop / (r.scrollHeight - r.clientHeight);
    el.vscrollThumb.style.height = `${thumbH}px`;
    el.vscrollThumb.style.top = `${Math.round(ratio * (trackH - thumbH))}px`;
    el.vscrollbar.classList.add('show');
  }

  // ==================== 阅读：章节内容按需从 SQLite 读取 ====================

  function cleanOnlineText(s) {
    return String(s || '')
      .replace(/\r\n?/g, '\n')
      .replace(/<\s*br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|h[1-6]|li|tr)>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&emsp;/gi, '\u3000')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'");
  }

  function renderChapterBody(content, isError) {
    let text = String(content || '');
    if (state.book && state.book.sourceType === 'online' && !isError) text = cleanOnlineText(text);
    const frag = document.createDocumentFragment();
    for (const line of text.split('\n')) {
      const trimmed = line.trimEnd();
      if (!trimmed.trim()) continue;
      const p = document.createElement('p');
      p.textContent = trimmed;
      if (isError) p.className = 'chapter-error';
      frag.appendChild(p);
    }
    if (!frag.childNodes.length && !isError) {
      const p = document.createElement('p');
      p.className = 'muted';
      p.textContent = '（本章暂无内容）';
      frag.appendChild(p);
    }
    el.chapterBody.replaceChildren(frag);
  }

  function highlightKeyword(keyword) {
    const kw = String(keyword || '').trim();
    if (!kw) return;
    const lower = kw.toLowerCase();
    const ps = el.chapterBody.querySelectorAll('p');
    for (const p of ps) {
      const text = p.textContent;
      const idx = text.toLowerCase().indexOf(lower);
      if (idx < 0) continue;
      p.textContent = '';
      const mark = document.createElement('mark');
      mark.className = 'search-hit';
      mark.textContent = text.slice(idx, idx + kw.length);
      p.append(
        document.createTextNode(text.slice(0, idx)),
        mark,
        document.createTextNode(text.slice(idx + kw.length)),
      );
      requestAnimationFrame(() => mark.scrollIntoView({ block: 'center' }));
      break;
    }
  }

  async function showChapter(index, scrollTop = 0, scrollToc = false, keyword = '') {
    if (!state.book) return;
    const total = state.chapters.length;
    if (!total) return;
    const target = Math.min(total - 1, Math.max(0, index));
    const seq = ++state.chapterSeq;
    const bookId = state.book.id;
    let ch = null;
    let error = null;
    try {
      ch = await invoke('shelf_get_chapter', { bookId, idx: target });
    } catch (err) {
      error = err;
    }
    if (seq !== state.chapterSeq) return;
    if (!state.book || state.book.id !== bookId) return;

    state.chapterIndex = target;
    const fallbackTitle = (state.chapters[target] && state.chapters[target].title) || '';
    el.chapterTitle.textContent = (ch && ch.title) || fallbackTitle;
    if (error) {
      renderChapterBody(`章节加载失败：${error}`, true);
    } else {
      renderChapterBody(ch ? ch.content : '', false);
    }
    el.reader.scrollTop = scrollTop;
    requestAnimationFrame(updateVScroll);

    state.tocItems.forEach((btn, i) => btn.classList.toggle('active', i === state.chapterIndex));
    if (scrollToc) {
      const active = state.tocItems[state.chapterIndex];
      if (active && !active.hidden && el.tocPanel.hidden === false) {
        active.scrollIntoView({ block: 'nearest' });
      }
    }
    el.btnPrev.disabled = state.chapterIndex === 0;
    el.btnNext.disabled = state.chapterIndex === total - 1;
    el.btnBottomPrev.disabled = el.btnPrev.disabled;
    el.btnBottomNext.disabled = el.btnNext.disabled;
    updateStatus();
    scheduleProgressSave();
    if (keyword && !error) highlightKeyword(keyword);
  }

  function openBookDetail(detail, opts = {}) {
    const book = detail.book;
    const chapters = Array.isArray(detail.chapters) ? detail.chapters : [];
    state.book = book;
    state.chapters = chapters;
    state.config.lastBookId = book.id;
    scheduleConfigSave();
    renderToc();
    el.emptyState.hidden = true;
    el.chapter.hidden = false;
    if (window.SearchUI) window.SearchUI.onBookChanged(book);
    if (window.ShelfUI) window.ShelfUI.render();
    const ch = opts.chapter != null ? opts.chapter : (Number(book.lastChapter) || 0);
    const scrollTop = opts.scrollTop != null
      ? opts.scrollTop
      : (opts.chapter != null ? 0 : (Number(book.lastScroll) || 0));
    showChapter(ch, scrollTop, true, opts.keyword || '');
  }

  async function openBookById(id, opts = {}) {
    try {
      // 打开任意版本的书 → 它成为该书名聚合组的「在读书源」
      await invoke('shelf_activate_book', { id });
    } catch (err) {
      showToast(`打开书籍失败: ${err}`);
      return false;
    }
    try {
      const detail = await invoke('shelf_get_book', { id });
      openBookDetail(detail, opts);
      if (window.ShelfUI) window.ShelfUI.refresh();
      return true;
    } catch (err) {
      showToast(`打开书籍失败: ${err}`);
      return false;
    }
  }

  // ==================== 导入本地 TXT 到书架 ====================

  async function importTxtPath(path, openAfter = true) {
    showToast('正在导入 TXT 并解析章节，请稍候…');
    try {
      const meta = await invoke('import_txt_path', { path });
      if (window.ShelfUI) await window.ShelfUI.refresh();
      showToast(`已导入《${meta.title}》：共 ${meta.chapterCount} 章`);
      if (openAfter) await openBookById(meta.id);
      return meta;
    } catch (err) {
      showToast(`导入失败: ${err}`);
      return null;
    }
  }

  async function importTxtDialog() {
    try {
      const path = await invoke('pick_txt_file');
      if (path) await importTxtPath(path, true);
    } catch (err) {
      showToast(`选择文件失败: ${err}`);
    }
  }

  function decodeDroppedFileBytes(bytes) {
    let content;
    let encoding;
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
      content = new TextDecoder('utf-8').decode(bytes.subarray(3));
      encoding = 'UTF-8 BOM';
    } else if (bytes[0] === 0xff && bytes[1] === 0xfe) {
      content = new TextDecoder('utf-16le').decode(bytes.subarray(2));
      encoding = 'UTF-16LE';
    } else if (bytes[0] === 0xfe && bytes[1] === 0xff) {
      content = new TextDecoder('utf-16be').decode(bytes.subarray(2));
      encoding = 'UTF-16BE';
    } else {
      try {
        content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        encoding = 'UTF-8';
      } catch (e) {
        content = new TextDecoder('gb18030').decode(bytes);
        encoding = 'GB18030/GBK';
      }
    }
    return { content, encoding };
  }

  async function importDroppedTxt(file) {
    try {
      const buf = await file.arrayBuffer();
      const { content, encoding } = decodeDroppedFileBytes(new Uint8Array(buf));
      showToast('正在导入 TXT 并解析章节，请稍候…');
      const meta = await invoke('import_txt_content', {
        title: file.name.replace(/\.txt$/i, ''),
        content: content.replace(/\r\n?/g, '\n'),
        encoding,
        size: file.size,
      });
      if (window.ShelfUI) await window.ShelfUI.refresh();
      showToast(`已导入《${meta.title}》：共 ${meta.chapterCount} 章`);
      await openBookById(meta.id);
    } catch (err) {
      showToast(`读取拖放文件失败: ${err}`);
    }
  }

  // ==================== 左侧面板（目录 / 书架 / 本地搜索 / 网络搜索） ====================

  function closeLeftPanel(name) {
    const panels = { toc: el.tocPanel, shelf: el.shelfPanel, search: el.searchPanel, netsearch: el.netSearchPanel };
    const btns = { toc: el.btnToc, shelf: el.btnShelf, search: el.btnSearch, netsearch: el.btnNetSearch };
    if (panels[name]) panels[name].hidden = true;
    if (btns[name]) btns[name].classList.remove('active');
  }

  function toggleLeftPanel(name) {
    const panels = { toc: el.tocPanel, shelf: el.shelfPanel, search: el.searchPanel, netsearch: el.netSearchPanel };
    const btns = { toc: el.btnToc, shelf: el.btnShelf, search: el.btnSearch, netsearch: el.btnNetSearch };
    const target = panels[name];
    if (!target) return;
    const willOpen = target.hidden;
    for (const k of Object.keys(panels)) {
      panels[k].hidden = true;
      btns[k].classList.remove('active');
    }
    if (!willOpen) return;
    target.hidden = false;
    btns[name].classList.add('active');
    if (name === 'toc') {
      const active = state.tocItems[state.chapterIndex];
      if (active) active.scrollIntoView({ block: 'nearest' });
    } else if (name === 'shelf') {
      if (window.ShelfUI) window.ShelfUI.refresh();
    } else if (name === 'search') {
      if (window.SearchUI) window.SearchUI.focus();
    } else if (name === 'netsearch') {
      if (window.NetSearchUI) window.NetSearchUI.focus();
    }
  }

  // ==================== 设置面板 ====================

  function buildSettingsUi() {
    for (const [mode, preset] of Object.entries(PRESETS)) {
      const btn = document.createElement('button');
      btn.className = 'preset-btn';
      btn.type = 'button';
      btn.dataset.mode = mode;
      const swatch = document.createElement('span');
      swatch.className = 'preset-swatch';
      swatch.style.background = preset.bg;
      swatch.style.borderColor = preset.accent;
      const label = document.createElement('span');
      label.textContent = preset.label;
      btn.append(swatch, label);
      btn.addEventListener('click', () => {
        state.config.theme = { mode, ...preset };
        applyConfig();
        scheduleConfigSave();
      });
      el.presetList.appendChild(btn);
    }
    for (const [key, label] of Object.entries(FONT_LABELS)) {
      const opt = document.createElement('option');
      opt.value = key;
      opt.textContent = label;
      el.selectFont.appendChild(opt);
    }
  }

  function updateCustomColor(key, value) {
    state.config.theme = {
      ...state.config.theme,
      mode: 'custom',
      [key]: value,
    };
    applyConfig();
    scheduleConfigSave();
  }

  function syncMaxButton(maximized) {
    el.btnMax.textContent = maximized ? '❐' : '□';
    el.btnMax.title = maximized ? '还原' : '最大化';
    el.btnMax.setAttribute('aria-label', maximized ? '还原' : '最大化');
  }
  window.__syncMaxButton = syncMaxButton;

  async function refreshBsSummary() {
    try {
      const list = await invoke('bs_list', {});
      const total = Array.isArray(list) ? list.length : 0;
      const enabled = Array.isArray(list) ? list.filter((s) => s.enable).length : 0;
      el.bsSummary.textContent = total ? `已导入 ${total} 个书源，已启用 ${enabled} 个` : '暂无书源，点击下方按钮导入或新建';
    } catch (err) {
      el.bsSummary.textContent = `读取书源失败: ${err}`;
    }
  }

  function bindEvents() {
    const winCmd = (cmd) => invoke(`plugin:window|${cmd}`, { label: 'main' }).catch(() => {});
    el.btnMin.addEventListener('click', () => winCmd('minimize'));
    el.btnMax.addEventListener('click', async () => {
      await winCmd('toggle_maximize');
      const maximized = await invoke('plugin:window|is_maximized', { label: 'main' }).catch(() => false);
      syncMaxButton(maximized);
    });
    el.btnClose.addEventListener('click', () => winCmd('close'));
    invoke('plugin:window|is_maximized', { label: 'main' }).then(syncMaxButton).catch(() => {});

    el.btnOpen.addEventListener('click', importTxtDialog);
    el.btnEmptyOpen.addEventListener('click', importTxtDialog);
    el.btnShelf.addEventListener('click', () => toggleLeftPanel('shelf'));
    el.btnNetSearch.addEventListener('click', () => toggleLeftPanel('netsearch'));
    el.btnSearch.addEventListener('click', () => toggleLeftPanel('search'));
    el.btnToc.addEventListener('click', () => toggleLeftPanel('toc'));
    el.btnTocClose.addEventListener('click', () => closeLeftPanel('toc'));
    el.btnTheme.addEventListener('click', () => {
      el.settingsPanel.hidden = !el.settingsPanel.hidden;
      el.btnTheme.classList.toggle('active', !el.settingsPanel.hidden);
      if (!el.settingsPanel.hidden) refreshBsSummary();
    });
    el.btnSettingsClose.addEventListener('click', () => {
      el.settingsPanel.hidden = true;
      el.btnTheme.classList.remove('active');
    });
    el.btnBsManage.addEventListener('click', () => {
      if (window.SourceUI) window.SourceUI.open();
    });

    el.btnFontDec.addEventListener('click', () => changeFontSize(-2));
    el.btnFontInc.addEventListener('click', () => changeFontSize(2));
    el.btnPrev.addEventListener('click', () => showChapter(state.chapterIndex - 1, 0, true));
    el.btnNext.addEventListener('click', () => showChapter(state.chapterIndex + 1, 0, true));
    el.btnBottomPrev.addEventListener('click', () => { showChapter(state.chapterIndex - 1, 0, true); el.reader.scrollTo({ top: 0 }); });
    el.btnBottomNext.addEventListener('click', () => { showChapter(state.chapterIndex + 1, 0, true); el.reader.scrollTo({ top: 0 }); });

    el.btnMode.addEventListener('click', () => {
      const mode = luminance(state.config.theme.bg) > 0.5 ? 'dark' : 'light';
      state.config.theme = { mode, ...PRESETS[mode] };
      applyConfig();
      scheduleConfigSave();
    });

    el.tocFilter.addEventListener('input', filterToc);
    el.tocList.addEventListener('click', (e) => {
      const btn = e.target.closest('.toc-item');
      if (btn) showChapter(Number(btn.dataset.index), 0, false);
    });

    el.colorBg.addEventListener('input', () => updateCustomColor('bg', el.colorBg.value));
    el.colorFg.addEventListener('input', () => updateCustomColor('fg', el.colorFg.value));
    el.colorToolbar.addEventListener('input', () => updateCustomColor('toolbarBg', el.colorToolbar.value));
    el.colorAccent.addEventListener('input', () => updateCustomColor('accent', el.colorAccent.value));
    el.colorMuted.addEventListener('input', () => updateCustomColor('muted', el.colorMuted.value));

    el.rangeFont.addEventListener('input', () => { state.config.fontSize = Number(el.rangeFont.value); applyConfig(); scheduleConfigSave(); updateStatus(); });
    el.rangeLine.addEventListener('input', () => { state.config.lineHeight = Number(el.rangeLine.value); applyConfig(); scheduleConfigSave(); });
    el.rangeGap.addEventListener('input', () => { state.config.paragraphGap = Number(el.rangeGap.value); applyConfig(); scheduleConfigSave(); });
    el.rangeSpacing.addEventListener('input', () => { state.config.letterSpacing = Number(el.rangeSpacing.value); applyConfig(); scheduleConfigSave(); });
    el.rangeWidth.addEventListener('input', () => { state.config.maxWidth = Number(el.rangeWidth.value); applyConfig(); scheduleConfigSave(); });
    el.rangePad.addEventListener('input', () => { state.config.pagePadding = Number(el.rangePad.value); applyConfig(); scheduleConfigSave(); });
    el.selectFont.addEventListener('change', () => { state.config.fontFamily = el.selectFont.value; applyConfig(); scheduleConfigSave(); });

    el.btnReset.addEventListener('click', () => {
      const lastBookId = state.config.lastBookId;
      state.config = { ...defaultConfig(), lastBookId };
      applyConfig();
      scheduleConfigSave();
      showToast('已恢复默认主题与排版');
    });

    el.btnConfigDir.addEventListener('click', async () => {
      try {
        const dir = await invoke('pick_config_dir');
        if (!dir) return;
        const path = await invoke('set_config_location', { dir });
        el.configPath.textContent = path;
        showToast('数据保存位置已更改');
      } catch (err) {
        showToast(`更改保存位置失败: ${err}`);
      }
    });
    el.btnConfigReset.addEventListener('click', async () => {
      try {
        const path = await invoke('set_config_location', { dir: null });
        el.configPath.textContent = path;
        showToast('已恢复默认保存位置');
      } catch (err) {
        showToast(`恢复默认位置失败: ${err}`);
      }
    });

    let updateInfo = null;
    function showUpdateDialog() {
      el.updateText.textContent = `新版本 v${updateInfo.latest} 可用（当前 v${updateInfo.current}），是否立即下载升级？`;
      const notes = (updateInfo.body || '').replace(/\r/g, '').trim();
      el.updateNotes.hidden = notes === '';
      el.updateNotes.textContent = notes.length > 220 ? `${notes.slice(0, 220)}…` : notes;
      el.updateProgressRow.hidden = true;
      el.btnUpdateDownload.hidden = false;
      el.btnUpdateDownload.disabled = false;
      el.updateDialog.hidden = false;
    }

    function pollDownload() {
      setTimeout(async () => {
        try {
          const st = await invoke('update_status');
          if (st.error) {
            el.updateProgressRow.textContent = `下载失败: ${st.error}`;
            el.btnUpdateDownload.hidden = false;
            return;
          }
          const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;
          if (st.running) {
            const pct = st.total ? Math.round((st.done * 100) / st.total) : 0;
            el.updateProgressRow.textContent = st.total
              ? `下载中 ${pct}%（${mb(st.done)} / ${mb(st.total)}）`
              : `已下载 ${mb(st.done)}`;
            pollDownload();
            return;
          }
          if (st.finished) {
            el.updateProgressRow.textContent = '下载完成，正在升级…';
            try {
              await invoke('apply_update');
            } catch (err) {
              el.updateProgressRow.textContent = `升级失败: ${err}`;
              el.btnUpdateDownload.hidden = false;
            }
          }
        } catch (e) {
          el.updateProgressRow.textContent = `查询进度失败: ${e}`;
          el.btnUpdateDownload.hidden = false;
        }
      }, 500);
    }

    el.btnUpdateDownload.addEventListener('click', async () => {
      if (!updateInfo || !updateInfo.exeUrl) return;
      el.btnUpdateDownload.hidden = true;
      el.updateProgressRow.hidden = false;
      el.updateProgressRow.textContent = '正在下载…';
      try {
        await invoke('download_update', { url: updateInfo.exeUrl });
        pollDownload();
      } catch (err) {
        el.updateProgressRow.textContent = `下载失败: ${err}`;
        el.btnUpdateDownload.hidden = false;
      }
    });
    el.btnUpdateLater.addEventListener('click', () => { el.updateDialog.hidden = true; });

    el.btnOpenRepo.addEventListener('click', () => {
      invoke('open_release_page', { url: 'https://github.com/SJJ-dot/win-reader' })
        .catch((err) => showToast(`打开失败: ${err}`));
    });

    async function runUpdateCheck(manual) {
      try {
        if (manual) el.updateStatus.textContent = '正在检查更新…';
        const info = await invoke('check_update');
        updateInfo = info;
        el.valVersion.textContent = `v${info.current}`;
        if (info.hasUpdate) {
          el.updateStatus.textContent = `发现新版本 v${info.latest}（当前 v${info.current}）`;
          el.btnOpenRelease.hidden = false;
          showUpdateDialog();
        } else {
          el.btnOpenRelease.hidden = true;
          if (manual) el.updateStatus.textContent = '当前已是最新版本';
        }
      } catch (err) {
        if (manual) el.updateStatus.textContent = `检查更新失败: ${err}`;
      }
    }
    el.btnCheckUpdate.addEventListener('click', () => runUpdateCheck(true));
    el.btnOpenRelease.addEventListener('click', () => {
      if (updateInfo && updateInfo.htmlUrl) {
        invoke('open_release_page', { url: updateInfo.htmlUrl }).catch((err) => showToast(`打开失败: ${err}`));
      }
    });
    setTimeout(() => runUpdateCheck(false), 3000);

    el.reader.addEventListener('scroll', () => {
      if (!state.statusRaf) {
        state.statusRaf = requestAnimationFrame(() => { state.statusRaf = 0; updateStatus(); });
      }
      updateVScroll();
      scheduleProgressSave();
    }, { passive: true });

    el.reader.addEventListener('wheel', (e) => {
      if (e.ctrlKey) {
        e.preventDefault();
        changeFontSize(e.deltaY < 0 ? 2 : -2);
      }
    }, { passive: false });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (window.ShelfUI && window.ShelfUI.isModalOpen && window.ShelfUI.isModalOpen()) {
          window.ShelfUI.closeModals();
          return;
        }
        if (window.SourceUI && window.SourceUI.isOpen()) {
          window.SourceUI.close();
          return;
        }
        // 关闭设置面板与左侧各面板（无论焦点在按钮还是输入框）
        el.settingsPanel.hidden = true;
        el.btnTheme.classList.remove('active');
        closeLeftPanel('toc');
        closeLeftPanel('shelf');
        closeLeftPanel('search');
        closeLeftPanel('netsearch');
        return;
      }
      const tag = document.activeElement && document.activeElement.tagName;
      const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
      if (e.ctrlKey || e.metaKey) {
        const k = e.key.toLowerCase();
        if (k === 'o') { e.preventDefault(); importTxtDialog(); return; }
        if (k === 'b') { e.preventDefault(); toggleLeftPanel('toc'); return; }
        if (k === 'f') { e.preventDefault(); toggleLeftPanel(e.shiftKey ? 'netsearch' : 'search'); return; }
        if (k === '=' || k === '+') { e.preventDefault(); changeFontSize(2); return; }
        if (k === '-' || k === '_') { e.preventDefault(); changeFontSize(-2); return; }
        return;
      }
      if (typing || !state.book) return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); showChapter(state.chapterIndex - 1, 0, true); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); showChapter(state.chapterIndex + 1, 0, true); }
    });

    let dragDepth = 0;
    window.addEventListener('dragenter', (e) => {
      e.preventDefault();
      dragDepth++;
      el.dropMask.hidden = false;
    });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('dragleave', (e) => {
      e.preventDefault();
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) el.dropMask.hidden = true;
    });
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      dragDepth = 0;
      el.dropMask.hidden = true;
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (!file) return;
      if (!/\.txt$/i.test(file.name)) { showToast('仅支持 .txt 文件'); return; }
      importDroppedTxt(file);
    });
  }

  function initSubModules() {
    if (window.ShelfUI) {
      window.ShelfUI.init({
        toast: showToast,
        openBook: (id) => openBookById(id),
        importTxt: importTxtDialog,
        closePanel: closeLeftPanel,
        currentBookId: () => (state.book ? state.book.id : null),
        onBookRemoved: (info) => {
          const ids = info && Array.isArray(info.bookIds) ? info.bookIds : [];
          const groupKey = info && info.groupKey;
          if (state.config.lastBookId != null && ids.includes(state.config.lastBookId)) {
            state.config.lastBookId = null;
            scheduleConfigSave();
          }
          const removedCurrent = state.book && (
            ids.includes(state.book.id) || (groupKey && state.book.groupKey === groupKey)
          );
          if (removedCurrent) {
            state.book = null;
            state.chapters = [];
            state.tocItems = [];
            state.chapterSeq++;
            el.chapter.hidden = true;
            el.emptyState.hidden = false;
            el.chapterTitle.textContent = '';
            el.chapterBody.replaceChildren();
            el.progressFill.style.width = '0%';
            document.title = 'WReader';
            if (window.SearchUI) window.SearchUI.onBookChanged(null);
          }
        },
      });
    }
    if (window.SearchUI) {
      window.SearchUI.init({
        toast: showToast,
        openBook: (id) => openBookById(id),
        openBookAt: (bookId, chapterIdx, keyword) => openBookById(bookId, { chapter: chapterIdx, keyword }),
        closePanel: closeLeftPanel,
      });
    }
    if (window.NetSearchUI) {
      window.NetSearchUI.init({
        toast: showToast,
        openBook: (id) => openBookById(id),
        closePanel: closeLeftPanel,
        refreshShelf: () => window.ShelfUI && window.ShelfUI.refresh(),
      });
    }
    if (window.SourceUI) {
      window.SourceUI.init({
        toast: showToast,
        refreshBsSummary,
        refreshShelf: () => window.ShelfUI && window.ShelfUI.refresh(),
      });
    }
  }

  async function init() {
    buildSettingsUi();
    bindEvents();
    initSubModules();
    try {
      state.config = normalizeConfig(await invoke('load_config'));
    } catch (err) {
      showToast(`加载配置失败: ${err}`);
    }
    applyConfig();
    try {
      el.valVersion.textContent = `v${await invoke('app_version')}`;
    } catch (e) { /* 版本号获取失败不影响使用 */ }
    try {
      const loc = await invoke('get_config_location');
      el.configPath.textContent = loc.path;
    } catch (e) {
      el.configPath.textContent = `获取数据位置失败: ${e}`;
    }
    refreshBsSummary();
    if (state.config.lastBookId) {
      await openBookById(state.config.lastBookId);
    }
  }

  init();
})();
