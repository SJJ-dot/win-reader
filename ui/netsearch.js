/* 网络搜索面板：并发调用全部启用书源的 search 接口，结果按书名聚合；
 * 点击聚合结果 → 取「最先返回」的书源加载 getDetails → 加入书架并设为该书名的在读书源 → 打开阅读。
 */
(() => {
  'use strict';

  const invoke = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args);
  const $ = (id) => document.getElementById(id);

  const SOURCE_TIMEOUT_MS = 15000;

  let deps = {
    toast: () => {},
    openBook: () => {},
    closePanel: () => {},
    refreshShelf: () => {},
  };

  let runCtx = null;       // 当前/最近一次搜索的上下文
  let searchToken = 0;
  let busyKey = '';        // 正在加载详情的聚合组 key
  let openingSource = '';
  let openingError = '';
  let openingErrorKey = '';

  function normTitle(title) {
    const s = String(title || '').trim().replace(/[\s\u3000]+/g, ' ').trim().toLowerCase();
    return s || '未命名';
  }

  function parseResult(raw) {
    if (typeof raw !== 'string') return raw;
    const text = raw.trim();
    if (!text) throw new Error('返回内容为空');
    try {
      return JSON.parse(text);
    } catch (e) {
      throw new Error(`返回值不是合法 JSON：${text.slice(0, 120)}`);
    }
  }

  function cleanErr(err) {
    const msg = String(err && err.message ? err.message : err);
    return msg.replace(/^Error:\s*/, '');
  }

  // ==================== 书源状态 ====================

  function setState(text) {
    const el = $('netsearch-state');
    if (el) el.textContent = text || '';
  }

  function renderStatus() {
    const box = $('netsearch-sources');
    if (!box) return;
    const ctx = runCtx;
    if (!ctx) {
      box.replaceChildren();
      return;
    }
    const frag = document.createDocumentFragment();
    for (const st of ctx.status) {
      const chip = document.createElement('div');
      chip.className = `ns-chip ${st.state}`;
      chip.dataset.source = st.name;
      if (st.state === 'pending') {
        chip.textContent = `${st.name} · 搜索中…`;
      } else if (st.state === 'ok') {
        chip.textContent = `${st.name} · ${st.count} 条 · ${st.ms} ms`;
        chip.title = `${st.name}：返回 ${st.count} 条，用时 ${st.ms} ms`;
      } else if (st.state === 'cancel') {
        chip.textContent = `${st.name} · 已取消`;
      } else {
        chip.textContent = `${st.name} · 失败`;
        chip.title = `${st.name}：${st.error || '搜索失败'}`;
      }
      frag.appendChild(chip);
    }
    box.replaceChildren(frag);
  }

  // ==================== 结果聚合 ====================

  function aggregate(ctx) {
    const map = new Map();
    const order = [];
    const done = ctx.done.filter((t) => t.ok).slice().sort((a, b) => (a.arrivedAt - b.arrivedAt) || (a.order - b.order));
    for (const t of done) {
      const sourceName = t.source.name;
      const sourceId = Number(t.source.id) || 0;
      for (const r of t.results) {
        if (!r || typeof r !== 'object') continue;
        const title = String(r.bookTitle || r.title || r.name || '').trim();
        const url = String(r.bookUrl || r.url || '').trim();
        if (!title || !url) continue;
        const key = normTitle(title);
        let g = map.get(key);
        if (!g) {
          g = { key, title, variants: [] };
          map.set(key, g);
          order.push(key);
        }
        // 同一书源对同一书名只保留最先出现的一条
        if (g.variants.some((v) => v.sourceName === sourceName)) continue;
        g.variants.push({
          sourceId,
          sourceName,
          bookTitle: title,
          bookAuthor: String(r.bookAuthor || r.author || '').trim(),
          bookUrl: url,
          coverUrl: String(r.coverUrl || ''),
          intro: String(r.intro || ''),
          ms: t.status.ms,
        });
      }
    }
    return order.map((k) => map.get(k));
  }

  function renderSummary(elapsedMs) {
    const ctx = runCtx;
    const sum = $('netsearch-summary');
    if (!ctx) return;
    if (!ctx.status.length) {
      sum.textContent = '暂无启用的书源，请先在「设置 → 书源管理」中导入并启用书源';
      setState('');
      return;
    }
    const groups = aggregate(ctx);
    const total = ctx.status.length;
    const okCnt = ctx.status.filter((s) => s.state === 'ok').length;
    const errCnt = ctx.status.filter((s) => s.state === 'err').length;
    if (ctx.running) {
      const doneCnt = okCnt + errCnt;
      sum.textContent = `并发搜索 ${total} 个书源：已完成 ${doneCnt}/${total}，已聚合 ${groups.length} 本（${elapsedMs} ms）`;
      setState(`搜索中 ${doneCnt}/${total}`);
      return;
    }
    if (ctx.cancelled) {
      sum.textContent = `已取消搜索：已完成 ${okCnt}/${total} 个书源，已聚合 ${groups.length} 本`;
      setState('已取消');
      return;
    }
    if (!okCnt) {
      sum.textContent = `全部 ${total} 个书源搜索失败（${elapsedMs} ms）`;
    } else {
      sum.textContent = `并发 ${total} 个书源（成功 ${okCnt} · 失败 ${errCnt}）· 聚合为 ${groups.length} 本 · 用时 ${elapsedMs} ms`;
    }
    setState(`完成 · ${groups.length} 本`);
  }

  function renderResults(elapsedMs) {
    const box = $('netsearch-results');
    if (!box) return;
    const ctx = runCtx;
    if (!ctx) {
      box.replaceChildren();
      return;
    }
    const groups = aggregate(ctx);
    const frag = document.createDocumentFragment();
    for (const g of groups) {
      const card = document.createElement('div');
      const busy = busyKey === g.key;
      card.className = 'net-result' + (busy ? ' busy' : '');
      card.dataset.key = g.key;
      const head = document.createElement('div');
      head.className = 'net-result-head';
      const title = document.createElement('div');
      title.className = 'net-result-title';
      title.textContent = g.title;
      title.title = g.title;
      const count = document.createElement('span');
      count.className = 'net-result-count';
      count.textContent = `${g.variants.length} 个书源`;
      head.append(title, count);

      const first = g.variants[0];
      const sub = document.createElement('div');
      sub.className = 'net-result-sub';
      const firstAuthor = g.variants.find((v) => v.bookAuthor);
      const bits = [];
      if (firstAuthor && firstAuthor.bookAuthor) bits.push(firstAuthor.bookAuthor);
      bits.push(`最先返回：${first.sourceName}`);
      sub.textContent = bits.join(' · ');
      sub.title = sub.textContent;

      const sources = document.createElement('div');
      sources.className = 'net-result-sources';
      g.variants.forEach((v, i) => {
        const tag = document.createElement('span');
        tag.className = 'net-source-tag' + (i === 0 ? ' fast' : '');
        tag.textContent = `${i === 0 ? '首选 · ' : ''}${v.sourceName} · ${v.ms} ms`;
        tag.title = `${v.sourceName}${v.bookUrl ? ' · ' + v.bookUrl : ''}`;
        sources.appendChild(tag);
      });

      card.append(head, sub, sources);

      if (busy) {
        const st = document.createElement('div');
        st.className = 'net-result-status';
        st.textContent = `正在加载《${g.title}》详情${openingSource ? `（${openingSource}）` : ''}…`;
        card.appendChild(st);
      } else if (openingErrorKey === g.key && openingError) {
        const st = document.createElement('div');
        st.className = 'net-result-status err';
        st.textContent = openingError;
        card.appendChild(st);
      }

      if (!ctx.running) {
        card.title = '点击：加载最先返回书源的详情并开始阅读';
        card.addEventListener('click', () => openGroup(g));
      }
      frag.appendChild(card);
    }
    if (!groups.length) {
      const msg = document.createElement('div');
      msg.className = 'shelf-empty';
      if (ctx.running) {
        msg.textContent = '正在并发搜索全部启用的书源…';
      } else if (ctx.cancelled) {
        msg.textContent = '搜索已取消。';
      } else if (!ctx.status.length) {
        msg.textContent = '暂无启用的书源。请先在「设置 → 书源管理」中导入并启用书源。';
      } else {
        msg.textContent = `未找到「${ctx.kw}」相关书籍。可更换关键词，或检查书源是否可用（把鼠标悬停在书源状态上可查看失败原因）。`;
      }
      frag.appendChild(msg);
    }
    box.replaceChildren(frag);
    renderSummary(elapsedMs != null ? elapsedMs : Math.round(performance.now() - ctx.startedAt));
  }

  // ==================== 单个书源并发任务 ====================

  async function runOneSource(ctx, index, source, kw) {
    const st = ctx.status[index];
    const key = `search:${source.name}`;
    ctx.abortKeys.push(key);
    const t0 = performance.now();
    let timer = null;
    try {
      const timeoutP = new Promise((_, reject) => {
        timer = setTimeout(() => {
          try { invoke('bs_abort', { key }).catch(() => {}); } catch (e) { /* ignore */ }
          reject(new Error(`请求超时（${Math.round(SOURCE_TIMEOUT_MS / 1000)} 秒）`));
        }, SOURCE_TIMEOUT_MS);
      });
      const callP = invoke('bs_call', { params: { source: source.name, func: 'search', param: kw } });
      const raw = await Promise.race([callP, timeoutP]);
      const arrivedAt = performance.now();
      clearTimeout(timer);
      if (ctx.token !== searchToken) return { ok: false, stale: true };
      let list;
      try {
        list = parseResult(raw);
        if (!Array.isArray(list)) throw new Error('search 应返回数组（[{"bookTitle","bookUrl"}]）');
      } catch (e) {
        st.state = 'err';
        st.error = cleanErr(e);
        st.ms = Math.round(arrivedAt - t0);
        renderStatus();
        renderResults(Math.round(performance.now() - ctx.startedAt));
        return { source, ok: false, error: st.error };
      }
      st.state = 'ok';
      st.count = list.length;
      st.ms = Math.round(arrivedAt - t0);
      const res = { source, status: st, ok: true, results: list, arrivedAt, order: ++ctx.arrived };
      ctx.done.push(res);
      renderStatus();
      renderResults(Math.round(performance.now() - ctx.startedAt));
      return res;
    } catch (err) {
      if (timer) clearTimeout(timer);
      if (ctx.token !== searchToken) return { ok: false, stale: true };
      st.state = 'err';
      st.error = cleanErr(err);
      st.ms = Math.round(performance.now() - t0);
      renderStatus();
      renderResults(Math.round(performance.now() - ctx.startedAt));
      return { source, ok: false, error: st.error };
    }
  }

  function setBusy(b) {
    $('netsearch-run').disabled = b;
    $('netsearch-run').textContent = b ? '搜索中…' : '搜索';
    $('netsearch-abort').hidden = !b;
  }

  async function run() {
    const input = $('netsearch-input');
    const kw = input.value.trim();
    if (!kw) {
      deps.toast('请输入要搜索的书名或作者');
      input.focus();
      return;
    }
    const token = ++searchToken;
    busyKey = '';
    openingError = '';
    openingErrorKey = '';
    setBusy(true);
    setState('读取书源…');
    $('netsearch-summary').textContent = '正在读取已启用的书源…';
    let list;
    try {
      list = await invoke('bs_list', {});
      if (!Array.isArray(list)) list = [];
    } catch (err) {
      if (token !== searchToken) return;
      setBusy(false);
      $('netsearch-summary').textContent = `读取书源失败: ${err}`;
      setState('');
      return;
    }
    if (token !== searchToken) return;
    const sources = list.filter((s) => s && s.enable);
    const ctx = {
      token,
      kw,
      sources,
      status: sources.map((s) => ({ name: s.name, id: s.id, state: 'pending', count: 0, ms: 0, error: '' })),
      done: [],
      arrived: 0,
      startedAt: performance.now(),
      abortKeys: [],
      running: true,
      cancelled: false,
    };
    runCtx = ctx;
    renderStatus();
    renderResults(0);
    if (!sources.length) {
      ctx.running = false;
      setBusy(false);
      renderResults(0);
      return;
    }
    // 并发调用全部启用书源的 search 接口
    await Promise.all(sources.map((s, i) => runOneSource(ctx, i, s, kw)));
    if (token !== searchToken) return;
    ctx.running = false;
    setBusy(false);
    renderStatus();
    renderResults(Math.round(performance.now() - ctx.startedAt));
  }

  async function abort() {
    const ctx = runCtx;
    if (!ctx || !ctx.running) return;
    searchToken++;
    ctx.running = false;
    ctx.cancelled = true;
    for (const st of ctx.status) {
      if (st.state === 'pending') st.state = 'cancel';
    }
    setBusy(false);
    renderStatus();
    renderResults(Math.round(performance.now() - ctx.startedAt));
    await Promise.all(ctx.abortKeys.map((key) => invoke('bs_abort', { key }).catch(() => {})));
  }

  // ==================== 点击聚合结果：加载最先返回书源的详情并阅读 ====================

  async function openGroup(g) {
    if (busyKey) return;
    if (!g.variants.length) return;
    busyKey = g.key;
    openingError = '';
    openingErrorKey = '';
    const ctx = runCtx;
    const elapsed = ctx ? Math.round(performance.now() - ctx.startedAt) : 0;

    let lastErr = null;
    // 按到达顺序优先尝试「最先返回」的书源；仅当其详情失败时才顺延到下一个来源
    for (const v of g.variants) {
      openingSource = v.sourceName;
      renderResults(elapsed);
      try {
        const raw = await invoke('bs_call', { params: { source: v.sourceName, func: 'getDetails', param: v.bookUrl } });
        const d = parseResult(raw);
        if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error('getDetails 应返回对象');
        const rawChapters = Array.isArray(d.chapterList) ? d.chapterList : [];
        const chapters = rawChapters
          .filter((c) => c && typeof c === 'object' && (c.url || c.chapterUrl))
          .map((c, i) => ({
            title: String(c.title || c.name || `第${i + 1}章`).trim() || `第${i + 1}章`,
            url: String(c.url || c.chapterUrl || '').trim(),
          }));
        if (!chapters.length) throw new Error('书源返回的章节列表为空');
        const payload = {
          sourceId: Number(v.sourceId) || 0,
          sourceName: v.sourceName,
          bookUrl: v.bookUrl,
          title: String(d.title || g.title || '').trim() || g.title,
          author: String(d.author || v.bookAuthor || '').trim(),
          intro: String(d.intro || v.intro || ''),
          coverUrl: String(d.coverUrl || v.coverUrl || ''),
          chapters,
          activate: true,
        };
        const meta = await invoke('shelf_add_online', { payload });
        busyKey = '';
        openingSource = '';
        if (deps.refreshShelf) await deps.refreshShelf();
        renderResults(elapsed);
        deps.toast(`正在阅读《${meta.title}》· 在读书源：${v.sourceName}`);
        if (deps.closePanel) deps.closePanel('netsearch');
        if (deps.openBook) await deps.openBook(meta.id);
        return;
      } catch (err) {
        lastErr = err;
      }
    }
    busyKey = '';
    openingSource = '';
    openingErrorKey = g.key;
    openingError = `加载《${g.title}》详情失败：${cleanErr(lastErr)}`;
    renderResults(elapsed);
    deps.toast(`加载书籍详情失败: ${cleanErr(lastErr)}`);
  }

  // ==================== 初始化 ====================

  function focus() {
    const input = $('netsearch-input');
    if (!input) return;
    input.focus();
    input.select();
  }

  function init(d) {
    deps = { ...deps, ...d };
    const input = $('netsearch-input');
    $('netsearch-run').addEventListener('click', run);
    $('netsearch-abort').addEventListener('click', abort);
    $('netsearch-close').addEventListener('click', () => deps.closePanel('netsearch'));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        run();
      }
    });
    renderStatus();
    renderResults(0);
  }

  window.NetSearchUI = { init, focus, run, abort };
})();
