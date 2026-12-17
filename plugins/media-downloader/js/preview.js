/**
 * 网页媒体下载器 - 媒体预览浮窗
 *
 * 侧边栏面板与页面悬浮面板共用：
 *  - 图片：滚轮 / 按钮缩放，拖动平移，双击在适应窗口与 2 倍之间切换
 *  - 视频 / 音频：使用原生控件播放
 *  - HLS 分片流与侧边栏内的 blob 资源给出下载或页面内预览提示
 *
 * 用法：
 *   const preview = window.createMediaPreview({ container, canPreviewBlob });
 *   preview.open(item);
 *   preview.close();
 */

(() => {
  if (window.createMediaPreview) return;

  const MIN_SCALE = 0.1;
  const MAX_SCALE = 8;
  /** 触屏设备：没有滚轮与 Esc，交互改为双指捏合 / 点击按钮 */
  const COARSE_POINTER =
    typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;

  const PREVIEW_CSS = `
    .mdp-root, .mdp-root * { box-sizing: border-box; }
    .mdp-root { position: fixed; inset: 0; z-index: 2147483647;
      font-family: -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; }
    .mdp-root[hidden] { display: none !important; }
    .mdp-root [hidden] { display: none !important; }
    .mdp-backdrop { position: absolute; inset: 0; background: rgba(2, 6, 23, .74); }
    .mdp-dialog {
      position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%);
      width: min(94vw, 980px); height: min(86vh, 780px); display: flex; flex-direction: column;
      background: #0b1220; color: #e2e8f0; border-radius: 16px; overflow: hidden;
      border: 1px solid rgba(148, 163, 184, .25); box-shadow: 0 30px 80px rgba(0, 0, 0, .55);
    }
    .mdp-head {
      display: flex; align-items: center; gap: 10px; padding: 12px 14px;
      border-bottom: 1px solid rgba(148, 163, 184, .18); background: rgba(15, 23, 42, .92);
    }
    .mdp-titles { flex: 1; min-width: 0; }
    .mdp-title { font-size: 13.5px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .mdp-sub { margin-top: 2px; font-size: 11.5px; color: #94a3b8; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .mdp-tools { display: flex; align-items: center; gap: 6px; flex: 0 0 auto; }
    .mdp-btn {
      border: 1px solid rgba(148, 163, 184, .3); background: rgba(148, 163, 184, .12);
      color: #e2e8f0; font-size: 12px; font-weight: 600; padding: 5px 9px; border-radius: 8px; cursor: pointer;
      display: inline-flex; align-items: center; justify-content: center;
    }
    .mdp-btn svg { width: 14px; height: 14px; display: block; }
    .mdp-btn[disabled] { opacity: .6; cursor: default; }
    .mdp-btn:hover { background: rgba(148, 163, 184, .24); }
    .mdp-btn.mdp-close { background: #2563eb; border-color: #2563eb; }
    .mdp-btn.mdp-close:hover { background: #1d4ed8; }
    .mdp-zoom { min-width: 42px; text-align: center; font-size: 11.5px; color: #94a3b8; }
    .mdp-body {
      position: relative; flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center;
      overflow: hidden; background: radial-gradient(circle at 50% 42%, #16233b, #070c16 78%);
    }
    .mdp-body img.mdp-image {
      max-width: 100%; max-height: 100%; transform-origin: center center;
      cursor: grab; touch-action: none; will-change: transform;
    }
    .mdp-body img.mdp-image:active { cursor: grabbing; }
    .mdp-body video { max-width: 100%; max-height: 100%; background: #000; border-radius: 8px; }
    .mdp-audio-wrap { display: flex; flex-direction: column; align-items: center; gap: 16px; padding: 20px; color: #cbd5e1; }
    .mdp-audio-wrap svg { width: 52px; height: 52px; color: #60a5fa; }
    .mdp-body audio { width: min(440px, 80vw); }
    .mdp-message { padding: 30px; text-align: center; color: #cbd5e1; font-size: 13px; line-height: 1.8; }
    .mdp-foot {
      padding: 8px 14px; font-size: 11.5px; color: #94a3b8;
      border-top: 1px solid rgba(148, 163, 184, .18);
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    @media (pointer: coarse) {
      /* 手机：预览铺满可视区，去掉居中留白与圆角 */
      .mdp-dialog {
        left: 0; top: 0; transform: none;
        width: 100%; height: 100%; border: 0; border-radius: 0;
      }
      .mdp-head {
        gap: 8px;
        padding: calc(10px + env(safe-area-inset-top, 0px)) 14px 10px;
      }
      .mdp-tools { gap: 4px; }
      .mdp-btn { padding: 8px 10px; font-size: 12.5px; }
      .mdp-btn svg { width: 16px; height: 16px; }
      .mdp-btn:hover { background: rgba(148, 163, 184, .12); }
      .mdp-btn.mdp-close:hover { background: #2563eb; }
      .mdp-body { overscroll-behavior: contain; }
      .mdp-foot {
        font-size: 11px;
        padding: 8px 14px calc(8px + env(safe-area-inset-bottom, 0px));
      }
      .mdp-audio-wrap audio { width: min(520px, 92vw); }
      /* 视频横屏：旋转整个弹窗模拟横屏（网页内无法锁定屏幕方向） */
      .mdp-root.is-rotated .mdp-dialog {
        left: 50%; top: 50%;
        width: 100vh; height: 100vw;
        width: 100dvh; height: 100dvw;
        transform: translate(-50%, -50%) rotate(90deg);
      }
    }
  `;

  const AUDIO_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M9 18V5l10-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="16" cy="16" r="3"/></svg>';
  const FIT_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/>' +
    '<path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/></svg>';
  const DOWNLOAD_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M12 3v12"/><path d="M7 10l5 5 5-5"/><path d="M4 20h16"/></svg>';
  const CLOSE_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">' +
    '<path d="M6 6l12 12M18 6L6 18"/></svg>';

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
      if (parsed.protocol === 'blob:' || parsed.protocol === 'data:') return '';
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

  window.createMediaPreview = function createMediaPreview(options = {}) {
    const container = options.container || document.body;
    const canPreviewBlob = options.canPreviewBlob !== false;
    const onError = typeof options.onError === 'function' ? options.onError : null;
    const onDownload = typeof options.onDownload === 'function' ? options.onDownload : null;

    function reportError(item) {
      if (!onError || !item) return;
      try {
        onError(item);
      } catch {
        // 忽略上报异常
      }
    }

    const style = document.createElement('style');
    style.textContent = PREVIEW_CSS;
    container.appendChild(style);

    const root = document.createElement('div');
    root.className = 'mdp-root';
    root.hidden = true;
    root.innerHTML =
      '<div class="mdp-backdrop" data-mdp="close"></div>' +
      '<div class="mdp-dialog" role="dialog" aria-modal="true">' +
      '  <div class="mdp-head">' +
      '    <div class="mdp-titles">' +
      '      <div class="mdp-title" data-mdp="title">预览</div>' +
      '      <div class="mdp-sub" data-mdp="sub"></div>' +
      '    </div>' +
      '    <div class="mdp-tools">' +
      '      <button class="mdp-btn" data-mdp="zoom-out" title="缩小" hidden>−</button>' +
      '      <span class="mdp-zoom" data-mdp="zoom" hidden>100%</span>' +
      '      <button class="mdp-btn" data-mdp="zoom-in" title="放大" hidden>＋</button>' +
      '      <button class="mdp-btn" data-mdp="zoom-reset" title="适应窗口" hidden>' + FIT_ICON + '</button>' +
      '      <button class="mdp-btn" data-mdp="rotate" title="横屏播放" hidden>横屏</button>' +
      '      <button class="mdp-btn mdp-download" data-mdp="download" title="下载" hidden>' + DOWNLOAD_ICON + '</button>' +
      '      <button class="mdp-btn mdp-close" data-mdp="close" title="关闭（Esc）">' + CLOSE_ICON + '</button>' +
      '    </div>' +
      '  </div>' +
      '  <div class="mdp-body" data-mdp="body"></div>' +
      '  <div class="mdp-foot" data-mdp="foot">提示：按 Esc 或点击关闭退出预览</div>' +
      '</div>';
    container.appendChild(root);

    const bodyEl = root.querySelector('[data-mdp="body"]');
    const titleEl = root.querySelector('[data-mdp="title"]');
    const subEl = root.querySelector('[data-mdp="sub"]');
    const footEl = root.querySelector('[data-mdp="foot"]');
    const zoomEl = root.querySelector('[data-mdp="zoom"]');
    const zoomButtons = [...root.querySelectorAll('[data-mdp="zoom-out"], [data-mdp="zoom-in"], [data-mdp="zoom-reset"]')];
    const rotateBtn = root.querySelector('[data-mdp="rotate"]');
    const downloadBtn = root.querySelector('[data-mdp="download"]');
    let currentItem = null;
    let downloadTimer = null;

    let imageEl = null;
    let mediaEl = null;
    let fitScale = 1;
    let scale = 1;
    let offsetX = 0;
    let offsetY = 0;
    let dragging = null;

    function setZoomVisible(visible) {
      zoomButtons.forEach((button) => {
        button.hidden = !visible;
      });
      zoomEl.hidden = !visible;
    }

    function applyTransform() {
      if (!imageEl) return;
      imageEl.style.transform = 'translate(' + offsetX + 'px, ' + offsetY + 'px) scale(' + scale + ')';
      zoomEl.textContent = Math.round(scale * 100) + '%';
    }

    function zoomBy(factor) {
      if (!imageEl) return;
      scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale * factor));
      applyTransform();
    }

    function resetZoom() {
      if (!imageEl) return;
      scale = fitScale;
      offsetX = 0;
      offsetY = 0;
      applyTransform();
    }

    /** 视频横屏：旋转整个弹窗，规避网页内不能锁定屏幕方向的限制 */
    function setRotated(on) {
      root.classList.toggle('is-rotated', on);
      rotateBtn.textContent = on ? '竖屏' : '横屏';
      rotateBtn.title = on ? '恢复竖屏' : '横屏播放';
    }

    function clearMedia() {
      if (mediaEl) {
        try {
          mediaEl.pause();
        } catch {
          // 忽略
        }
        mediaEl.removeAttribute('src');
        try {
          mediaEl.load();
        } catch {
          // 忽略
        }
      }
      mediaEl = null;
      imageEl = null;
      dragging = null;
      bodyEl.innerHTML = '';
      offsetX = 0;
      offsetY = 0;
      scale = 1;
      fitScale = 1;
      setZoomVisible(false);
    }

    function showMessage(text) {
      bodyEl.innerHTML = '<div class="mdp-message"></div>';
      bodyEl.firstChild.textContent = text;
      setZoomVisible(false);
      imageEl = null;
    }

    /** 底部提示文案：触屏与桌面分别给出对应操作说明 */
    function footHint() {
      return COARSE_POINTER
        ? '提示：双指捏合缩放，点「关闭」或遮罩退出预览'
        : '提示：按 Esc 或点击关闭退出预览';
    }

    /** 播放，并在自动播放被拦截时提示用户手动点击 */
    function playWithHint(media) {
      media.addEventListener('playing', () => {
        if (!root.hidden) footEl.textContent = footHint();
      });
      media.play().catch(() => {
        footEl.textContent = '自动播放被浏览器拦截，请点击播放按钮开始播放';
      });
    }

    /** 按容器可视区重算「适应窗口」比例（横竖屏切换、视口变化后复用） */
    function fitToBody(img) {
      fitScale = Math.min(
        1,
        (bodyEl.clientWidth - 28) / Math.max(1, img.naturalWidth || 0),
        (bodyEl.clientHeight - 28) / Math.max(1, img.naturalHeight || 0)
      );
      if (!(fitScale > 0)) fitScale = 1;
    }

    function bindImage(img, item) {
      img.addEventListener('load', () => {
        fitToBody(img);
        scale = fitScale;
        offsetX = 0;
        offsetY = 0;
        setZoomVisible(true);
        applyTransform();
      });
      img.addEventListener('error', () => {
        reportError(item);
        showMessage('图片加载失败：可能受防盗链限制，或该地址需要登录。可以尝试直接下载。');
      });
      img.addEventListener(
        'wheel',
        (event) => {
          event.preventDefault();
          event.stopPropagation();
          zoomBy(event.deltaY < 0 ? 1.15 : 0.87);
        },
        { passive: false }
      );
      if (!COARSE_POINTER) {
        img.addEventListener('dblclick', () => {
          if (scale > fitScale * 1.5) {
            resetZoom();
            return;
          }
          scale = Math.min(MAX_SCALE, fitScale * 2);
          offsetX = 0;
          offsetY = 0;
          applyTransform();
        });
      }

      const touches = new Map();
      let pinch = null;

      const touchDistance = () => {
        const points = [...touches.values()];
        if (points.length < 2) return 0;
        return Math.max(1, Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y));
      };

      img.addEventListener('pointerdown', (event) => {
        if (event.pointerType === 'touch') {
          touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
          if (touches.size === 2) {
            // 第二根手指落下：切换为双指缩放，停止平移
            dragging = null;
            pinch = { distance: touchDistance(), scale };
            event.preventDefault();
            return;
          }
          if (touches.size > 2) return;
        }

        if (event.button !== 0) return;
        event.preventDefault();
        dragging = { x: event.clientX, y: event.clientY, ox: offsetX, oy: offsetY };
        img.setPointerCapture(event.pointerId);
        img.style.cursor = 'grabbing';
      });
      img.addEventListener('pointermove', (event) => {
        if (event.pointerType === 'touch' && touches.has(event.pointerId)) {
          touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
        }
        if (pinch) {
          if (touches.size < 2) return;
          const distance = touchDistance();
          scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, pinch.scale * (distance / pinch.distance)));
          applyTransform();
          return;
        }
        if (!dragging) return;
        offsetX = dragging.ox + (event.clientX - dragging.x);
        offsetY = dragging.oy + (event.clientY - dragging.y);
        applyTransform();
      });
      const stopDrag = (event) => {
        if (touches.delete(event.pointerId) && touches.size < 2) pinch = null;
        if (!dragging) return;
        dragging = null;
        img.style.cursor = 'grab';
        try {
          img.releasePointerCapture(event.pointerId);
        } catch {
          // 忽略
        }
      };
      img.addEventListener('pointerup', stopDrag);
      img.addEventListener('pointercancel', stopDrag);
    }

    function openImage(item) {
      const img = document.createElement('img');
      img.className = 'mdp-image';
      img.alt = '';
      img.decoding = 'async';
      img.referrerPolicy = 'no-referrer';
      img.src = item.thumb || item.url;
      bindImage(img, item);
      imageEl = img;
      bodyEl.appendChild(img);
    }

    function openVideo(item) {
      if (COARSE_POINTER) rotateBtn.hidden = false;
      const video = document.createElement('video');
      video.controls = true;
      video.autoplay = true;
      video.playsInline = true;
      video.src = item.url;
      video.addEventListener('error', () => {
        reportError(item);
        showMessage('视频加载失败：可能受防盗链限制或格式不受支持。可以尝试直接下载后播放。');
      });
      bodyEl.appendChild(video);
      mediaEl = video;
      playWithHint(video);
    }

    function openAudio(item) {
      const wrap = document.createElement('div');
      wrap.className = 'mdp-audio-wrap';
      wrap.innerHTML = AUDIO_ICON;
      const audio = document.createElement('audio');
      audio.controls = true;
      audio.autoplay = true;
      audio.src = item.url;
      audio.addEventListener('error', () => {
        reportError(item);
        showMessage('音频加载失败：可能受防盗链限制或格式不受支持。可以尝试直接下载后播放。');
      });
      wrap.appendChild(audio);
      bodyEl.appendChild(wrap);
      mediaEl = audio;
      playWithHint(audio);
    }

    async function downloadCurrent() {
      if (!onDownload || !currentItem || downloadBtn.disabled) return;
      const item = currentItem;
      if (downloadTimer) {
        clearTimeout(downloadTimer);
        downloadTimer = null;
      }
      downloadBtn.disabled = true;
      downloadBtn.title = '准备中';
      try {
        const response = await onDownload(item);
        if (currentItem !== item) return;
        const name = item.title || fileNameOf(item.url) || '媒体文件';
        footEl.textContent = '已开始下载：' + name;
        downloadTimer = setTimeout(() => {
          downloadTimer = null;
          downloadBtn.disabled = false;
          downloadBtn.title = '下载';
        }, 1600);
      } catch (err) {
        if (currentItem !== item) return;
        downloadBtn.disabled = false;
        downloadBtn.title = '下载';
        footEl.textContent = '下载失败：' + ((err && err.message) || err);
      }
    }

    function open(item) {
      if (!item || !item.url) return;
      clearMedia();
      setRotated(false);
      rotateBtn.hidden = true;
      if (downloadTimer) {
        clearTimeout(downloadTimer);
        downloadTimer = null;
      }
      downloadBtn.disabled = false;
      downloadBtn.title = '下载';
      downloadBtn.hidden = !onDownload;
      currentItem = item;

      const name = item.title || fileNameOf(item.url) || '媒体预览';
      titleEl.textContent = name;
      subEl.textContent = [
        hostOf(item.url),
        formatBytes(item.size),
        item.hls ? 'HLS 流' : '',
        item.blob ? '页面内资源' : '',
      ]
        .filter(Boolean)
        .join(' · ');
      footEl.textContent = footHint();
      root.hidden = false;

      if (item.hls) {
        showMessage('HLS 分片流暂不支持在线预览。请点击「下载」，合并完成后再播放。');
        return;
      }

      if (item.blob && !canPreviewBlob) {
        showMessage('这是网页内部的 blob 资源，无法在侧边栏直接播放。请在网页上的媒体悬浮面板中预览。');
        return;
      }

      if (item.kind === 'image') openImage(item);
      else if (item.kind === 'audio') openAudio(item);
      else openVideo(item);
    }

    function close() {
      clearMedia();
      setRotated(false);
      rotateBtn.hidden = true;
      currentItem = null;
      if (downloadTimer) {
        clearTimeout(downloadTimer);
        downloadTimer = null;
      }
      downloadBtn.hidden = true;
      root.hidden = true;
      titleEl.textContent = '预览';
      subEl.textContent = '';
    }

    root.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target.closest('[data-mdp]') : null;
      if (!target) return;
      const action = target.getAttribute('data-mdp');
      if (action === 'close') close();
      else if (action === 'zoom-in') zoomBy(1.25);
      else if (action === 'zoom-out') zoomBy(0.8);
      else if (action === 'zoom-reset') resetZoom();
      else if (action === 'rotate') setRotated(!root.classList.contains('is-rotated'));
      else if (action === 'download') downloadCurrent();
      else if (action === 'body') {
        // 点击空白区域不做处理，避免误关
      }
    });

    window.addEventListener('resize', () => {
      if (root.hidden || !imageEl) return;
      // 仅当仍处于「适应窗口」状态时跟随横竖屏 / 视口变化，保留用户手动缩放的结果
      if (Math.abs(scale - fitScale) > 0.001) return;
      fitToBody(imageEl);
      scale = fitScale;
      offsetX = 0;
      offsetY = 0;
      applyTransform();
    });

    document.addEventListener(
      'keydown',
      (event) => {
        if (root.hidden) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          close();
          return;
        }
        if (!imageEl) return;
        if (event.key === '+' || event.key === '=') {
          event.preventDefault();
          zoomBy(1.25);
        } else if (event.key === '-') {
          event.preventDefault();
          zoomBy(0.8);
        }
      },
      true
    );

    return {
      open,
      close,
      isOpen: () => !root.hidden,
    };
  };
})();
