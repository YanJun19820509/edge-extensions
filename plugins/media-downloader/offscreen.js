/**
 * 网页媒体下载器 - 离屏文档
 * 负责下载 HLS（m3u8）播放列表及全部分片，按顺序合并后触发浏览器下载。
 * 该页面拥有 DOM / Blob API，可以生成 blob: 下载地址。
 */

const CONCURRENCY = 4;
const RETRY_TIMES = 3;

function report(jobId, patch) {
  chrome.runtime.sendMessage({ type: 'off:hlsProgress', jobId, ...patch }).catch(() => {});
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchText(url) {
  const response = await fetch(url, { credentials: 'include', cache: 'no-store' });
  if (!response.ok) throw new Error('请求播放列表失败：HTTP ' + response.status);
  return (await response.text()).replace(/^\uFEFF/, '');
}

/** 解析 master playlist 中的清晰度列表 */
function parseVariants(text, baseUrl) {
  const lines = text.split(/\r?\n/);
  const variants = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;
    const bandwidth = Number((/BANDWIDTH=(\d+)/.exec(line) || [])[1]) || 0;
    let next = i + 1;
    while (next < lines.length && (!lines[next].trim() || lines[next].trim().startsWith('#'))) next++;
    if (next >= lines.length) continue;
    try {
      variants.push({ bandwidth, url: new URL(lines[next].trim(), baseUrl).href });
    } catch {
      // 忽略无法解析的地址
    }
  }
  return variants;
}

/** 递归加载播放列表：master 时选择码率最高的子播放列表 */
async function loadMediaPlaylist(url, depth = 0) {
  const text = await fetchText(url);
  if (!/^#EXT-X-STREAM-INF:/m.test(text)) {
    return { text, baseUrl: url, fmp4: /^#EXT-X-MAP:/m.test(text) };
  }
  if (depth >= 2) throw new Error('播放列表层级过深');
  const variants = parseVariants(text, url);
  if (!variants.length) throw new Error('播放列表中没有可用的清晰度');
  variants.sort((a, b) => b.bandwidth - a.bandwidth);
  return loadMediaPlaylist(variants[0].url, depth + 1);
}

/** 解析分片地址（含 init 分片） */
function parseSegments(text, baseUrl) {
  const lines = text.split(/\r?\n/);
  const segments = [];
  let fmp4 = false;
  let hasInit = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('#EXT-X-MAP:')) {
      fmp4 = true;
      const uri = /URI="([^"]+)"/.exec(line);
      if (uri && !hasInit) {
        hasInit = true;
        try {
          segments.push({ url: new URL(uri[1], baseUrl).href, init: true });
        } catch {
          // 忽略
        }
      }
      continue;
    }

    if (line.startsWith('#')) continue;

    try {
      segments.push({ url: new URL(line, baseUrl).href });
    } catch {
      // 忽略非法行
    }
  }

  return { segments, fmp4 };
}

async function fetchSegment(url) {
  let lastError;
  for (let attempt = 0; attempt < RETRY_TIMES; attempt++) {
    try {
      const response = await fetch(url, { credentials: 'include', cache: 'no-store' });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return await response.blob();
    } catch (err) {
      lastError = err;
      if (attempt < RETRY_TIMES - 1) await sleep(300 * (attempt + 1));
    }
  }
  throw lastError || new Error('分片下载失败');
}

function withExtension(base, ext) {
  const raw = String(base || 'video')
    .split('/')
    .pop()
    .split('\\')
    .pop();
  const name = raw
    .replace(/\.(ts|mp4|m4s|m4v)$/i, '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .trim();
  return (name || 'video') + ext;
}

/** 离屏文档无法调用 chrome.downloads，改用触发生成 blob 链接的下载 */
function triggerBlobDownload(objectUrl, filename) {
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  setTimeout(() => anchor.remove(), 2000);
}

async function runJob({ jobId, url, filename }) {
  let lastReportAt = 0;
  let doneCount = 0;

  try {
    report(jobId, { status: 'running', done: 0, total: 0 });

    const playlist = await loadMediaPlaylist(url);
    if (/^#EXT-X-KEY:.*METHOD=(?!NONE)/m.test(playlist.text)) {
      throw new Error('该 HLS 流已加密（DRM/AES-128），暂不支持合并');
    }

    const { segments, fmp4 } = parseSegments(playlist.text, playlist.baseUrl);
    if (!segments.length) throw new Error('播放列表中未找到分片');

    const total = segments.length;
    const parts = new Array(total);

    let cursor = 0;
    const worker = async () => {
      while (cursor < total) {
        const index = cursor++;
        parts[index] = await fetchSegment(segments[index].url);
        doneCount++;
        const now = Date.now();
        if (now - lastReportAt > 400 || doneCount === total) {
          lastReportAt = now;
          report(jobId, { status: 'running', done: doneCount, total });
        }
      }
    };

    const workerCount = Math.min(CONCURRENCY, total);
    await Promise.all(Array.from({ length: workerCount }, worker));

    const blob = new Blob(parts, { type: fmp4 ? 'video/mp4' : 'video/mp2t' });
    const finalName = withExtension(filename, fmp4 ? '.mp4' : '.ts').split('/').pop();
    const objectUrl = URL.createObjectURL(blob);

    triggerBlobDownload(objectUrl, finalName);

    report(jobId, { status: 'done', done: total, total, filename: finalName });

    // 下载开始后延迟释放 blob 地址
    setTimeout(() => URL.revokeObjectURL(objectUrl), 10 * 60 * 1000);
    return true;
  } catch (err) {
    report(jobId, { status: 'error', error: (err && err.message) || String(err) });
    throw err;
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.type !== 'off:hls') return undefined;
  runJob(message)
    .then(() => sendResponse({ ok: true }))
    .catch((err) => sendResponse({ ok: false, error: (err && err.message) || String(err) }));
  return true;
});
