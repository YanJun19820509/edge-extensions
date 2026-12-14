/**
 * 网页媒体下载器 - 后台 Service Worker
 *
 * 职责：
 *  1. 通过 webRequest 嗅探页面加载的图片 / 音频 / 视频 / m3u8 资源
 *  2. 汇总内容脚本上报的页面内媒体（含 blob 视频）
 *  3. 调度下载：直链走 chrome.downloads，blob/data 交回页面内下载，HLS 交给 offscreen 合并
 *  4. 右键菜单、快捷键、角标计数、吸附在浏览器右侧的面板窗口
 */

const STORE = {
  media: 'md:media:',
  scan: 'md:scan:',
};

/** 移动端（Edge / Chrome Android）缺少较多桌面专属 API，用空事件兜底避免顶层注册抛错 */
const NOOP_EVENT = {
  addListener() {},
  removeListener() {},
  hasListener() {
    return false;
  },
};

/** 安全读取 chrome 上的可选 API，缺失时返回 undefined */
function optionalApi(path) {
  try {
    return path.split('.').reduce((obj, key) => (obj == null ? undefined : obj[key]), chrome);
  } catch {
    return undefined;
  }
}

const MAX_NETWORK_PER_TAB = 800;
const MAX_SCAN_PER_FRAME = 400;
const FLUSH_DELAY = 400;

const IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp|avif|bmp|svg|ico)(?:[?#]|$)/i;
const AUDIO_EXT_RE = /\.(?:mp3|m4a|aac|ogg|oga|opus|wav|flac|weba)(?:[?#]|$)/i;
const VIDEO_EXT_RE = /\.(?:mp4|m4v|webm|mov|mkv|avi)(?:[?#]|$)/i;
/** 常见的埋点/统计像素图特征 */
const JUNK_IMAGE_RE = /(?:^|[/?&._-])(?:c\.gif|pixel|beacon|spacer|transparent|1x1|served)(?:[/?&._-]|$)/i;
const IMAGE_FILE_RE = /\.(?:png|jpe?g|gif|webp|avif|svg|bmp|ico)(?:[?#]|$)/i;

const ALLOWED_EXTS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'svg', 'ico',
  'mp4', 'm4v', 'webm', 'mov', 'mkv', 'avi', 'ts',
  'mp3', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'wav', 'flac', 'weba',
]);

const MIME_EXT = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/avif': '.avif',
  'image/svg+xml': '.svg',
  'image/bmp': '.bmp',
  'image/x-icon': '.ico',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
  'video/x-matroska': '.mkv',
  'audio/mpeg': '.mp3',
  'audio/mp4': '.m4a',
  'audio/aac': '.aac',
  'audio/ogg': '.ogg',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/flac': '.flac',
  'audio/webm': '.weba',
};

/** tabId -> 网络嗅探结果 */
const mediaCache = new Map();
/** tabId -> Map(frameId -> 页面扫描结果) */
const scanCache = new Map();
/** tabId -> Map(frameId -> { docId, timeOrigin })，用于识别迟到的旧文档消息 */
const docState = new Map();
/** tabId -> 当前顶层文档 ID */
const mainDoc = new Map();
/** tabId -> Map(frameId -> 文档 ID)，用于过滤旧文档迟到的网络请求 */
const frameDocs = new Map();
/** tabId -> Map(url -> 首次发现时间)，保证列表顺序稳定，不被预览等重复请求打乱 */
const firstSeen = new Map();
/** tabId -> Map(url -> { preview, unsupported, download })，记录预览/下载失败情况 */
const failureState = new Map();
/** downloadId -> { tabId, url }，用于跟踪浏览器下载失败 */
const downloadJobs = new Map();
const tabLoading = new Map();
/** tabId -> 清理缓存中的等待锁，避免清理与重新加载竞态 */
const clearLocks = new Map();
const dirtyTabs = new Set();
const notifyTimers = new Map();
/** jobId -> HLS 任务 */
const jobs = new Map();

let flushTimer = null;
let creatingOffscreen = null;
/** 串行化 storage.session 写入，避免旧写入在清理之后落盘 */
let storageQueue = Promise.resolve();

/* ------------------------------------------------------------------ */
/* 工具函数                                                           */
/* ------------------------------------------------------------------ */

function headerValue(headers, name) {
  const target = name.toLowerCase();
  const hit = headers.find((h) => String(h.name || '').toLowerCase() === target);
  return hit ? hit.value || '' : '';
}

function hashUrl(url) {
  let hash = 0;
  for (let i = 0; i < url.length; i++) {
    hash = (hash * 31 + url.charCodeAt(i)) | 0;
  }
  return (hash >>> 0).toString(36);
}

function basenameOf(url) {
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

function classify(url, contentType) {
  const mime = String(contentType || '').split(';')[0].trim().toLowerCase();

  // 过滤 HLS / DASH 分片，避免把成百上千个分片当成独立视频列出来
  if (/\.(?:ts|m4s|aac)(?:[?#]|$)/i.test(url)) return null;
  if (/(?:seg|segment|chunk|frag|part)[-_]?\d+/i.test(url) && /\.(?:mp4|m4a|aac|ts|m4s)(?:[?#]|$)/i.test(url)) {
    return null;
  }

  if (mime === 'application/vnd.apple.mpegurl' || mime === 'application/x-mpegurl' || /\.m3u8(?:[?#]|$)/i.test(url)) {
    return { kind: 'video', hls: true, mime: mime || 'application/vnd.apple.mpegurl' };
  }
  if (/^image\//.test(mime)) return { kind: 'image', hls: false, mime };
  if (/^audio\//.test(mime)) return { kind: 'audio', hls: false, mime };
  if (/^video\//.test(mime)) return { kind: 'video', hls: false, mime };
  if (!mime || mime === 'application/octet-stream' || mime === 'binary/octet-stream') {
    if (VIDEO_EXT_RE.test(url)) return { kind: 'video', hls: false, mime };
    if (AUDIO_EXT_RE.test(url)) return { kind: 'audio', hls: false, mime };
    if (IMAGE_EXT_RE.test(url)) return { kind: 'image', hls: false, mime };
  }
  return null;
}

function safeBaseName(item) {
  let name = item && item.title ? String(item.title).trim() : '';
  if (!name) name = basenameOf(item ? item.url : '');
  name = name
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .slice(0, 80);
  if (!name) {
    name = item && item.kind === 'image' ? 'image' : item && item.kind === 'audio' ? 'audio' : 'video';
  }
  return name;
}

function extensionFor(item) {
  const mime = String((item && item.mime) || '').toLowerCase();
  if (MIME_EXT[mime]) return MIME_EXT[mime];
  const match = /\.([a-z0-9]{2,5})(?:[?#]|$)/i.exec((item && item.url) || '');
  if (match && ALLOWED_EXTS.has(match[1].toLowerCase())) return '.' + match[1].toLowerCase();
  if (item && item.kind === 'image') return '.jpg';
  if (item && item.kind === 'audio') return '.mp3';
  return '.mp4';
}

function filenameFor(item) {
  return `media-downloader/${safeBaseName(item)}${extensionFor(item)}`;
}

/* ------------------------------------------------------------------ */
/* 缓存与持久化                                                       */
/* ------------------------------------------------------------------ */

function ensureTab(tabId) {
  if (mediaCache.has(tabId) && scanCache.has(tabId)) return Promise.resolve();
  if (tabLoading.has(tabId)) return tabLoading.get(tabId);

  const task = (async () => {
    const lock = clearLocks.get(tabId);
    if (lock) await lock.catch(() => {});
    if (mediaCache.has(tabId) && scanCache.has(tabId)) return;

    const keys = [STORE.media + tabId, STORE.scan + tabId];
    const stored = await chrome.storage.session.get(keys);
    if (!mediaCache.has(tabId)) {
      mediaCache.set(tabId, Array.isArray(stored[keys[0]]) ? stored[keys[0]] : []);
    }
    if (!scanCache.has(tabId)) {
      const frames = stored[keys[1]] && typeof stored[keys[1]] === 'object' ? stored[keys[1]] : {};
      const map = new Map();
      for (const [frameId, items] of Object.entries(frames)) {
        if (Array.isArray(items)) map.set(Number(frameId), items);
      }
      scanCache.set(tabId, map);
    }
  })().finally(() => tabLoading.delete(tabId));

  tabLoading.set(tabId, task);
  return task;
}

function markDirty(tabId) {
  dirtyTabs.add(tabId);
  if (flushTimer) return;
  flushTimer = setTimeout(flushDirty, FLUSH_DELAY);
}

function enqueueStorageWrite(task) {
  storageQueue = storageQueue.then(task, task).catch(() => {});
  return storageQueue;
}

async function flushDirty() {
  flushTimer = null;
  const tabs = [...dirtyTabs];
  dirtyTabs.clear();
  const patch = {};
  for (const tabId of tabs) {
    if (mediaCache.has(tabId)) patch[STORE.media + tabId] = mediaCache.get(tabId);
    const frames = scanCache.get(tabId);
    if (frames) patch[STORE.scan + tabId] = Object.fromEntries(frames.entries());
  }
  if (!Object.keys(patch).length) return;
  await enqueueStorageWrite(() => chrome.storage.session.set(patch));
}

function scheduleNotify(tabId) {
  if (notifyTimers.has(tabId)) return;
  notifyTimers.set(
    tabId,
    setTimeout(async () => {
      notifyTimers.delete(tabId);
      try {
        await chrome.tabs.sendMessage(tabId, { type: 'md:mediaUpdated' });
      } catch {
        // 页面没有内容脚本时忽略
      }
      chrome.runtime.sendMessage({ type: 'md:mediaUpdated', tabId }).catch(() => {});
      updateBadge(tabId);
    }, 500)
  );
}

async function updateBadge(tabId) {
  try {
    const items = await collectItems(tabId);
    const text = items.length > 99 ? '99+' : items.length ? String(items.length) : '';
    await chrome.action.setBadgeText({ tabId, text });
  } catch {
    // 忽略
  }
}

async function addNetworkMedia(tabId, entry) {
  await ensureTab(tabId);
  const list = mediaCache.get(tabId);
  if (!Array.isArray(list)) return;
  const existing = list.find((item) => item.url === entry.url);
  if (existing) {
    if (entry.size) existing.size = entry.size;
    if (entry.mime) existing.mime = entry.mime;
    if (entry.hls) existing.hls = true;
  } else {
    if (list.length >= MAX_NETWORK_PER_TAB) list.shift();
    list.push({
      id: 'n' + Math.random().toString(36).slice(2, 10),
      ts: Date.now(),
      ...entry,
    });
  }
  markDirty(tabId);
  scheduleNotify(tabId);
}

function sanitizeScanItems(items, frameId) {
  const clean = [];
  for (const raw of Array.isArray(items) ? items : []) {
    if (!raw || typeof raw.url !== 'string') continue;
    if (!/^(https?:|data:|blob:)/i.test(raw.url)) continue;
    if (raw.url.length > 3_000_000) continue;
    const kind = ['image', 'audio', 'video'].includes(raw.kind) ? raw.kind : 'image';
    clean.push({
      id: 's' + hashUrl(raw.url),
      url: raw.url,
      kind,
      hls: /\.m3u8(?:[?#]|$)/i.test(raw.url),
      title: raw.title ? String(raw.title).slice(0, 120) : '',
      width: Number(raw.width) || 0,
      height: Number(raw.height) || 0,
      thumb: typeof raw.thumb === 'string' && !raw.thumb.startsWith('blob:') ? raw.thumb : '',
      frameId: Number.isInteger(frameId) ? frameId : 0,
      from: 'page',
      ts: Date.now(),
    });
    if (clean.length >= MAX_SCAN_PER_FRAME) break;
  }
  return clean;
}

async function saveScan(tabId, frameId, items, meta = {}) {
  await ensureTab(tabId);

  const frames = scanCache.get(tabId) || new Map();
  scanCache.set(tabId, frames);

  const states = docState.get(tabId) || new Map();
  docState.set(tabId, states);

  const docId = typeof meta.docId === 'string' ? meta.docId : '';
  const timeOrigin = Number(meta.timeOrigin) || 0;

  // 顶层文档已切换后，旧文档迟到的扫描消息直接丢弃
  if (docId) {
    if (frameId === 0) {
      const currentMain = mainDoc.get(tabId);
      if (currentMain && docId !== currentMain) return;
    } else {
      const frames = frameDocs.get(tabId);
      const currentFrame = frames && frames.get(frameId);
      if (currentFrame && docId !== currentFrame) return;
    }
  }

  const previous = states.get(frameId);

  // 旧文档迟到的消息：message 携带的 timeOrigin 比当前文档更早，直接丢弃
  if (previous && previous.timeOrigin && timeOrigin && timeOrigin < previous.timeOrigin) {
    return;
  }

  const isNewDocument =
    !previous ||
    (!!docId && !!previous.docId && docId !== previous.docId) ||
    (!!timeOrigin && !!previous.timeOrigin && timeOrigin > previous.timeOrigin);

  if (isNewDocument) {
    // 顶层文档切换：清掉旧文档残留的子 frame 扫描结果
    if (frameId === 0) {
      for (const key of [...frames.keys()]) {
        if (key !== 0) frames.delete(key);
      }
    }
    // 清掉属于旧文档的嗅探资源，避免带 token / blob 的地址重复累积
    const mediaList = mediaCache.get(tabId);
    if (mediaList && docId) {
      for (let i = mediaList.length - 1; i >= 0; i--) {
        const entry = mediaList[i];
        const entryFrame = entry.frameId || 0;
        if (entry.documentId && entry.documentId !== docId && (frameId === 0 || entryFrame === frameId)) {
          mediaList.splice(i, 1);
        }
      }
    }
  }

  states.set(frameId, { docId, timeOrigin });

  const clean = sanitizeScanItems(items, frameId);
  if (clean.length) frames.set(frameId, clean);
  else frames.delete(frameId);
  markDirty(tabId);
  scheduleNotify(tabId);
}

function markFailure(tabId, url, type) {
  if (tabId == null || !url) return;
  let map = failureState.get(tabId);
  if (!map) {
    map = new Map();
    failureState.set(tabId, map);
  }
  const state = map.get(url) || { preview: false, unsupported: false, download: false };
  if (type === 'preview') state.preview = true;
  else if (type === 'unsupported') state.unsupported = true;
  else if (type === 'download') state.download = true;
  map.set(url, state);
  scheduleNotify(tabId);
}

function isHiddenByFailure(tabId, url, failures) {
  if (!failures) return false;
  const state = failures.get(url);
  if (!state) return false;
  // 预览失败一律剔除；HLS 本身不支持预览，只有下载也失败时才剔除
  return state.preview || (state.unsupported && state.download);
}

/** 归一化后的下载地址：去掉 hash；有文件扩展名时忽略 query（同一文件的不同缓存参数） */
function normalizedUrlKey(url) {
  try {
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol)) return url;
    const base = (parsed.pathname.split('/').pop() || '').toLowerCase();
    const hasExt = /\.[a-z0-9]{2,5}$/i.test(base);
    return parsed.origin.toLowerCase() + parsed.pathname + (hasExt ? '' : parsed.search);
  } catch {
    return url;
  }
}

/** 资源文件名，用于同名校验 */
function fileNameKey(url) {
  try {
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol)) return '';
    const base = (parsed.pathname.split('/').pop() || '').trim().toLowerCase();
    if (!base || base === '/') return '';
    return base;
  } catch {
    return '';
  }
}

/** 埋点像素图 / 极小占位图：对下载没有意义，直接不展示 */
function isJunkImage(item) {
  if (item.kind !== 'image') return false;
  const url = item.url || '';
  if (item.width > 0 && item.height > 0 && item.width <= 2 && item.height <= 2) return true;
  if (JUNK_IMAGE_RE.test(url)) return true;
  const size = Number(item.size) || 0;
  if (size > 0 && size <= 1024 && !IMAGE_FILE_RE.test(url)) return true;
  return false;
}

async function collectItems(tabId) {
  await ensureTab(tabId);

  const merged = new Map();
  const register = (item, source) => {
    const previous = merged.get(item.url);
    if (!previous) {
      merged.set(item.url, { ...item, sources: [source] });
      return;
    }
    if (!previous.sources.includes(source)) previous.sources.push(source);
    if (item.size && !previous.size) previous.size = item.size;
    if (item.hls) previous.hls = true;
    if (!previous.mime && item.mime) previous.mime = item.mime;
    if (!previous.width && item.width) {
      previous.width = item.width;
      previous.height = item.height || 0;
    }
    if (!previous.title && item.title) previous.title = item.title;
    if (!previous.thumb && item.thumb) previous.thumb = item.thumb;
    if (previous.frameId == null && item.frameId != null) previous.frameId = item.frameId;
  };

  for (const items of (scanCache.get(tabId) || new Map()).values()) {
    for (const item of items) register(item, 'page');
  }
  for (const item of mediaCache.get(tabId) || []) register(item, 'network');

  let seenMap = firstSeen.get(tabId);
  if (!seenMap) {
    seenMap = new Map();
    firstSeen.set(tabId, seenMap);
  }
  const now = Date.now();
  const failures = failureState.get(tabId);

  const order = { video: 0, audio: 1, image: 2 };
  const seenUrlKeys = new Set();
  const seenNames = new Set();
  const visible = [];
  for (const item of merged.values()) {
    if (!(Number(item.size) > 0)) continue;
    if (isJunkImage(item)) continue;
    if (isHiddenByFailure(tabId, item.url, failures)) continue;
    const urlKey = normalizedUrlKey(item.url);
    const nameKey = fileNameKey(item.url);
    if (seenUrlKeys.has(urlKey)) continue;
    if (nameKey && seenNames.has(nameKey)) continue;
    seenUrlKeys.add(urlKey);
    if (nameKey) seenNames.add(nameKey);
    visible.push(item);
  }

  return visible
    .map((item) => {
      if (!seenMap.has(item.url)) seenMap.set(item.url, now);
      return {
        ...item,
        id: item.id || 'i' + hashUrl(item.url),
        blob: item.url.startsWith('blob:') || item.url.startsWith('data:'),
        thumb: item.kind === 'image' && /^https?:/i.test(item.url) ? item.url : item.thumb || '',
        orderTs: seenMap.get(item.url),
      };
    })
    .sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9) || (b.orderTs || 0) - (a.orderTs || 0));
}

async function clearTab(tabId) {
  mediaCache.delete(tabId);
  scanCache.delete(tabId);
  docState.delete(tabId);
  firstSeen.delete(tabId);
  failureState.delete(tabId);
  dirtyTabs.delete(tabId);
  const timer = notifyTimers.get(tabId);
  if (timer) {
    clearTimeout(timer);
    notifyTimers.delete(tabId);
  }

  // 当前标签页已从 dirtyTabs 移除，先把其他标签页挂起的写入落盘，再清空本标签页缓存；
  // 清理期间新的加载会等待这个锁，避免把旧数据重新读回内存
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }

  const removal = (async () => {
    await flushDirty().catch(() => {});
    await enqueueStorageWrite(() =>
      chrome.storage.session.remove([STORE.media + tabId, STORE.scan + tabId])
    );
    try {
      await chrome.action.setBadgeText({ tabId, text: '' });
    } catch {
      // 忽略
    }
  })();

  clearLocks.set(tabId, removal);
  removal.finally(() => {
    if (clearLocks.get(tabId) === removal) clearLocks.delete(tabId);
  });
  await removal;
}

/* ------------------------------------------------------------------ */
/* 网络嗅探                                                           */
/* ------------------------------------------------------------------ */

(optionalApi('webRequest.onHeadersReceived') || NOOP_EVENT).addListener(
  (details) => {
    if (details.tabId == null || details.tabId < 0) return;
    if (!/^https?:/i.test(details.url)) return;

    // 过滤旧文档迟到的请求，避免刷新后旧资源回灌
    const frameId = details.frameId || 0;
    const documentId = details.documentId || '';
    if (documentId) {
      if (frameId === 0) {
        const current = mainDoc.get(details.tabId);
        if (current && current !== documentId) return;
      } else {
        const frames = frameDocs.get(details.tabId);
        const current = frames && frames.get(frameId);
        if (current && current !== documentId) return;
      }
    }

    const headers = details.responseHeaders || [];
    const contentType = headerValue(headers, 'content-type');
    const contentLength = Number(headerValue(headers, 'content-length')) || 0;
    const info = classify(details.url, contentType);
    if (!info) return;
    addNetworkMedia(details.tabId, {
      url: details.url,
      kind: info.kind,
      mime: info.mime,
      hls: info.hls,
      size: contentLength,
      frameId,
      documentId,
    }).catch(() => {});
  },
  { urls: ['<all_urls>'], types: ['image', 'media', 'xmlhttprequest', 'other', 'object'] },
  ['responseHeaders']
);

/* ------------------------------------------------------------------ */
/* 文档生命周期：顶层提交时整体清空，子框架提交时清理该框架旧数据     */
/* ------------------------------------------------------------------ */

function pruneFrame(tabId, frameId, documentId) {
  const frames = scanCache.get(tabId);
  if (frames) frames.delete(frameId);
  const list = mediaCache.get(tabId);
  if (Array.isArray(list)) {
    for (let i = list.length - 1; i >= 0; i--) {
      const entry = list[i];
      if ((entry.frameId || 0) === frameId && entry.documentId && entry.documentId !== documentId) {
        list.splice(i, 1);
      }
    }
  }
  markDirty(tabId);
  scheduleNotify(tabId);
}

(optionalApi('webNavigation.onCommitted') || NOOP_EVENT).addListener((details) => {
  if (details.tabId == null || details.tabId < 0) return;
  if (!/^(https?|file):/i.test(details.url || '')) return;

  if (details.frameId === 0) {
    mainDoc.set(details.tabId, details.documentId || '');
    frameDocs.delete(details.tabId);
    clearTab(details.tabId);
    return;
  }

  const frames = frameDocs.get(details.tabId) || new Map();
  frames.set(details.frameId, details.documentId || '');
  frameDocs.set(details.tabId, frames);
  pruneFrame(details.tabId, details.frameId, details.documentId || '');
});

/* ------------------------------------------------------------------ */
/* 内容脚本通信                                                       */
/* ------------------------------------------------------------------ */

async function ensureContentScript(tabId) {
  try {
    const result = await chrome.tabs.sendMessage(tabId, { type: 'md:ping' }, { frameId: 0 });
    if (result && result.ok) return true;
  } catch {
    // 未注入时手动注入一次（扩展安装前的标签页 / 新页面）
  }
  try {
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      files: ['js/preview.js', 'content/scan.js'],
    });
  } catch {
    return false;
  }
  await new Promise((resolve) => setTimeout(resolve, 150));
  try {
    const result = await chrome.tabs.sendMessage(tabId, { type: 'md:ping' }, { frameId: 0 });
    return !!(result && result.ok);
  } catch {
    return false;
  }
}

async function scanTab(tabId) {
  const ready = await ensureContentScript(tabId);
  if (ready) {
    try {
      await chrome.tabs.sendMessage(tabId, { type: 'md:scanNow' });
    } catch {
      // 忽略个别框架无响应
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return collectItems(tabId);
}

async function toggleOverlay(tabId) {
  if (tabId == null) throw new Error('缺少标签页信息');
  const ready = await ensureContentScript(tabId);
  if (!ready) throw new Error('当前页面不支持媒体面板');
  const result = await chrome.tabs.sendMessage(tabId, { type: 'md:toggleOverlay' }, { frameId: 0 });
  return { ok: true, open: !!(result && result.open) };
}

async function previewItem(tabId, item) {
  if (!item || !item.url) throw new Error('缺少媒体地址');
  if (tabId == null) throw new Error('缺少标签页信息');
  const ready = await ensureContentScript(tabId);
  if (!ready) throw new Error('当前页面不支持预览（浏览器内部页或未授权访问页面）');
  let result;
  try {
    result = await chrome.tabs.sendMessage(tabId, { type: 'md:preview', item }, { frameId: 0 });
  } catch (err) {
    const message = (err && err.message) || String(err);
    if (/Receiving end does not exist|message port closed/i.test(message)) {
      throw new Error('页面脚本未就绪，请刷新当前网页后重试');
    }
    throw err;
  }
  if (!result) throw new Error('页面脚本未就绪，请刷新当前网页后重试');
  if (!result.ok) throw new Error(result.error || '无法打开预览');
  return { ok: true };
}

/* ------------------------------------------------------------------ */
/* 下载调度                                                           */
/* ------------------------------------------------------------------ */

async function handleDownload(item, tabId) {
  if (!item || typeof item.url !== 'string' || !item.url) throw new Error('缺少媒体地址');
  if (tabId == null) throw new Error('缺少标签页信息');

  // blob / data 只能由原页面取回内容；移动端可能没有 chrome.downloads，同样走页面内下载
  if (
    item.url.startsWith('blob:') ||
    item.url.startsWith('data:') ||
    !optionalApi('downloads.download')
  ) {
    const frameId = Number.isInteger(item.frameId) ? item.frameId : 0;
    let result;
    try {
      result = await chrome.tabs.sendMessage(
        tabId,
        { type: 'md:downloadInPage', url: item.url, filename: filenameFor(item) },
        { frameId }
      );
    } catch {
      throw new Error('该资源只能在原页面内下载，请刷新页面后重试');
    }
    if (!result || !result.ok) throw new Error((result && result.error) || '页面内下载失败');
    return { ok: true, mode: 'page' };
  }

  if (item.hls) return startHlsJob(item, tabId);

  const downloadId = await chrome.downloads.download({
    url: item.url,
    filename: filenameFor(item),
    conflictAction: 'uniquify',
    saveAs: false,
  });
  downloadJobs.set(downloadId, { tabId, url: item.url, size: Number(item.size) || 0 });
  return { ok: true, mode: 'direct', downloadId };
}

(optionalApi('downloads.onChanged') || NOOP_EVENT).addListener((delta) => {
  const info = downloadJobs.get(delta.id);
  if (!info) return;
  const state = delta.state && delta.state.current;
  if (state !== 'complete' && state !== 'interrupted') return;
  if (state === 'interrupted') {
    if (!delta.error || delta.error.current !== 'USER_CANCELED') {
      markFailure(info.tabId, info.url, 'download');
    }
    downloadJobs.delete(delta.id);
    return;
  }
  // 完成但字节数明显少于嗅探到的大小，多半是防盗链/403 错误页，判为下载失败
  if (info.size > 1024) {
    chrome.downloads
      .search({ id: delta.id })
      .then((list) => {
        const record = list && list[0];
        if (record && typeof record.bytesReceived === 'number' && record.bytesReceived < info.size * 0.5) {
          markFailure(info.tabId, info.url, 'download');
        }
      })
      .catch(() => {});
  }
  downloadJobs.delete(delta.id);
});

/* ------------------------------------------------------------------ */
/* HLS 任务                                                           */
/* ------------------------------------------------------------------ */

async function ensureOffscreen() {
  if (!optionalApi('offscreen.createDocument')) {
    throw new Error('当前浏览器不支持 HLS 分片合并（缺少离屏文档能力），请改用电脑端下载');
  }
  if (creatingOffscreen) return creatingOffscreen;
  const exists =
    typeof chrome.runtime.getContexts === 'function'
      ? (await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })).length > 0
      : false;
  if (exists) return undefined;

  creatingOffscreen = chrome.offscreen
    .createDocument({
      url: 'offscreen.html',
      reasons: ['BLOBS'],
      justification: '下载并合并 HLS 视频分片，生成单个可下载文件',
    })
    .catch((err) => {
      if (!/single offscreen/i.test(err && err.message ? err.message : '')) throw err;
    })
    .finally(() => {
      creatingOffscreen = null;
    });
  return creatingOffscreen;
}

function broadcastJob(job) {
  const payload = { type: 'md:jobUpdate', job: { ...job } };
  chrome.runtime.sendMessage(payload).catch(() => {});
  if (job.tabId != null) {
    chrome.tabs.sendMessage(job.tabId, payload).catch(() => {});
  }
}

function jobsForTab(tabId) {
  return [...jobs.values()].filter((job) => job.tabId === tabId).map((job) => ({ ...job }));
}

async function startHlsJob(item, tabId) {
  // HLS 本身不支持在线预览，标记为不可预览；若后续合并失败，即可从列表剔除
  markFailure(tabId, item.url, 'unsupported');
  const jobId = 'j' + Math.random().toString(36).slice(2, 10);
  const job = {
    id: jobId,
    tabId,
    url: item.url,
    title: item.title || basenameOf(item.url) || 'HLS 视频',
    status: 'running',
    done: 0,
    total: 0,
    error: '',
    filename: '',
  };
  jobs.set(jobId, job);

  try {
    await ensureOffscreen();
    chrome.runtime
      .sendMessage({
        type: 'off:hls',
        jobId,
        url: item.url,
        filename: safeBaseName(item),
      })
      .then((result) => {
        if (result && result.ok === false) {
          updateJob({ jobId, status: 'error', error: result.error || '合并失败' });
        }
      })
      .catch(() => {
        updateJob({ jobId, status: 'error', error: '合并进程未响应，请重试' });
      });
  } catch (err) {
    job.status = 'error';
    job.error = '无法启动合并任务：' + (err && err.message ? err.message : err);
    markFailure(job.tabId, job.url, 'download');
  }

  broadcastJob(job);
  return job.status === 'running' ? { ok: true, jobId } : { ok: false, error: job.error };
}

function updateJob(message) {
  const job = jobs.get(message.jobId);
  if (!job) return;
  if (typeof message.done === 'number') job.done = message.done;
  if (typeof message.total === 'number') job.total = message.total;
  if (message.status) job.status = message.status;
  if (message.error) job.error = message.error;
  if (message.filename) job.filename = message.filename;
  broadcastJob(job);
  if (job.status === 'error') {
    markFailure(job.tabId, job.url, 'download');
    setTimeout(() => jobs.delete(job.id), 10 * 60 * 1000);
  } else if (job.status !== 'running') {
    setTimeout(() => jobs.delete(job.id), 10 * 60 * 1000);
  }
}

/* ------------------------------------------------------------------ */
/* 消息处理                                                           */
/* ------------------------------------------------------------------ */

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') return undefined;

  const senderTabId = sender.tab && sender.tab.id != null ? sender.tab.id : null;

  switch (message.type) {
    case 'md:ping':
      sendResponse({ ok: true });
      return undefined;

    case 'md:scanResult': {
      if (senderTabId == null) return undefined;
      const frameId = Number.isInteger(sender.frameId) ? sender.frameId : 0;
      saveScan(senderTabId, frameId, message.items || [], {
        docId: sender.documentId || '',
        timeOrigin: Number(message.timeOrigin) || 0,
      })
        .then(() => sendResponse({ ok: true }))
        .catch(() => sendResponse({ ok: false }));
      return true;
    }

    case 'md:getMedia': {
      const tabId = message.tabId != null ? message.tabId : senderTabId;
      if (tabId == null) {
        sendResponse({ items: [], jobs: [] });
        return undefined;
      }
      collectItems(tabId)
        .then((items) => sendResponse({ items, jobs: jobsForTab(tabId) }))
        .catch(() => sendResponse({ items: [], jobs: [] }));
      return true;
    }

    case 'md:scanNow': {
      const tabId = message.tabId != null ? message.tabId : senderTabId;
      if (tabId == null) {
        sendResponse({ items: [] });
        return undefined;
      }
      scanTab(tabId)
        .then((items) => sendResponse({ items }))
        .catch((err) => sendResponse({ items: [], error: String(err) }));
      return true;
    }

    case 'md:download': {
      const tabId = message.tabId != null ? message.tabId : senderTabId;
      handleDownload(message.item, tabId)
        .then((result) => sendResponse(result))
        .catch((err) => {
          markFailure(tabId, message.item && message.item.url, 'download');
          sendResponse({ ok: false, error: (err && err.message) || String(err) });
        });
      return true;
    }

    case 'md:markBad': {
      const tabId = message.tabId != null ? message.tabId : senderTabId;
      const kind = message.kind === 'download' ? 'download' : message.kind === 'unsupported' ? 'unsupported' : 'preview';
      markFailure(tabId, message.url, kind);
      sendResponse({ ok: true });
      return undefined;
    }

    case 'md:toggleOverlay': {
      const tabId = message.tabId != null ? message.tabId : senderTabId;
      toggleOverlay(tabId)
        .then((result) => sendResponse(result))
        .catch((err) => sendResponse({ ok: false, error: (err && err.message) || String(err) }));
      return true;
    }

    case 'md:preview': {
      const tabId = message.tabId != null ? message.tabId : senderTabId;
      previewItem(tabId, message.item)
        .then((result) => sendResponse(result))
        .catch((err) => sendResponse({ ok: false, error: (err && err.message) || String(err) }));
      return true;
    }

    case 'md:previewClose': {
      const tabId = message.tabId != null ? message.tabId : senderTabId;
      if (tabId != null) {
        chrome.tabs.sendMessage(tabId, { type: 'md:previewClose' }, { frameId: 0 }).catch(() => {});
      }
      sendResponse({ ok: true });
      return undefined;
    }

    case 'off:hlsProgress':
      updateJob(message);
      sendResponse({ ok: true });
      return undefined;

    default:
      return undefined;
  }
});

/* ------------------------------------------------------------------ */
/* 右键菜单 / 快捷键 / 标签页生命周期                                 */
/* ------------------------------------------------------------------ */

const PANEL_PAGE = 'sidepanel/panel.html';
/** 面板窗口宽度；高度与当前浏览器窗口一致，贴在其右边缘 */
const PANEL_WIDTH = 400;
let panelWindowId = null;

function panelPageUrl(sourceWindowId) {
  const url = chrome.runtime.getURL(PANEL_PAGE);
  return sourceWindowId == null ? url : url + '?windowId=' + sourceWindowId;
}

async function focusedBrowserWindow() {
  try {
    const win = await chrome.windows.getLastFocused();
    if (win && win.id != null) return win;
  } catch {
    // 忽略，退化为浏览器默认尺寸
  }
  return null;
}

/** 找到已打开的面板窗口（Service Worker 休眠后会丢失内存记录，需要按地址回查） */
async function findPanelWindowId() {
  if (panelWindowId != null) return panelWindowId;
  if (!optionalApi('windows.getAll')) return null;
  try {
    const windows = await chrome.windows.getAll({ populate: true });
    const target = chrome.runtime.getURL(PANEL_PAGE);
    for (const win of windows) {
      const tabs = win.tabs || [];
      if (tabs.some((tab) => (tab.url || '').startsWith(target))) {
        panelWindowId = win.id;
        return panelWindowId;
      }
    }
  } catch {
    // 忽略，按未打开处理
  }
  return null;
}

let openingPanel = null;

/** 打开（或聚焦）吸附在浏览器右侧的面板窗口 */
async function openPanelWindow() {
  if (!optionalApi('windows.create')) return false;
  // 连点图标时合并为一次，避免开出多个窗口
  if (openingPanel) return openingPanel;
  openingPanel = createOrFocusPanel().finally(() => {
    openingPanel = null;
  });
  return openingPanel;
}

async function createOrFocusPanel() {
  const existing = await findPanelWindowId();
  if (existing != null) {
    try {
      await chrome.windows.update(existing, { focused: true });
      return true;
    } catch {
      panelWindowId = null;
    }
  }

  const source = await focusedBrowserWindow();
  const bounds =
    source && typeof source.width === 'number'
      ? {
          left: (source.left || 0) + source.width - PANEL_WIDTH,
          top: source.top || 0,
          height: source.height,
        }
      : {};

  const created = await chrome.windows.create({
    url: panelPageUrl(source ? source.id : null),
    type: 'popup',
    focused: true,
    width: PANEL_WIDTH,
    ...bounds,
  });
  panelWindowId = created && created.id != null ? created.id : null;
  return true;
}

function setupActionEntry() {
  // 桌面端点击图标打开独立面板窗口，必须清空 action 弹窗并关掉侧边栏点击行为，
  // 否则点击事件会被弹窗/侧边栏吞掉，表现为点击无反应；
  // 移动端缺少 windows 能力，退回原生 action 弹窗，由页面自身撑满可视区
  if (!optionalApi('windows.create')) {
    applyPopup(PANEL_PAGE);
    return;
  }

  const setPanelBehavior = optionalApi('sidePanel.setPanelBehavior');
  if (setPanelBehavior) {
    try {
      Promise.resolve(setPanelBehavior.call(chrome.sidePanel, { openPanelOnActionClick: false })).catch(
        () => {}
      );
    } catch {
      // 忽略
    }
  }

  const getPopup = optionalApi('action.getPopup');
  if (!getPopup) return;
  try {
    const current = getPopup.call(chrome.action, {});
    Promise.resolve(current)
      .then((popup) => {
        if (popup) applyPopup('');
      })
      .catch(() => {});
  } catch {
    // 忽略
  }
}

function applyPopup(popup) {
  const setPopup = optionalApi('action.setPopup');
  if (!setPopup) return;
  try {
    Promise.resolve(setPopup.call(chrome.action, { popup })).catch(() => {});
  } catch {
    // 个别浏览器不支持弹窗，忽略
  }
}

let menusCreated = false;

function createMenus() {
  // 移动端没有右键菜单
  if (!chrome.contextMenus) return;
  // onInstalled 与 onStartup 可能在同一会话内先后/并发触发，重复创建会报 duplicate id
  if (menusCreated) return;
  menusCreated = true;

  chrome.contextMenus.removeAll(() => {
    const menus = [
      {
        id: 'md-download-media',
        title: '下载此媒体',
        contexts: ['image', 'video', 'audio', 'link'],
      },
      {
        id: 'md-toggle-overlay',
        title: '显示/隐藏媒体面板',
        contexts: ['page', 'frame', 'image', 'video', 'audio', 'link'],
      },
    ];
    for (const menu of menus) {
      chrome.contextMenus.create(menu, () => void chrome.runtime.lastError);
    }
  });
}

chrome.runtime.onInstalled.addListener(() => {
  createMenus();
  setupActionEntry();
});

chrome.runtime.onStartup.addListener(() => {
  createMenus();
  setupActionEntry();
});

(optionalApi('contextMenus.onClicked') || NOOP_EVENT).addListener((info, tab) => {
  const tabId = tab && tab.id != null ? tab.id : null;

  if (info.menuItemId === 'md-toggle-overlay') {
    toggleOverlay(tabId).catch(() => {});
    return;
  }

  if (info.menuItemId !== 'md-download-media') return;

  const url = info.srcUrl || info.linkUrl;
  if (!url) return;

  const kind = info.mediaType === 'video' ? 'video' : info.mediaType === 'audio' ? 'audio' : 'image';
  const item = {
    url,
    kind,
    hls: /\.m3u8(?:[?#]|$)/i.test(url),
    title: '',
    frameId: info.frameId || 0,
  };
  handleDownload(item, tabId).catch((err) => {
    console.warn('[网页媒体下载器]', (err && err.message) || err);
  });
});

(optionalApi('commands.onCommand') || NOOP_EVENT).addListener((command, tab) => {
  if (command === 'toggle-media-panel' && tab && tab.id != null) {
    toggleOverlay(tab.id).catch(() => {});
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  mainDoc.delete(tabId);
  frameDocs.delete(tabId);
  clearTab(tabId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  // 刷新/跳转由 webNavigation.onCommitted 清理；这里只处理 SPA 地址变化等无提交的场景
  if (changeInfo.url) {
    mainDoc.delete(tabId);
    frameDocs.delete(tabId);
    clearTab(tabId);
  }
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  updateBadge(tabId);
});

(optionalApi('action.onClicked') || NOOP_EVENT).addListener(() => {
  openPanelWindow().catch(() => {});
});

if (optionalApi('windows.onRemoved')) {
  chrome.windows.onRemoved.addListener((windowId) => {
    if (windowId === panelWindowId) panelWindowId = null;
  });
}

/* ------------------------------------------------------------------ */
/* 启动                                                               */
/* ------------------------------------------------------------------ */

if (optionalApi('action.setBadgeBackgroundColor')) {
  chrome.action.setBadgeBackgroundColor({ color: '#2563eb' }).catch(() => {});
}
setupActionEntry();
