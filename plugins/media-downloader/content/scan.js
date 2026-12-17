/**
 * 网页媒体下载器 - 页面脚本
 *  1. 扫描页面中的图片 / 音频 / 视频（含懒加载、srcset、背景图、meta）
 *  2. 把扫描结果上报后台，供侧边栏与角标使用
 *  3. 顶栏页面提供右下角悬浮面板
 *  4. 协助下载 blob/data 资源（只能由页面自己取回内容）
 */

(() => {
  if (window.__mdMediaDownloaderLoaded) return;
  window.__mdMediaDownloaderLoaded = true;

  const isTopFrame = window.top === window;

  const IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp|avif|bmp|svg|ico)(?:[?#]|$)/i;
  const AUDIO_EXT_RE = /\.(?:mp3|m4a|aac|ogg|oga|opus|wav|flac|weba)(?:[?#]|$)/i;
  const VIDEO_EXT_RE = /\.(?:mp4|m4v|webm|mov|mkv|avi|m3u8)(?:[?#]|$)/i;

  /* ------------------------------------------------------------------ */
  /* 通用工具                                                           */
  /* ------------------------------------------------------------------ */

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function absoluteUrl(raw) {
    if (!raw) return '';
    try {
      return new URL(raw, location.href).href;
    } catch {
      return '';
    }
  }

  function extKind(raw) {
    if (!raw || /^data:/i.test(raw)) return '';
    if (VIDEO_EXT_RE.test(raw)) return 'video';
    if (AUDIO_EXT_RE.test(raw)) return 'audio';
    if (IMAGE_EXT_RE.test(raw)) return 'image';
    return '';
  }

  function pickFromSrcset(srcset) {
    if (!srcset) return '';
    let best = '';
    let bestScore = -1;
    for (const part of String(srcset).split(',')) {
      const bits = part.trim().split(/\s+/);
      if (!bits[0]) continue;
      const score = parseFloat(bits[1] || '1') || 1;
      if (score > bestScore) {
        bestScore = score;
        best = bits[0];
      }
    }
    return best;
  }

  function hostOf(url) {
    try {
      return new URL(url).hostname;
    } catch {
      return '';
    }
  }

  function fileNameOf(url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'blob:') return '';
      const last = parsed.pathname.split('/').filter(Boolean).pop() || '';
      try {
        return decodeURIComponent(last);
      } catch {
        return last;
      }
    } catch {
      return '';
    }
  }

  function formatBytes(size) {
    const bytes = Number(size) || 0;
    if (!bytes) return '';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    if (bytes < 1024 * 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + ' MB';
    return (bytes / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  }

  /* ------------------------------------------------------------------ */
  /* 页面扫描                                                           */
  /* ------------------------------------------------------------------ */

  function collectMedia() {
    const found = new Map();

    const add = (raw, kind, extra = {}) => {
      if (!raw || found.size >= 500) return;
      const url = absoluteUrl(raw);
      if (!url) return;
      if (!/^(https?:|data:|blob:)/i.test(url)) return;
      if (url === location.href) return;
      if (url.startsWith('data:') && url.length > 1024 * 1024) return;

      const previous = found.get(url);
      if (previous) {
        if (!previous.width && extra.width) {
          previous.width = extra.width;
          previous.height = extra.height || 0;
        }
        if (!previous.title && extra.title) previous.title = extra.title;
        if (!previous.thumb && extra.thumb) previous.thumb = extra.thumb;
        return;
      }

      found.set(url, {
        url,
        kind,
        blob: url.startsWith('blob:'),
        title: extra.title || '',
        width: extra.width || 0,
        height: extra.height || 0,
        thumb: extra.thumb || '',
      });
    };

    // <img>
    const images = document.images || [];
    for (let i = 0; i < images.length; i++) {
      const img = images[i];
      if (!img) continue;
      const extra = {
        title: (img.alt || '').trim().slice(0, 90),
        width: img.naturalWidth || 0,
        height: img.naturalHeight || 0,
      };
      add(img.currentSrc || img.src, 'image', extra);
      if (img.getAttribute('srcset')) add(pickFromSrcset(img.getAttribute('srcset')), 'image', extra);
    }

    // 懒加载图片
    document.querySelectorAll('img[data-src], img[data-original], img[data-lazy-src]').forEach((img) => {
      const raw =
        img.getAttribute('data-src') ||
        img.getAttribute('data-original') ||
        img.getAttribute('data-lazy-src');
      add(raw, 'image', { title: (img.alt || '').trim().slice(0, 90) });
    });

    // <picture>
    document.querySelectorAll('picture source[srcset]').forEach((source) => {
      add(pickFromSrcset(source.getAttribute('srcset')), 'image');
    });

    // <video>
    document.querySelectorAll('video').forEach((video) => {
      const poster = absoluteUrl(video.poster || '');
      const extra = {
        thumb: poster,
        title: (video.title || video.getAttribute('aria-label') || '').trim().slice(0, 90),
      };
      add(video.currentSrc || video.src, 'video', extra);
      video.querySelectorAll('source[src]').forEach((source) => add(source.src, 'video', extra));
    });

    // <audio>
    document.querySelectorAll('audio').forEach((audio) => {
      const extra = {
        title: (audio.title || audio.getAttribute('aria-label') || '').trim().slice(0, 90),
      };
      add(audio.currentSrc || audio.src, 'audio', extra);
      audio.querySelectorAll('source[src]').forEach((source) => add(source.src, 'audio', extra));
    });

    // <link rel=preload>
    document.querySelectorAll('link[rel="preload"][as], link[rel="prefetch"]').forEach((link) => {
      const as = String(link.getAttribute('as') || '').toLowerCase();
      const kind = as === 'video' || as === 'audio' || as === 'image' ? as : extKind(link.href);
      if (kind) add(link.href, kind);
    });

    // 直接指向媒体文件的链接
    const anchors = document.querySelectorAll('a[href]');
    const anchorLimit = Math.min(anchors.length, 500);
    for (let i = 0; i < anchorLimit; i++) {
      const href = anchors[i].getAttribute('href');
      const kind = extKind(href);
      if (kind) add(href, kind);
    }

    // og / twitter meta
    document.querySelectorAll('meta[property^="og:"], meta[name^="twitter:"]').forEach((meta) => {
      const key = ((meta.getAttribute('property') || meta.getAttribute('name') || '')).toLowerCase();
      const content = meta.getAttribute('content');
      if (!content) return;
      if (/og:video|twitter:player:stream/.test(key)) add(content, 'video');
      else if (/og:audio/.test(key)) add(content, 'audio');
      else if (/og:image|twitter:image/.test(key)) add(content, 'image');
    });

    // 内联背景图
    const bgNodes = document.querySelectorAll('[style*="background"]');
    const bgLimit = Math.min(bgNodes.length, 300);
    for (let i = 0; i < bgLimit; i++) {
      const style = bgNodes[i].style;
      const bg = style && style.backgroundImage;
      if (!bg || bg === 'none') continue;
      const match = /url\((['"]?)(.*?)\1\)/i.exec(bg);
      if (match && match[2]) add(match[2], 'image');
    }

    return [...found.values()];
  }

  async function scan() {
    const items = collectMedia();
    try {
      await chrome.runtime.sendMessage({
        type: 'md:scanResult',
        items,
        // 用于后台识别迟到消息：每个文档的 timeOrigin 唯一且随加载递增
        timeOrigin: performance.timeOrigin,
      });
    } catch {
      // 扩展更新或后台未就绪时忽略
    }
    return items;
  }

  let scanTimer = null;
  function scheduleScan(delay = 1500) {
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      scan();
    }, delay);
  }

  scan();
  setTimeout(scan, 1200);

  if (document.documentElement) {
    const observer = new MutationObserver(() => scheduleScan(1500));
    observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['src', 'srcset', 'style', 'data-src', 'data-original', 'data-lazy-src'],
    });
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') scheduleScan(800);
  });
  window.addEventListener('scroll', () => scheduleScan(2000), { passive: true });

  /* ------------------------------------------------------------------ */
  /* blob / data 页面内下载                                             */
  /* ------------------------------------------------------------------ */

  function triggerAnchorDownload(url, filename) {
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename || '';
    anchor.rel = 'noopener';
    anchor.style.display = 'none';
    (document.body || document.documentElement).appendChild(anchor);
    anchor.click();
    setTimeout(() => anchor.remove(), 2000);
  }

  async function downloadInPage(url, filename) {
    if (!url) throw new Error('缺少媒体地址');
    const name = filename ? String(filename).split('/').pop() : '';

    if (url.startsWith('data:')) {
      triggerAnchorDownload(url, name);
      return;
    }

    const response = await fetch(url, { credentials: 'include' });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    triggerAnchorDownload(objectUrl, name);
    setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
  }

  /* ------------------------------------------------------------------ */
  /* 悬浮面板（仅顶层页面）                                             */
  /* ------------------------------------------------------------------ */

  let overlayHost = null;
  let overlayShadow = null;
  let overlayWrap = null;
  let overlayOpen = false;
  let overlayTab = 'video';
  let overlayItems = [];
  const overlayJobs = new Map();
  let overlayStatusTimer = null;
  let overlayRefreshTimer = null;
  let preview = null;

  const OVERLAY_CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .md-wrap {
      position: fixed; right: calc(18px + env(safe-area-inset-right, 0px));
      bottom: calc(18px + env(safe-area-inset-bottom, 0px)); width: 340px;
      max-width: calc(100vw - 36px); background: #fff; color: #111827;
      border: 1px solid rgba(15, 23, 42, .08); border-radius: 14px;
      box-shadow: 0 18px 48px rgba(15, 23, 42, .28); overflow: hidden;
      font-family: -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
      font-size: 13px; line-height: 1.5; z-index: 2147483647;
    }
    .md-head {
      display: flex; align-items: center; gap: 8px; padding: 10px 12px;
      background: linear-gradient(135deg, #2563eb, #1d4ed8); color: #fff;
    }
    .md-title { font-weight: 700; font-size: 13.5px; }
    .md-count { font-size: 11.5px; opacity: .85; }
    .md-spacer { flex: 1; }
    .md-icon {
      width: 26px; height: 26px; border: 0; border-radius: 8px; cursor: pointer;
      background: rgba(255, 255, 255, .16); color: #fff; display: inline-flex;
      align-items: center; justify-content: center; padding: 0;
    }
    .md-icon:hover { background: rgba(255, 255, 255, .28); }
    .md-icon svg { width: 15px; height: 15px; }
    .md-tabs { display: flex; gap: 6px; padding: 8px 10px 4px; border-bottom: 1px solid #f1f5f9; }
    .md-tab {
      flex: 1; border: 0; background: #f1f5f9; color: #475569; font-size: 12px;
      font-weight: 600; padding: 6px 4px; border-radius: 8px; cursor: pointer;
    }
    .md-tab.is-on { background: #2563eb; color: #fff; }
    .md-tab span { opacity: .8; font-weight: 500; margin-left: 2px; }
    .md-list { max-height: 46vh; overflow-y: auto; padding: 6px; }
    .md-row { display: flex; align-items: center; gap: 10px; padding: 7px 8px; border-radius: 10px; cursor: pointer; }
    .md-row:hover { background: #f8fafc; }
    .md-thumb {
      width: 44px; height: 44px; flex: 0 0 44px; border-radius: 8px; background: #eef2ff;
      display: flex; align-items: center; justify-content: center; overflow: hidden; color: #2563eb;
    }
    .md-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
    .md-thumb svg { width: 20px; height: 20px; }
    .md-info { flex: 1; min-width: 0; }
    .md-name {
      font-weight: 600; font-size: 12.5px; color: #0f172a;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .md-meta { font-size: 11.5px; color: #64748b; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .md-dl {
      flex: 0 0 auto; border: 0; background: #eff6ff; color: #1d4ed8; font-weight: 600;
      font-size: 12px; padding: 6px 10px; border-radius: 8px; cursor: pointer;
    }
    .md-dl:hover { background: #dbeafe; }
    .md-dl[disabled] { opacity: .65; cursor: default; }
    .md-empty { padding: 26px 14px; text-align: center; color: #94a3b8; font-size: 12.5px; }
    .md-foot {
      display: flex; align-items: center; gap: 8px; padding: 8px 10px;
      border-top: 1px solid #f1f5f9; background: #f8fafc;
    }
    .md-status { font-size: 11.5px; color: #64748b; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .md-status.is-error { color: #dc2626; }
    .md-all {
      flex: 0 0 auto; border: 0; background: #2563eb; color: #fff; font-weight: 600;
      font-size: 12px; padding: 6px 10px; border-radius: 8px; cursor: pointer;
    }
    .md-all:disabled { opacity: .6; cursor: default; }
    @media (pointer: coarse) {
      .md-wrap {
        right: calc(10px + env(safe-area-inset-right, 0px));
        bottom: calc(10px + env(safe-area-inset-bottom, 0px));
        width: min(360px, calc(100vw - 20px));
      }
      .md-icon { width: 34px; height: 34px; }
      .md-tab { padding: 9px 4px; font-size: 12.5px; }
      .md-list { max-height: 52vh; }
      .md-row { padding: 10px 8px; }
      .md-row:hover { background: transparent; }
      .md-row:active { background: #f1f5f9; }
      .md-dl { padding: 9px 12px; }
      .md-dl:hover { background: #eff6ff; }
      .md-all { padding: 9px 12px; }
    }
  `;

  function kindIcon(kind) {
    if (kind === 'video') {
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M10 9l5 3-5 3V9z" fill="currentColor" stroke="none"/></svg>';
    }
    if (kind === 'audio') {
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l10-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="16" cy="16" r="3"/></svg>';
    }
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg>';
  }

  function ensureOverlay() {
    if (overlayHost) return;

    overlayHost = document.createElement('div');
    overlayHost.id = 'md-media-downloader-host';
    overlayHost.style.cssText = 'position:fixed;right:0;bottom:0;z-index:2147483647;';
    overlayShadow = overlayHost.attachShadow({ mode: 'open' });

    overlayShadow.innerHTML = [
      '<style>' + OVERLAY_CSS + '</style>',
      '<div class="md-wrap" hidden>',
      '  <div class="md-head">',
      '    <span class="md-title">网页媒体</span>',
      '    <span class="md-count" data-role="count"></span>',
      '    <span class="md-spacer"></span>',
      '    <button class="md-icon" data-act="refresh" title="重新扫描">',
      '      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M21 3v6h-6"/></svg>',
      '    </button>',
      '    <button class="md-icon" data-act="close" title="关闭">',
      '      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
      '    </button>',
      '  </div>',
      '  <div class="md-tabs">',
      '    <button class="md-tab" data-tab="video">视频 <span data-role="tabcount"></span></button>',
      '    <button class="md-tab" data-tab="audio">音频 <span data-role="tabcount"></span></button>',
      '    <button class="md-tab" data-tab="image">图片 <span data-role="tabcount"></span></button>',
      '  </div>',
      '  <div class="md-list" data-role="list"></div>',
      '  <div class="md-foot">',
      '    <span class="md-status" data-role="status"></span>',
      '    <span class="md-spacer"></span>',
      '    <button class="md-all" data-act="download-all">下载本类全部</button>',
      '  </div>',
      '</div>',
    ].join('');

    document.documentElement.appendChild(overlayHost);
    overlayWrap = overlayShadow.querySelector('.md-wrap');
    preview = window.createMediaPreview({
      container: overlayShadow,
      onError: (item) => {
        chrome.runtime.sendMessage({ type: 'md:markBad', url: item.url, kind: 'preview' }).catch(() => {});
      },
      onDownload: async (item) => {
        const response = await chrome.runtime.sendMessage({ type: 'md:download', item });
        if (!response || !response.ok) throw new Error((response && response.error) || '下载失败');
        if (overlayOpen) setOverlayStatus('已开始下载：' + (item.title || fileNameOf(item.url) || '媒体文件'));
        return response;
      },
    });

    overlayShadow.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;

      const tabButton = target.closest('[data-tab]');
      if (tabButton) {
        overlayTab = tabButton.dataset.tab;
        renderOverlay();
        return;
      }

      const actionButton = target.closest('[data-act]');
      if (actionButton) {
        const action = actionButton.dataset.act;
        if (action === 'close') closeOverlay();
        else if (action === 'refresh') refreshOverlay();
        else if (action === 'download-all') downloadMany(overlayItems.filter((item) => item.kind === overlayTab));
        return;
      }

      const downloadButton = target.closest('[data-download]');
      if (downloadButton) {
        const item = overlayItems.find((it) => it.url === downloadButton.dataset.download);
        if (item) startItemDownload(item, downloadButton);
        return;
      }

      const row = target.closest('.md-row');
      if (row && row.dataset.url) {
        const item = overlayItems.find((it) => it.url === row.dataset.url);
        if (item) openPreviewItem(item);
      }
    });
  }

  function closeOverlay() {
    overlayOpen = false;
    if (overlayWrap) overlayWrap.hidden = true;
    if (preview) preview.close();
  }

  async function toggleOverlay() {
    if (!isTopFrame) return false;
    if (overlayOpen) {
      closeOverlay();
      return false;
    }
    ensureOverlay();
    overlayOpen = true;
    overlayWrap.hidden = false;
    renderOverlay();
    refreshOverlay();
    return true;
  }

  /** 在浏览器页面中打开媒体预览（供侧边栏点击调用，不打开悬浮列表） */
  function openPreviewItem(item) {
    if (!isTopFrame || !item || !item.url) return false;
    ensureOverlay();
    if (!preview) return false;
    // HLS 本身不支持页面内播放，记录为“不可预览”，下载再失败时从列表剔除
    if (item.hls) {
      chrome.runtime.sendMessage({ type: 'md:markBad', url: item.url, kind: 'unsupported' }).catch(() => {});
    }
    preview.open(item);
    return true;
  }

  async function refreshOverlay() {
    if (!overlayOpen) return;
    setOverlayStatus('正在扫描…');
    try {
      const response = await chrome.runtime.sendMessage({ type: 'md:getMedia' });
      overlayItems = (response && response.items) || [];
      overlayJobs.clear();
      ((response && response.jobs) || []).forEach((job) => overlayJobs.set(job.url, job));
      pickOverlayTab();
      renderOverlay();
      setOverlayStatus(overlayItems.length ? '' : '未发现媒体资源，可先播放视频或滚动页面');
    } catch {
      setOverlayStatus('读取失败，请刷新页面后重试', true);
    }
  }

  function scheduleOverlayRefresh() {
    if (overlayRefreshTimer) return;
    overlayRefreshTimer = setTimeout(() => {
      overlayRefreshTimer = null;
      refreshOverlay();
    }, 900);
  }

  function pickOverlayTab() {
    const has = (kind) => overlayItems.some((item) => item.kind === kind);
    if (has(overlayTab)) return;
    for (const kind of ['video', 'audio', 'image']) {
      if (has(kind)) {
        overlayTab = kind;
        return;
      }
    }
  }

  function setOverlayStatus(text, isError = false) {
    if (!overlayShadow) return;
    const status = overlayShadow.querySelector('[data-role="status"]');
    if (!status) return;
    status.textContent = text || '';
    status.classList.toggle('is-error', !!isError);
    if (overlayStatusTimer) clearTimeout(overlayStatusTimer);
    if (text) {
      overlayStatusTimer = setTimeout(() => {
        status.textContent = '';
        status.classList.remove('is-error');
      }, isError ? 6000 : 3500);
    }
  }

  function rowHtml(item) {
    const job = overlayJobs.get(item.url);
    const running = job && job.status === 'running';
    const name = escapeHtml(item.title || fileNameOf(item.url) || '未命名资源');
    const meta = [
      hostOf(item.url),
      formatBytes(item.size),
      item.hls ? 'HLS' : '',
      item.blob ? '页面内' : '',
    ]
      .filter(Boolean)
      .join(' · ');

    const useImage = item.kind === 'image' && /^https?:/i.test(item.thumb || item.url);
    const thumb = useImage
      ? `<img class="md-thumb-img" src="${escapeHtml(item.thumb || item.url)}" referrerpolicy="no-referrer" loading="lazy" alt="">`
      : kindIcon(item.kind);

    const label = running ? (job.total ? job.done + '/' + job.total : '合并中') : '下载';

    return (
      '<div class="md-row" data-url="' + escapeHtml(item.url) + '" title="点击预览">' +
      '<div class="md-thumb">' + thumb + '</div>' +
      '<div class="md-info"><div class="md-name">' + name + '</div><div class="md-meta">' + escapeHtml(meta) + '</div></div>' +
      '<button class="md-dl" data-download="' + escapeHtml(item.url) + '"' + (running ? ' disabled' : '') + '>' + escapeHtml(label) + '</button>' +
      '</div>'
    );
  }

  function renderOverlay() {
    if (!overlayShadow || !overlayWrap) return;
    overlayWrap.hidden = !overlayOpen;
    if (!overlayOpen) return;

    const counts = { video: 0, audio: 0, image: 0 };
    for (const item of overlayItems) counts[item.kind] = (counts[item.kind] || 0) + 1;

    overlayShadow.querySelectorAll('[data-tab]').forEach((button) => {
      const kind = button.dataset.tab;
      button.classList.toggle('is-on', kind === overlayTab);
      const badge = button.querySelector('[data-role="tabcount"]');
      if (badge) badge.textContent = counts[kind] ? String(counts[kind]) : '';
    });

    const countEl = overlayShadow.querySelector('[data-role="count"]');
    if (countEl) countEl.textContent = overlayItems.length ? overlayItems.length + ' 项' : '';

    const list = overlayShadow.querySelector('[data-role="list"]');
    const listItems = overlayItems.filter((item) => item.kind === overlayTab);
    if (!listItems.length) {
      list.innerHTML = '<div class="md-empty">该分类暂无资源，播放视频或滚动页面后再刷新</div>';
    } else {
      list.innerHTML = listItems.map(rowHtml).join('');
      list.querySelectorAll('img.md-thumb-img').forEach((img) => {
        img.addEventListener('error', () => {
          const box = img.closest('.md-thumb');
          if (box) box.innerHTML = kindIcon('image');
        });
      });
    }

    const allButton = overlayShadow.querySelector('[data-act="download-all"]');
    if (allButton) allButton.disabled = !listItems.length;
  }

  async function startItemDownload(item, button) {
    if (!button || button.disabled) return;
    const original = button.textContent;
    button.disabled = true;
    button.textContent = '准备中';
    try {
      const response = await chrome.runtime.sendMessage({ type: 'md:download', item });
      if (!response || !response.ok) throw new Error((response && response.error) || '下载失败');
      button.textContent = response.mode === 'page' ? '已下载' : '已开始';
      setOverlayStatus('已开始下载：' + (item.title || fileNameOf(item.url) || '媒体文件'));
      setTimeout(() => {
        button.disabled = false;
        button.textContent = original;
      }, 1600);
    } catch (err) {
      button.disabled = false;
      button.textContent = original;
      setOverlayStatus('下载失败：' + ((err && err.message) || err), true);
    }
  }

  async function downloadMany(list) {
    if (!list.length) {
      setOverlayStatus('当前分类没有可下载的资源');
      return;
    }
    setOverlayStatus('开始下载 ' + list.length + ' 个文件…');
    for (const item of list) {
      try {
        await chrome.runtime.sendMessage({ type: 'md:download', item });
      } catch {
        // 单个失败不阻塞后续
      }
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
    setOverlayStatus('已提交下载任务');
  }

  function handleJobUpdate(job) {
    if (!job || !job.url) return;
    overlayJobs.set(job.url, job);
    if (job.status === 'done') {
      const name = job.filename ? String(job.filename).split('/').pop() : '视频';
      setOverlayStatus('合并完成：' + name);
    } else if (job.status === 'error') {
      setOverlayStatus('合并失败：' + (job.error || '未知错误'), true);
    }
    if (overlayOpen) renderOverlay();
  }

  /* ------------------------------------------------------------------ */
  /* 消息处理                                                           */
  /* ------------------------------------------------------------------ */

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || typeof message.type !== 'string') return undefined;

    switch (message.type) {
      case 'md:ping':
        sendResponse({ ok: true });
        return undefined;

      case 'md:scanNow':
        scan()
          .then((items) => sendResponse({ items }))
          .catch(() => sendResponse({ items: [] }));
        return true;

      case 'md:downloadInPage':
        downloadInPage(message.url, message.filename)
          .then(() => sendResponse({ ok: true }))
          .catch((err) => sendResponse({ ok: false, error: (err && err.message) || String(err) }));
        return true;

      case 'md:toggleOverlay':
        toggleOverlay()
          .then((open) => sendResponse({ open }))
          .catch(() => sendResponse({ open: false }));
        return true;

      case 'md:preview':
        try {
          const opened = openPreviewItem(message.item);
          sendResponse(opened ? { ok: true } : { ok: false, error: '预览组件未就绪，请刷新页面后重试' });
        } catch (err) {
          sendResponse({ ok: false, error: (err && err.message) || String(err) });
        }
        return undefined;

      case 'md:previewClose':
        if (preview) preview.close();
        sendResponse({ ok: true });
        return undefined;

      case 'md:mediaUpdated':
        if (overlayOpen) scheduleOverlayRefresh();
        return undefined;

      case 'md:jobUpdate':
        handleJobUpdate(message.job);
        return undefined;

      default:
        return undefined;
    }
  });
})();
