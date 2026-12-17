/**
 * 网页媒体下载器 - 侧边栏面板
 * 展示当前标签页的媒体资源，支持分类筛选、多选下载、全部下载与 HLS 合并进度。
 */

/* 面板作为独立窗口打开时，地址栏会带上来源窗口 id，用于锁定要抓取的标签页 */
const sourceWindowId = (() => {
  const value = Number(new URLSearchParams(location.search).get('windowId'));
  return Number.isInteger(value) && value > 0 ? value : null;
})();

const state = {
  tabId: null,
  tabUrl: '',
  items: [],
  tab: 'video',
  selected: new Set(),
  jobs: [],
  loading: false,
  unsupported: false,
  pickedFor: null,
  view: localStorage.getItem('md:imageView') === 'thumb' ? 'thumb' : 'detail',
};

const els = {
  site: document.getElementById('site'),
  tabs: document.getElementById('tabs'),
  list: document.getElementById('list'),
  empty: document.getElementById('empty'),
  emptyText: document.getElementById('emptyText'),
  selectAll: document.getElementById('selectAll'),
  selCount: document.getElementById('selCount'),
  viewToggle: document.getElementById('viewToggle'),
  downloadSelected: document.getElementById('downloadSelected'),
  downloadAll: document.getElementById('downloadAll'),
  refreshBtn: document.getElementById('refreshBtn'),
  jobs: document.getElementById('jobs'),
  status: document.getElementById('status'),
};

let refreshTimer = null;

/* ------------------------------------------------------------------ */
/* 工具函数                                                           */
/* ------------------------------------------------------------------ */

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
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

function setStatus(text, isError = false) {
  els.status.textContent = text;
  els.status.classList.toggle('is-error', !!isError);
}

function iconSvg(kind) {
  if (kind === 'video') {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M10 9l5 3-5 3V9z" fill="currentColor" stroke="none"/></svg>';
  }
  if (kind === 'audio') {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l10-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="16" cy="16" r="3"/></svg>';
  }
  return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg>';
}

const VIEW_ICON = {
  grid: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>',
  list: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 6h13"/><path d="M8 12h13"/><path d="M8 18h13"/><path d="M3 6h.01"/><path d="M3 12h.01"/><path d="M3 18h.01"/></svg>',
};

/* ------------------------------------------------------------------ */
/* 数据加载                                                           */
/* ------------------------------------------------------------------ */

/** 面板是独立窗口，需要定位来源浏览器窗口里的当前标签页 */
async function currentTargetTab() {
  const query =
    sourceWindowId == null
      ? { active: true, lastFocusedWindow: true }
      : { active: true, windowId: sourceWindowId };
  try {
    const tabs = await chrome.tabs.query(query);
    if (tabs && tabs[0]) return tabs[0];
  } catch {
    // 来源窗口已关闭，退回最近聚焦的窗口
  }
  if (sourceWindowId == null) return null;
  try {
    const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const tab = (tabs && tabs[0]) || null;
    // 来源窗口已关闭时，最近聚焦的可能是面板窗口自己，此时按无目标处理
    if (tab && /^chrome-extension:/i.test(tab.url || '')) return null;
    return tab;
  } catch {
    return null;
  }
}

async function load(options = {}) {
  const tab = await currentTargetTab();
  if (!tab || tab.id == null) {
    setStatus('未找到当前标签页', true);
    return;
  }

  const tabChanged = state.tabId !== tab.id;
  state.tabId = tab.id;
  state.tabUrl = tab.url || '';

  if (tabChanged) {
    state.selected.clear();
    state.jobs = [];
  }

  state.unsupported = !/^(https?|file):/i.test(state.tabUrl);
  els.site.textContent = state.unsupported
    ? '当前页面不支持抓取（浏览器内部页）'
    : hostOf(state.tabUrl) || '当前页面';
  els.site.title = state.tabUrl;

  if (state.unsupported) {
    state.items = [];
    render();
    setStatus('浏览器内部页面无法抓取媒体', true);
    return;
  }

  state.loading = true;
  setStatus(options.scan ? '正在重新扫描…' : '正在读取媒体资源…');

  try {
    const response = options.scan
      ? await chrome.runtime.sendMessage({ type: 'md:scanNow', tabId: state.tabId })
      : await chrome.runtime.sendMessage({ type: 'md:getMedia', tabId: state.tabId });

    state.items = (response && response.items) || [];
    if (!options.keepJobs) state.jobs = (response && response.jobs) || state.jobs;

    pickCategory();
    render();
    setStatus(
      state.items.length ? '共发现 ' + state.items.length + ' 个媒体资源' : '未发现媒体资源，可刷新页面后重试'
    );

    if (options.scan) {
      setTimeout(silentRefresh, 700);
    }
  } catch {
    state.items = [];
    render();
    setStatus('读取失败，请刷新页面后重试', true);
  } finally {
    state.loading = false;
  }
}

async function silentRefresh() {
  if (state.loading || state.unsupported || state.tabId == null) return;
  try {
    const response = await chrome.runtime.sendMessage({ type: 'md:getMedia', tabId: state.tabId });
    state.items = (response && response.items) || [];
    if (response && response.jobs) state.jobs = response.jobs;
    pickCategory();
    render();
  } catch {
    // 忽略静默刷新失败
  }
}

function scheduleRefresh() {
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    silentRefresh();
  }, 800);
}

function pickCategory() {
  if (state.pickedFor === state.tabId) return;
  const has = (kind) => state.items.some((item) => item.kind === kind);
  if (has(state.tab)) {
    state.pickedFor = state.tabId;
    return;
  }
  for (const kind of ['video', 'audio', 'image']) {
    if (has(kind)) {
      state.tab = kind;
      break;
    }
  }
  state.pickedFor = state.tabId;
}

/* ------------------------------------------------------------------ */
/* 渲染                                                               */
/* ------------------------------------------------------------------ */

function rowHtml(item) {
  const job = state.jobs.find((candidate) => candidate.url === item.url && candidate.status === 'running');
  const checked = state.selected.has(item.url) ? ' checked' : '';

  const badges = [];
  if (item.hls) badges.push('<span class="badge hls">HLS</span>');
  if (item.blob) badges.push('<span class="badge">页面内</span>');
  if (item.sources && item.sources.includes('network')) badges.push('<span class="badge net">嗅探</span>');

  const metaParts = [hostOf(item.url), formatBytes(item.size)];
  if (item.width && item.height) metaParts.push(item.width + '×' + item.height);
  const meta = metaParts.filter(Boolean).join(' · ');

  const name = item.title || fileNameOf(item.url) || '未命名资源';
  const useImage = item.kind === 'image' && /^https?:/i.test(item.thumb || item.url);
  const thumb = useImage
    ? '<img class="thumb-img" data-kind="image" src="' +
      escapeHtml(item.thumb || item.url) +
      '" referrerpolicy="no-referrer" loading="lazy" alt="">'
    : iconSvg(item.kind);

  const label = job ? (job.total ? '合并 ' + job.done + '/' + job.total : '合并中') : '下载';

  return (
    '<div class="row" data-url="' + escapeHtml(item.url) + '" title="点击预览">' +
    '<label class="check"><input type="checkbox" data-check="' + escapeHtml(item.url) + '"' + checked + '></label>' +
    '<div class="thumb">' + thumb + '</div>' +
    '<div class="info">' +
    '<div class="name" title="' + escapeHtml(name) + '">' + escapeHtml(name) + '</div>' +
    '<div class="meta">' + escapeHtml(meta) + '</div>' +
    '<div class="badges">' + badges.join('') + '</div>' +
    '</div>' +
    '<button class="dl" data-dl="' + escapeHtml(item.url) + '"' + (job ? ' disabled' : '') + '>' + escapeHtml(label) + '</button>' +
    '</div>'
  );
}

function tileHtml(item) {
  const name = item.title || fileNameOf(item.url) || '未命名资源';
  const src = item.thumb || item.url;
  const content = /^https?:/i.test(src)
    ? '<img class="tile-img" data-kind="image" src="' +
      escapeHtml(src) +
      '" referrerpolicy="no-referrer" loading="lazy" alt="">'
    : iconSvg('image');
  return (
    '<div class="tile" data-url="' +
    escapeHtml(item.url) +
    '" title="' +
    escapeHtml(name) +
    '">' +
    content +
    '</div>'
  );
}

function jobHtml(job) {
  const name = job.title || fileNameOf(job.url) || 'HLS 视频';
  const percent = job.total ? Math.min(100, Math.round((job.done / job.total) * 100)) : 0;
  if (job.status === 'error') {
    return (
      '<div class="job">' +
      '<div class="job-top"><span class="job-title">' + escapeHtml(name) + '</span>' +
      '<span class="job-percent">失败</span></div>' +
      '<div class="job-error">' + escapeHtml(job.error || '合并失败') + '</div>' +
      '</div>'
    );
  }
  return (
    '<div class="job">' +
    '<div class="job-top"><span class="job-title">' + escapeHtml(name) + '</span>' +
    '<span class="job-percent">' + (job.total ? job.done + '/' + job.total : '准备中') + '</span></div>' +
    '<div class="job-bar"><span style="width:' + percent + '%"></span></div>' +
    '</div>'
  );
}

function syncSelectionUi(listItems) {
  const items = listItems || state.items.filter((item) => item.kind === state.tab);
  const selectedInTab = items.filter((item) => state.selected.has(item.url)).length;
  els.selectAll.checked = items.length > 0 && selectedInTab === items.length;
  els.selectAll.indeterminate = selectedInTab > 0 && selectedInTab < items.length;
  els.selCount.textContent = '已选 ' + state.selected.size;
  els.downloadSelected.disabled = state.selected.size === 0;
  els.downloadAll.disabled = state.items.length === 0;
}

function renderJobs() {
  const visible = state.jobs.filter((job) => job.status === 'running' || job.status === 'error');
  if (!visible.length) {
    els.jobs.hidden = true;
    els.jobs.innerHTML = '';
    return;
  }
  els.jobs.hidden = false;
  els.jobs.innerHTML = visible.map(jobHtml).join('');
}

function render() {
  const counts = { video: 0, audio: 0, image: 0 };
  for (const item of state.items) counts[item.kind] = (counts[item.kind] || 0) + 1;

  els.tabs.querySelectorAll('[data-tab]').forEach((button) => {
    const kind = button.dataset.tab;
    button.classList.toggle('is-on', kind === state.tab);
    const badge = button.querySelector('[data-count]');
    if (badge) badge.textContent = counts[kind] ? String(counts[kind]) : '';
  });

  const listItems = state.items.filter((item) => item.kind === state.tab);
  const grid = state.tab === 'image' && state.view === 'thumb';
  els.viewToggle.hidden = state.tab !== 'image';
  els.viewToggle.innerHTML = state.view === 'thumb' ? VIEW_ICON.list : VIEW_ICON.grid;
  els.viewToggle.title = state.view === 'thumb' ? '切换为详细列表' : '切换为缩略图';
  els.list.classList.toggle('is-grid', grid);
  const scrollTop = els.list.scrollTop;
  els.list.innerHTML = listItems.map(grid ? tileHtml : rowHtml).join('');
  els.list.scrollTop = scrollTop;
  els.list.hidden = listItems.length === 0;
  els.empty.hidden = listItems.length > 0;

  if (!listItems.length) {
    els.emptyText.textContent = state.unsupported
      ? '当前页面不支持媒体抓取'
      : '当前分类还没有发现资源';
  }

  els.list.querySelectorAll('img.thumb-img, img.tile-img').forEach((img) => {
    img.addEventListener('error', () => {
      const box = img.closest('.thumb, .tile');
      if (box) box.innerHTML = iconSvg(img.dataset.kind || 'image');
    });
  });

  renderJobs();
  syncSelectionUi(listItems);
}

/* ------------------------------------------------------------------ */
/* 下载                                                               */
/* ------------------------------------------------------------------ */

async function downloadItem(item) {
  return chrome.runtime.sendMessage({ type: 'md:download', item, tabId: state.tabId });
}

async function downloadOne(button) {
  const url = button.dataset.dl;
  const item = state.items.find((candidate) => candidate.url === url);
  if (!item || button.disabled) return;

  const original = button.textContent;
  button.disabled = true;
  button.textContent = '准备中';

  try {
    const response = await downloadItem(item);
    if (!response || !response.ok) throw new Error((response && response.error) || '下载失败');
    button.textContent = '已开始';
    setStatus('已开始下载：' + (item.title || fileNameOf(item.url) || '媒体文件'));
    setTimeout(() => {
      button.disabled = false;
      button.textContent = original;
      render();
    }, 1500);
  } catch (err) {
    button.disabled = false;
    button.textContent = original;
    setStatus('下载失败：' + ((err && err.message) || err), true);
  }
}

async function downloadSequence(items) {
  if (!items.length) return;
  setStatus('开始下载 ' + items.length + ' 个文件…');
  let failed = 0;
  for (const item of items) {
    try {
      const response = await downloadItem(item);
      if (!response || !response.ok) failed++;
    } catch {
      failed++;
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  setStatus(
    failed
      ? '已提交 ' + (items.length - failed) + ' 个，失败 ' + failed + ' 个'
      : '已提交 ' + items.length + ' 个下载任务',
    failed > 0
  );
  render();
}

function findItem(url) {
  return state.items.find((item) => item.url === url);
}

function openPreview(url) {
  const item = findItem(url);
  if (!item) return;
  chrome.runtime
    .sendMessage({ type: 'md:preview', item, tabId: state.tabId })
    .then((response) => {
      if (!response || !response.ok) {
        setStatus((response && response.error) || '无法在页面上打开预览', true);
      }
    })
    .catch((err) => {
      const message = (err && err.message) || '';
      if (/context invalidated/i.test(message)) {
        setStatus('扩展已更新，请刷新页面并重新打开侧边栏', true);
        return;
      }
      setStatus('无法在页面上打开预览' + (message ? '：' + message : ''), true);
    });
}

/* ------------------------------------------------------------------ */
/* 事件                                                               */
/* ------------------------------------------------------------------ */

els.tabs.addEventListener('click', (event) => {
  const button = event.target.closest('[data-tab]');
  if (!button) return;
  state.tab = button.dataset.tab;
  render();
});

els.list.addEventListener('click', (event) => {
  const target = event.target;
  const downloadButton = target.closest('[data-dl]');
  if (downloadButton) {
    downloadOne(downloadButton);
    return;
  }
  const row = target.closest('.row, .tile');
  if (row && !target.closest('input') && !target.closest('label') && row.dataset.url) {
    openPreview(row.dataset.url);
  }
});

els.list.addEventListener('change', (event) => {
  const checkbox = event.target.closest('input[data-check]');
  if (!checkbox) return;
  const url = checkbox.dataset.check;
  if (checkbox.checked) state.selected.add(url);
  else state.selected.delete(url);
  syncSelectionUi();
});

els.selectAll.addEventListener('change', () => {
  const listItems = state.items.filter((item) => item.kind === state.tab);
  for (const item of listItems) {
    if (els.selectAll.checked) state.selected.add(item.url);
    else state.selected.delete(item.url);
  }
  render();
});

els.viewToggle.addEventListener('click', () => {
  state.view = state.view === 'thumb' ? 'detail' : 'thumb';
  localStorage.setItem('md:imageView', state.view);
  render();
});

els.downloadSelected.addEventListener('click', () => {
  const items = state.items.filter((item) => state.selected.has(item.url));
  downloadSequence(items);
});

els.downloadAll.addEventListener('click', () => {
  downloadSequence(state.items.slice());
});

els.refreshBtn.addEventListener('click', () => {
  load({ scan: true });
});

chrome.tabs.onActivated.addListener(({ windowId }) => {
  if (sourceWindowId != null && windowId !== sourceWindowId) return;
  state.pickedFor = null;
  load();
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || state.tabId == null) return;
  chrome.runtime.sendMessage({ type: 'md:previewClose', tabId: state.tabId }).catch(() => {});
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (tabId === state.tabId && changeInfo.url) {
    state.pickedFor = null;
    state.selected.clear();
    load();
  }
});

chrome.runtime.onMessage.addListener((message) => {
  if (!message || typeof message.type !== 'string') return undefined;

  if (message.type === 'md:mediaUpdated' && message.tabId === state.tabId) {
    scheduleRefresh();
    return undefined;
  }

  if (message.type === 'md:jobUpdate' && message.job && message.job.tabId === state.tabId) {
    const job = message.job;
    const index = state.jobs.findIndex((candidate) => candidate.id === job.id);
    if (index >= 0) state.jobs[index] = job;
    else state.jobs.unshift(job);
    if (state.jobs.length > 30) state.jobs.length = 30;
    render();
    return undefined;
  }

  return undefined;
});

load();
