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

  const CHAPTER_RE = /^[ \t\u3000]*(?:第\s*[0-9零〇一二两三四五六七八九十百千万亿]+\s*[章节回卷集部篇话](?:[ \t\u3000:：.、·\-—].{0,90}|$)|(?:序章|楔子|引子|尾声|终章|后记|前言|番外)(?:[ \t\u3000:：.、·\-—].{0,90}|$))\s*$/;

  const $ = (id) => document.getElementById(id);

  const el = {
    btnToc: $('btn-toc'), btnOpen: $('btn-open'), btnFontDec: $('btn-font-dec'),
    btnFontInc: $('btn-font-inc'), btnPrev: $('btn-prev'), btnNext: $('btn-next'),
    btnMode: $('btn-mode'), btnTheme: $('btn-theme'),
    tocPanel: $('toc-panel'), tocCount: $('toc-count'), tocFilter: $('toc-filter'), tocList: $('toc-list'),
    reader: $('reader'), emptyState: $('empty-state'), btnEmptyOpen: $('btn-empty-open'),
    chapter: $('chapter'), chapterTitle: $('chapter-title'), chapterBody: $('chapter-body'),
    btnBottomPrev: $('btn-bottom-prev'), btnBottomNext: $('btn-bottom-next'),
    settingsPanel: $('settings-panel'), btnSettingsClose: $('btn-settings-close'),
    bsImportFile: $('bs-import-file'), btnBsImport: $('btn-bs-import'),
    bsList: $('bs-list'), bsTestSource: $('bs-test-source'),
    bsTestKeyword: $('bs-test-keyword'), btnBsTest: $('btn-bs-test'),
    bsTestOutput: $('bs-test-output'),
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
      lastFile: null,
      progress: {},
    };
  }

  const state = {
    config: defaultConfig(),
    book: null,
    chapters: [],
    chapterIndex: 0,
    tocItems: [],
    configTimer: null,
    progressTimer: null,
    toastTimer: null,
    statusRaf: 0,
    bsTestResults: null,
    bsLoading: false,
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
      lastFile: typeof raw.lastFile === 'string' ? raw.lastFile : null,
      progress: raw.progress && typeof raw.progress === 'object' ? raw.progress : {},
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
    if (!state.book || !state.book.path) return;
    clearTimeout(state.progressTimer);
    state.progressTimer = setTimeout(() => {
      state.config.lastFile = state.book.path;
      state.config.progress[state.book.path] = {
        chapter: state.chapterIndex,
        scrollTop: Math.round(el.reader.scrollTop),
      };
      scheduleConfigSave();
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

  function parseChapters(content, fallbackTitle) {
    const lines = content.split('\n');
    const chapters = [];
    let current = null;
    for (const raw of lines) {
      const line = raw.trimEnd();
      if (CHAPTER_RE.test(line) && line.trim().length <= 100) {
        current = { title: line.trim(), lines: [] };
        chapters.push(current);
      } else {
        if (!current) {
          current = { title: fallbackTitle || '正文', lines: [] };
          chapters.push(current);
        }
        current.lines.push(line);
      }
    }
    let result = chapters.map((ch) => ({
      title: ch.title,
      text: ch.lines.join('\n').replace(/^\n+|\n+$/g, ''),
    }));
    if (!result.length) {
      result.push({ title: fallbackTitle || '正文', text: content.trim() });
    }
    // 相邻章节标题相同且其中一章为空白时，去掉重复的空白章节
    // （常见于「第X章 xx」标题行连续出现两次：目录行 + 正文标题行）
    const deduped = [];
    for (const ch of result) {
      const prev = deduped[deduped.length - 1];
      const blank = !ch.text.trim();
      const prevBlank = prev ? !prev.text.trim() : false;
      if (prev && prev.title === ch.title && (blank || prevBlank)) {
        if (prevBlank && !blank) {
          deduped[deduped.length - 1] = ch;
        }
        continue;
      }
      deduped.push(ch);
    }
    return deduped;
  }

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
    if (!state.book) {
      el.progressFill.style.width = '0%';
      return;
    }
    const total = state.chapters.length;
    const maxScroll = Math.max(1, el.reader.scrollHeight - el.reader.clientHeight);
    const ratio = Math.min(1, Math.max(0, el.reader.scrollTop / maxScroll));
    const percent = total ? ((state.chapterIndex + ratio) / total) * 100 : 0;
    el.progressFill.style.width = `${percent}%`;
    document.title = `${state.book.title} - ${state.chapters[state.chapterIndex].title} - WReader`;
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

  function showChapter(index, scrollTop = 0, scrollToc = false) {
    if (!state.book) return;
    const total = state.chapters.length;
    state.chapterIndex = Math.min(total - 1, Math.max(0, index));
    const ch = state.chapters[state.chapterIndex];
    el.chapterTitle.textContent = ch.title;

    const frag = document.createDocumentFragment();
    for (const line of ch.text.split('\n')) {
      const trimmed = line.trimEnd();
      if (!trimmed.trim()) continue;
      const p = document.createElement('p');
      p.textContent = trimmed;
      frag.appendChild(p);
    }
    el.chapterBody.replaceChildren(frag);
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
  }

  function openBook(book) {
    state.book = book;
    state.chapters = parseChapters(book.content, book.title);
    renderToc();
    el.emptyState.hidden = true;
    el.chapter.hidden = false;

    const saved = book.path ? state.config.progress[book.path] : null;
    const chapter = saved && Number.isFinite(saved.chapter) ? saved.chapter : 0;
    const scrollTop = saved && Number.isFinite(saved.scrollTop) ? saved.scrollTop : 0;
    showChapter(chapter, scrollTop, true);
    if (book.path) {
      state.config.lastFile = book.path;
      scheduleConfigSave();
    }
  }

  async function openFileByPath(path) {
    try {
      const book = await invoke('read_txt_file', { path });
      openBook(book);
    } catch (err) {
      showToast(`打开失败: ${err}`);
    }
  }

  async function openFileDialog() {
    try {
      const path = await invoke('pick_txt_file');
      if (path) await openFileByPath(path);
    } catch (err) {
      showToast(`选择文件失败: ${err}`);
    }
  }

  async function decodeDroppedFile(file) {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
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
    return {
      path: '',
      title: file.name.replace(/\.txt$/i, ''),
      content: content.replace(/\r\n?/g, '\n'),
      encoding,
      size: file.size,
    };
  }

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

  async function refreshBookSources() {
    try {
      const sources = await invoke('bs_list');
      el.bsList.innerHTML = '';
      el.bsTestSource.innerHTML = '';
      const enabled = sources.filter((s) => s.enable);
      if (enabled.length === 0) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = '（无可用书源）';
        el.bsTestSource.appendChild(opt);
      } else {
        for (const s of enabled) {
          const opt = document.createElement('option');
          opt.value = s.name;
          opt.textContent = s.name;
          el.bsTestSource.appendChild(opt);
        }
      }
      for (const s of sources) {
        const li = document.createElement('li');
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = s.enable;
        checkbox.addEventListener('change', async () => {
          try {
            await invoke('bs_toggle', { name: s.name, enable: checkbox.checked });
            refreshBookSources();
          } catch (err) {
            showToast(`切换书源失败: ${err}`);
          }
        });
        const label = document.createElement('span');
        label.className = 'bs-name';
        label.textContent = `${s.name}（v${s.version}）`;
        const del = document.createElement('button');
        del.className = 'bs-del';
        del.textContent = '删除';
        del.addEventListener('click', async () => {
          try {
            await invoke('bs_delete', { name: s.name });
            showToast(`已删除书源: ${s.name}`);
            refreshBookSources();
          } catch (err) {
            showToast(`删除失败: ${err}`);
          }
        });
        li.appendChild(checkbox);
        li.appendChild(label);
        li.appendChild(del);
        el.bsList.appendChild(li);
      }
      if (sources.length === 0) {
        const li = document.createElement('li');
        li.className = 'muted';
        li.textContent = '暂无书源，请先导入书源 JSON';
        el.bsList.appendChild(li);
      }
    } catch (err) {
      showToast(`加载书源列表失败: ${err}`);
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

    el.btnOpen.addEventListener('click', openFileDialog);
    el.btnEmptyOpen.addEventListener('click', openFileDialog);
    el.btnToc.addEventListener('click', () => {
      el.tocPanel.hidden = !el.tocPanel.hidden;
      el.btnToc.classList.toggle('active', !el.tocPanel.hidden);
      if (!el.tocPanel.hidden) {
        const active = state.tocItems[state.chapterIndex];
        if (active) active.scrollIntoView({ block: 'nearest' });
      }
    });
    el.btnTheme.addEventListener('click', () => {
      el.settingsPanel.hidden = !el.settingsPanel.hidden;
      el.btnTheme.classList.toggle('active', !el.settingsPanel.hidden);
      if (!el.settingsPanel.hidden) refreshBookSources();
    });
    el.btnSettingsClose.addEventListener('click', () => {
      el.settingsPanel.hidden = true;
      el.btnTheme.classList.remove('active');
    });

    el.btnBsImport.addEventListener('click', () => el.bsImportFile.click());
    el.bsImportFile.addEventListener('change', async () => {
      const file = el.bsImportFile.files && el.bsImportFile.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        const summary = await invoke('bs_import_json', { text });
        showToast(`书源导入完成：新增 ${summary.added}，更新 ${summary.updated}，移除 ${summary.removed}，共 ${summary.total} 个`);
        refreshBookSources();
      } catch (err) {
        showToast(`书源导入失败: ${err}`);
      } finally {
        el.bsImportFile.value = '';
      }
    });

    el.btnBsTest.addEventListener('click', async () => {
      const source = el.bsTestSource.value;
      const keyword = el.bsTestKeyword.value.trim();
      if (!source) { showToast('请先导入书源'); return; }
      if (!keyword) { showToast('请输入测试关键词'); return; }
      el.bsTestOutput.hidden = false;
      el.bsTestOutput.textContent = '搜索中…';
      try {
        const results = JSON.parse(await invoke('bs_call', {
          params: { source, func: 'search', param: keyword }
        }));
        if (!Array.isArray(results) || results.length === 0) {
          state.bsTestResults = [];
          el.bsTestOutput.textContent = '搜索结果为空（0 条）';
          return;
        }
        state.bsTestResults = results;
        el.bsTestOutput.textContent = `搜索到 ${results.length} 条，点击结果加载详情与首章内容：\n` +
          results.map((r, i) => `${i + 1}. ${r.bookTitle}（${r.bookAuthor || '未知作者'}）`).join('\n');
      } catch (err) {
        state.bsTestResults = [];
        el.bsTestOutput.textContent = `搜索失败: ${err}`;
      }
    });

    el.bsTestOutput.addEventListener('click', async (e) => {
      const match = e.target.textContent && e.target.textContent.match(/^(\d+)\./);
      if (!match || !state.bsTestResults) return;
      const idx = Number(match[1]) - 1;
      const book = state.bsTestResults[idx];
      if (!book || state.bsLoading) return;
      const source = el.bsTestSource.value;
      state.bsLoading = true;
      try {
        el.bsTestOutput.textContent = `加载详情: ${book.bookUrl}`;
        const details = JSON.parse(await invoke('bs_call', {
          params: { source, func: 'getDetails', param: book.bookUrl }
        }));
        const chapters = details.chapterList || [];
        if (chapters.length === 0) {
          el.bsTestOutput.textContent = `详情加载成功，但章节列表为空`;
          return;
        }
        el.bsTestOutput.textContent = `《${details.title || book.bookTitle}》 共 ${chapters.length} 章，加载首章内容…`;
        const content = await invoke('bs_call', {
          params: { source, func: 'getChapterContent', param: chapters[0].url }
        });
        el.bsTestOutput.textContent =
          `《${details.title || book.bookTitle}》 ${chapters.length} 章\n` +
          `首章《${chapters[0].title}》内容 ${content.length} 字符：\n` +
          content.replace(/<[^>]+>/g, '').trim().slice(0, 300) + '…';
      } catch (err) {
        el.bsTestOutput.textContent = `加载失败: ${err}`;
      } finally {
        state.bsLoading = false;
      }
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
      const lastFile = state.config.lastFile;
      const progress = state.config.progress;
      state.config = { ...defaultConfig(), lastFile, progress };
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
        showToast('配置保存位置已更改');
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
      const tag = document.activeElement && document.activeElement.tagName;
      const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
      if (e.ctrlKey || e.metaKey) {
        const k = e.key.toLowerCase();
        if (k === 'o') { e.preventDefault(); openFileDialog(); return; }
        if (k === 'b') { e.preventDefault(); el.btnToc.click(); return; }
        if (k === '=' || k === '+') { e.preventDefault(); changeFontSize(2); return; }
        if (k === '-' || k === '_') { e.preventDefault(); changeFontSize(-2); return; }
        return;
      }
      if (typing || !state.book) return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); showChapter(state.chapterIndex - 1, 0, true); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); showChapter(state.chapterIndex + 1, 0, true); }
      else if (e.key === 'Escape') {
        el.settingsPanel.hidden = true;
        el.btnTheme.classList.remove('active');
      }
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
    window.addEventListener('drop', async (e) => {
      e.preventDefault();
      dragDepth = 0;
      el.dropMask.hidden = true;
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (!file) return;
      if (!/\.txt$/i.test(file.name)) { showToast('仅支持 .txt 文件'); return; }
      try {
        openBook(await decodeDroppedFile(file));
      } catch (err) {
        showToast(`读取拖放文件失败: ${err}`);
      }
    });
  }

  async function init() {
    buildSettingsUi();
    bindEvents();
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
      el.configPath.textContent = `获取配置位置失败: ${e}`;
    }
    if (state.config.lastFile) {
      await openFileByPath(state.config.lastFile);
    }
  }

  init();
})();
