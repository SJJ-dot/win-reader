/* 书架面板：按书名聚合分组展示书籍（显示在读书源），支持导入 TXT、详情弹窗（切换在读书源）、确认删除整组书籍 */
(() => {
  'use strict';

  const invoke = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args);
  const $ = (id) => document.getElementById(id);

  let deps = {
    toast: () => {},
    openBook: () => {},
    importTxt: () => {},
    closePanel: () => {},
    currentBookId: () => null,
    onBookRemoved: () => {},
  };
  let books = []; // 按书名聚合后的组列表（每项是在读书源的书籍信息 + variants）
  let loading = false;
  let detailGroup = null;
  let confirmResolve = null;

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

  function sourceLabel(v) {
    if (!v) return '';
    return v.sourceType === 'online' ? (v.sourceName || '在线书源') : '本地 TXT';
  }

  // ==================== 书架卡片 ====================

  function render() {
    const list = $('shelf-list');
    const count = $('shelf-count');
    if (!list) return;
    const totalVariants = books.reduce((n, b) => n + (Number(b.variantCount) || (b.variants ? b.variants.length : 1) || 1), 0);
    count.textContent = books.length
      ? `${books.length} 本${totalVariants > books.length ? ` · 聚合 ${totalVariants} 个版本` : ''}`
      : '';
    if (!books.length) {
      const empty = document.createElement('div');
      empty.className = 'shelf-empty';
      empty.textContent = loading
        ? '加载中…'
        : '书架还是空的。点击「导入本地 TXT」导入小说，或在左上角「网络搜索」中搜索书籍并阅读，导入时会自动解析章节并存入数据库。';
      list.replaceChildren(empty);
      return;
    }
    const currentId = deps.currentBookId();
    const frag = document.createDocumentFragment();
    for (const b of books) {
      const card = document.createElement('div');
      card.className = 'shelf-card' + (b.id === currentId ? ' current' : '');
      card.dataset.id = String(b.id);
      card.dataset.group = b.groupKey || '';

      const cover = document.createElement('div');
      cover.className = 'shelf-cover';
      cover.textContent = (b.title || '书').trim().charAt(0) || '书';

      const info = document.createElement('div');
      info.className = 'shelf-info';

      const title = document.createElement('div');
      title.className = 'shelf-title';
      title.textContent = b.title || '未命名';
      title.title = b.title || '';
      const variantCount = Number(b.variantCount) || (b.variants ? b.variants.length : 1) || 1;
      if (variantCount > 1) {
        const badge = document.createElement('span');
        badge.className = 'shelf-variant-badge';
        badge.textContent = `${variantCount} 个来源`;
        badge.title = `该书名已聚合 ${variantCount} 个来源/版本`;
        title.appendChild(badge);
      }

      const meta = document.createElement('div');
      meta.className = 'shelf-meta';
      const parts = [];
      if (b.author) parts.push(b.author);
      parts.push(`${b.chapterCount} 章`);
      meta.textContent = parts.join(' · ');
      const tag = document.createElement('span');
      tag.className = 'shelf-tag';
      tag.textContent = sourceLabel(b);
      tag.title = `在读书源：${sourceLabel(b)}`;
      meta.appendChild(tag);

      const prog = document.createElement('div');
      prog.className = 'shelf-progress';
      const bar = document.createElement('div');
      bar.style.width = `${progressPct(b)}%`;
      prog.appendChild(bar);

      const sub = document.createElement('div');
      sub.className = 'shelf-sub';
      const idx = Number(b.lastChapter) || 0;
      sub.textContent = b.lastReadAt
        ? `读到第 ${idx + 1} 章 · ${fmtTime(b.lastReadAt)}`
        : `${b.sourceType === 'online' ? '加入时间' : '导入时间'} ${fmtTime(b.addedAt)}`;

      info.append(title, meta, prog, sub);

      const actions = document.createElement('div');
      actions.className = 'shelf-actions';

      const detailBtn = document.createElement('button');
      detailBtn.className = 'shelf-detail-btn';
      detailBtn.type = 'button';
      detailBtn.title = '查看书籍详情与全部来源';
      detailBtn.textContent = '详情';
      detailBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openDetail(b);
      });

      const del = document.createElement('button');
      del.className = 'shelf-del';
      del.type = 'button';
      del.title = '删除整组书籍';
      del.textContent = '×';
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        askDelete(b);
      });

      actions.append(detailBtn, del);
      card.append(cover, info, actions);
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

  // ==================== 删除确认弹窗 ====================

  function settleConfirm(value) {
    $('confirm-dialog').hidden = true;
    const resolve = confirmResolve;
    confirmResolve = null;
    if (resolve) resolve(value);
  }

  function openConfirm(title, text, okLabel) {
    if (confirmResolve) settleConfirm(false);
    $('confirm-title').textContent = title;
    $('confirm-text').textContent = text;
    $('confirm-ok').textContent = okLabel || '确认';
    $('confirm-dialog').hidden = false;
    return new Promise((resolve) => {
      confirmResolve = resolve;
      $('confirm-cancel').focus();
    });
  }

  function askDelete(b) {
    const n = Number(b.variantCount) || (b.variants ? b.variants.length : 1) || 1;
    const scope = n > 1
      ? `删除后将同时移除该书名下聚合的全部 ${n} 个书源/版本及其章节内容`
      : '删除后将移除该书籍及其已导入/缓存的章节内容';
    const text = `确定要从书架删除《${b.title}》吗？\n${scope}，本地原 TXT 文件不会被删除。此操作不可恢复。`;
    openConfirm('删除整组书籍', text, '确认删除').then((ok) => {
      if (ok) doDelete(b);
    });
  }

  async function doDelete(b) {
    try {
      const res = await invoke('shelf_delete', { id: b.id });
      const deleted = (res && Number(res.deleted)) || Number(b.variantCount) || 1;
      deps.toast(`已删除《${b.title}》：共移除 ${deleted} 个版本`);
      if (detailGroup && detailGroup.groupKey === b.groupKey) closeDetail();
      await refresh();
      if (deps.onBookRemoved) deps.onBookRemoved(res || { groupKey: b.groupKey, bookIds: [b.id] });
    } catch (err) {
      deps.toast(`删除失败: ${err}`);
    }
  }

  // ==================== 书籍详情弹窗 ====================

  function variantMetaLine(v, active) {
    const bits = [];
    bits.push(v.author || '未知作者');
    bits.push(`${v.chapterCount || 0} 章`);
    if (v.sourceType === 'online') {
      bits.push(v.bookUrl ? `在线 · ${v.bookUrl}` : '在线书源');
    } else {
      bits.push(`本地 TXT${v.encoding ? ' · ' + v.encoding : ''}`);
    }
    if (active && v.addedAt) bits.push(`${v.sourceType === 'online' ? '加入' : '导入'} ${fmtTime(v.addedAt)}`);
    return bits.join(' · ');
  }

  function openDetail(b) {
    detailGroup = b;
    const variants = Array.isArray(b.variants) && b.variants.length
      ? b.variants
      : [{ ...b }];
    const n = variants.length;
    const activeId = b.id;
    $('bd-cover').textContent = (b.title || '书').trim().charAt(0) || '书';
    $('bd-title').textContent = b.title || '未命名';
    $('bd-author').textContent = b.author ? `作者：${b.author}` : '作者：未知';
    const metaBits = [];
    metaBits.push(`${b.chapterCount || 0} 章`);
    metaBits.push(`共 ${n} 个书源/版本`);
    metaBits.push(`在读书源：${sourceLabel(b)}`);
    if (b.lastReadAt) metaBits.push(`最近阅读：${fmtTime(b.lastReadAt)} · 读到第 ${(Number(b.lastChapter) || 0) + 1} 章`);
    else metaBits.push(`${b.sourceType === 'online' ? '加入' : '导入'}时间：${fmtTime(b.addedAt) || '—'}`);
    $('bd-meta').textContent = metaBits.join(' · ');
    const intro = (b.intro || (variants.find((v) => v.intro) || {}).intro || '').trim();
    $('bd-intro').textContent = intro || '暂无简介';
    $('bd-variant-count').textContent = `（${n} 个）`;

    const box = $('bd-variants');
    const frag = document.createDocumentFragment();
    variants.forEach((v) => {
      const active = v.id === activeId;
      const row = document.createElement('div');
      row.className = 'variant-row' + (active ? ' active' : '');
      const main = document.createElement('div');
      main.className = 'variant-main';
      const name = document.createElement('div');
      name.className = 'variant-name';
      name.textContent = sourceLabel(v);
      if (active) {
        const tagEl = document.createElement('span');
        tagEl.className = 'variant-tag';
        tagEl.textContent = '正在阅读';
        name.appendChild(tagEl);
      }
      const meta = document.createElement('div');
      meta.className = 'variant-meta';
      meta.textContent = variantMetaLine(v, active);
      meta.title = meta.textContent;
      main.append(name, meta);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mini-btn variant-btn';
      btn.textContent = active ? '继续阅读' : '切换并阅读';
      btn.addEventListener('click', () => {
        closeDetail();
        deps.openBook(v.id);
      });
      row.append(main, btn);
      frag.appendChild(row);
    });
    box.replaceChildren(frag);
    $('bd-read').textContent = b.lastReadAt ? '继续阅读' : '开始阅读';
    $('book-detail-modal').hidden = false;
  }

  function closeDetail() {
    $('book-detail-modal').hidden = true;
    detailGroup = null;
  }

  function isModalOpen() {
    return !$('confirm-dialog').hidden || !$('book-detail-modal').hidden;
  }

  function closeModals() {
    if (!$('confirm-dialog').hidden) settleConfirm(false);
    if (!$('book-detail-modal').hidden) closeDetail();
  }

  // ==================== 初始化 ====================

  function init(d) {
    deps = { ...deps, ...d };
    $('shelf-close').addEventListener('click', () => deps.closePanel('shelf'));
    $('shelf-import').addEventListener('click', () => deps.importTxt());
    $('shelf-refresh').addEventListener('click', () => refresh());

    // 详情弹窗
    $('bd-close').addEventListener('click', closeDetail);
    $('bd-read').addEventListener('click', () => {
      if (!detailGroup) return;
      const id = detailGroup.id;
      closeDetail();
      deps.openBook(id);
    });
    $('bd-delete').addEventListener('click', () => {
      if (detailGroup) askDelete(detailGroup);
    });
    $('book-detail-modal').addEventListener('click', (e) => {
      if (e.target === $('book-detail-modal')) closeDetail();
    });

    // 确认删除弹窗
    $('confirm-cancel').addEventListener('click', () => settleConfirm(false));
    $('confirm-ok').addEventListener('click', () => settleConfirm(true));
    $('confirm-dialog').addEventListener('click', (e) => {
      if (e.target === $('confirm-dialog')) settleConfirm(false);
    });

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !isModalOpen()) return;
      e.stopPropagation();
      closeModals();
    }, true);

    refresh();
  }

  window.ShelfUI = {
    init,
    refresh,
    render,
    getBooks: () => books,
    isModalOpen,
    closeModals,
  };
})();
