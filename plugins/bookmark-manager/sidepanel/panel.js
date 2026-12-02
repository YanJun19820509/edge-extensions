/**
 * 收藏夹 - 侧边栏面板
 * 收藏夹视图：平铺展示浏览器收藏夹内的全部链接（不区分文件夹），支持关键词过滤。
 * 私有视图：密码解锁后展示该账号下的加密链接，解锁有效期 5 分钟。
 */

const UNLOCK_MS = 5 * 60 * 1000;
const DEFAULT_STATUS = '收藏夹与私有链接彼此独立';

const state = {
  view: 'bookmarks',
  query: '',
  bookmarks: [],
  bookmarksLoaded: false,
  accounts: [],
  vault: {
    account: null,
    key: null,
    links: [],
    until: 0,
    mode: 'unlock',
    notice: '',
    editId: null,
    confirmId: null,
    focusEdit: false,
  },
};

const els = {
  subtitle: document.getElementById('subtitle'),
  refreshBtn: document.getElementById('refreshBtn'),
  tabs: document.getElementById('tabs'),
  bmCount: document.getElementById('bmCount'),
  searchWrap: document.getElementById('searchWrap'),
  searchInput: document.getElementById('searchInput'),
  searchClear: document.getElementById('searchClear'),
  bookmarksView: document.getElementById('bookmarksView'),
  bmList: document.getElementById('bmList'),
  bmEmpty: document.getElementById('bmEmpty'),
  bmEmptyText: document.getElementById('bmEmptyText'),
  privateView: document.getElementById('privateView'),
  lockCard: document.getElementById('lockCard'),
  lockHint: document.getElementById('lockHint'),
  lockNotice: document.getElementById('lockNotice'),
  unlockForm: document.getElementById('unlockForm'),
  unlockPassword: document.getElementById('unlockPassword'),
  unlockBtn: document.getElementById('unlockBtn'),
  createForm: document.getElementById('createForm'),
  createName: document.getElementById('createName'),
  createPassword: document.getElementById('createPassword'),
  createPassword2: document.getElementById('createPassword2'),
  createBtn: document.getElementById('createBtn'),
  lockError: document.getElementById('lockError'),
  switchMode: document.getElementById('switchMode'),
  vaultView: document.getElementById('vaultView'),
  vaultName: document.getElementById('vaultName'),
  vaultCount: document.getElementById('vaultCount'),
  countdown: document.getElementById('countdown'),
  lockBtn: document.getElementById('lockBtn'),
  addForm: document.getElementById('addForm'),
  addTitle: document.getElementById('addTitle'),
  addUrl: document.getElementById('addUrl'),
  addCurrent: document.getElementById('addCurrent'),
  pvList: document.getElementById('pvList'),
  pvEmpty: document.getElementById('pvEmpty'),
  pvEmptyText: document.getElementById('pvEmptyText'),
  status: document.getElementById('status'),
};

let lockTimer = null;
let bookmarkTimer = null;
let statusTimer = null;

/* ------------------------------------------------------------------ */
/* 工具函数                                                           */
/* ------------------------------------------------------------------ */

function escapeHtml(value) {
  return String(value == null ? '' : value)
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

function firstChar(text) {
  const chars = Array.from(String(text || '').trim());
  return chars.length ? chars[0].toUpperCase() : '·';
}

function faviconHtml(url, letter) {
  // MV3 官方推荐的站点图标入口，需 manifest 声明 favicon 权限
  const params = new URLSearchParams({ pageUrl: url, size: '32' });
  const src = chrome.runtime.getURL(`/_favicon/?${params.toString()}`);
  return `<span class="fav" data-letter="${escapeHtml(letter)}"><img class="fav-img" src="${escapeHtml(src)}" alt="" loading="lazy"></span>`;
}

// 图标加载失败时退化为首字母，避免出现破图
function wireFavicons(root) {
  root.querySelectorAll('img.fav-img').forEach((img) => {
    img.addEventListener('error', () => {
      const wrap = img.parentElement;
      if (!wrap) return;
      img.remove();
      wrap.classList.add('is-letter');
      wrap.textContent = wrap.dataset.letter || '·';
    }, { once: true });
  });
}

function normalizeUrl(raw) {
  const value = String(raw || '').trim();
  if (!value) return '';
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value)) return value;
  return `https://${value}`;
}

function isValidUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

async function openLink(url) {
  if (!url) return;
  try {
    await chrome.tabs.create({ url });
  } catch {
    window.open(url, '_blank', 'noopener');
  }
}

function setStatus(text) {
  els.status.textContent = text || DEFAULT_STATUS;
  if (statusTimer) clearTimeout(statusTimer);
  if (text) {
    statusTimer = setTimeout(() => {
      els.status.textContent = DEFAULT_STATUS;
    }, 2600);
  }
}

function setButtonBusy(button, busy, label) {
  if (!button) return;
  button.disabled = busy;
  button.textContent = label;
}

function showLockError(message) {
  els.lockError.textContent = message;
  els.lockError.hidden = false;
}

function clearLockError() {
  els.lockError.textContent = '';
  els.lockError.hidden = true;
}

/* ------------------------------------------------------------------ */
/* 收藏夹                                                             */
/* ------------------------------------------------------------------ */

async function refreshBookmarks() {
  try {
    const tree = await chrome.bookmarks.getTree();
    const items = [];
    const walk = (nodes) => {
      nodes.forEach((node) => {
        if (node.url) {
          items.push({ id: node.id, title: node.title || node.url, url: node.url });
        } else if (node.children) {
          walk(node.children);
        }
      });
    };
    walk(tree);
    items.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'));
    state.bookmarks = items;
    state.bookmarksLoaded = true;
  } catch {
    state.bookmarks = [];
    state.bookmarksLoaded = true;
    setStatus('读取收藏夹失败，请检查扩展权限');
  }
  renderBookmarks();
  renderSubtitle();
}

function scheduleBookmarkReload() {
  if (bookmarkTimer) clearTimeout(bookmarkTimer);
  bookmarkTimer = setTimeout(refreshBookmarks, 400);
}

function bookmarkRowHtml(item) {
  return `
    <div class="row" data-url="${escapeHtml(item.url)}" role="button" tabindex="0" title="${escapeHtml(item.url)}">
      ${faviconHtml(item.url, firstChar(hostOf(item.url) || item.title))}
      <span class="texts">
        <span class="row-title">${escapeHtml(item.title)}</span>
        <span class="row-url">${escapeHtml(hostOf(item.url) || item.url)}</span>
      </span>
      <span class="row-go">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M7 17 17 7" />
          <path d="M8 7h9v9" />
        </svg>
      </span>
    </div>`;
}

function renderBookmarks() {
  const query = state.query.trim().toLowerCase();
  const items = query
    ? state.bookmarks.filter((item) => item.title.toLowerCase().includes(query) || item.url.toLowerCase().includes(query))
    : state.bookmarks;

  els.bmCount.textContent = state.bookmarks.length ? String(state.bookmarks.length) : '';

  if (!state.bookmarksLoaded) {
    els.bmList.innerHTML = '';
    els.bmEmpty.hidden = false;
    els.bmEmptyText.textContent = '正在读取收藏夹…';
    return;
  }

  els.bmList.innerHTML = items.map(bookmarkRowHtml).join('');
  els.bmEmpty.hidden = items.length > 0;
  els.bmEmptyText.textContent = query
    ? `没有匹配「${state.query.trim()}」的链接`
    : '收藏夹里还没有链接';
  wireFavicons(els.bmList);
}

/* ------------------------------------------------------------------ */
/* 私有文件夹                                                         */
/* ------------------------------------------------------------------ */

function isUnlocked() {
  return Boolean(state.vault.key) && Date.now() < state.vault.until;
}

// 每次操作前校验有效期，超时立即锁定
function ensureUnlocked() {
  if (!state.vault.key) return false;
  if (Date.now() >= state.vault.until) {
    lockVault(true);
    return false;
  }
  return true;
}

async function refreshAccounts() {
  try {
    state.accounts = await Vault.getAccounts();
  } catch {
    state.accounts = [];
  }
  if (state.view === 'private' && !isUnlocked()) renderLockCard();
}

function renderPrivate() {
  const unlocked = isUnlocked();
  els.lockCard.hidden = unlocked;
  els.vaultView.hidden = !unlocked;
  if (unlocked) {
    els.vaultName.textContent = state.vault.account ? state.vault.account.name : '';
    renderVaultList();
    updateCountdown();
  } else {
    renderLockCard();
  }
}

function renderLockCard() {
  const creating = state.vault.mode === 'create';
  els.unlockForm.hidden = creating;
  els.createForm.hidden = !creating;
  els.switchMode.textContent = creating ? '返回解锁' : '创建新账号';
  els.lockHint.textContent = state.accounts.length
    ? `已创建 ${state.accounts.length} 个账号，每个密码对应一个账号`
    : '还没有账号。设置一个密码即可创建账号，链接只在输入该密码后可见。';
  els.lockNotice.hidden = !state.vault.notice;
  els.lockNotice.textContent = state.vault.notice;
  clearLockError();
}

function privateRowHtml(link) {
  return `
    <div class="row pv-row" data-id="${escapeHtml(link.id)}">
      ${faviconHtml(link.url, firstChar(hostOf(link.url) || link.title))}
      <span class="texts" data-action="open" role="button" tabindex="0" title="${escapeHtml(link.url)}">
        <span class="row-title">${escapeHtml(link.title)}</span>
        <span class="row-url">${escapeHtml(hostOf(link.url) || link.url)}</span>
      </span>
      <span class="row-actions">
        <button class="mini" type="button" data-action="edit" title="编辑">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M4 20h4l10-10a2.5 2.5 0 0 0-3.5-3.5L4.5 16.5 4 20Z" />
          </svg>
        </button>
        <button class="mini danger" type="button" data-action="remove" title="删除">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M4 7h16" />
            <path d="M9 7V5h6v2" />
            <path d="M6.5 7 7 20h10l.5-13" />
          </svg>
        </button>
      </span>
    </div>`;
}

function editRowHtml(link) {
  return `
    <div class="row pv-row editing" data-id="${escapeHtml(link.id)}">
      <div class="edit-form">
        <input class="edit-title" type="text" value="${escapeHtml(link.title)}" placeholder="标题" maxlength="120">
        <input class="edit-url" type="text" value="${escapeHtml(link.url)}" placeholder="https://example.com" spellcheck="false">
        <div class="edit-actions">
          <button class="btn ghost sm" type="button" data-action="cancel-edit">取消</button>
          <button class="btn primary sm" type="button" data-action="save-edit">保存</button>
        </div>
      </div>
    </div>`;
}

function confirmRowHtml(link) {
  return `
    <div class="row pv-row confirming" data-id="${escapeHtml(link.id)}">
      <span class="texts">
        <span class="row-title">删除「${escapeHtml(link.title)}」？</span>
      </span>
      <span class="row-actions">
        <button class="btn ghost sm" type="button" data-action="cancel-remove">取消</button>
        <button class="btn danger sm" type="button" data-action="confirm-remove">删除</button>
      </span>
    </div>`;
}

function renderVaultList() {
  const query = state.query.trim().toLowerCase();
  const source = state.vault.links;
  const links = query
    ? source.filter((link) => link.title.toLowerCase().includes(query) || link.url.toLowerCase().includes(query))
    : source;

  els.vaultCount.textContent = source.length ? `${source.length} 个` : '';

  els.pvList.innerHTML = links.map((link) => {
    if (link.id === state.vault.confirmId) return confirmRowHtml(link);
    if (link.id === state.vault.editId) return editRowHtml(link);
    return privateRowHtml(link);
  }).join('');

  els.pvEmpty.hidden = links.length > 0;
  els.pvEmptyText.textContent = query ? '没有匹配的私有链接' : '还没有私有链接';
  wireFavicons(els.pvList);

  if (state.vault.focusEdit && state.vault.editId) {
    const input = els.pvList.querySelector('.edit-title');
    if (input) {
      input.focus();
      input.select();
    }
    state.vault.focusEdit = false;
  }
}

async function persistVault() {
  const { account, key, links } = state.vault;
  if (!account || !key) return false;
  try {
    await Vault.save(account, key, links);
    return true;
  } catch {
    setStatus('保存失败，请重试');
    return false;
  }
}

async function addPrivateLink(title, url) {
  if (!ensureUnlocked()) return;
  if (state.vault.links.some((item) => item.url === url)) {
    setStatus('该链接已在私有文件夹中');
    return;
  }

  state.vault.links.unshift({
    id: crypto.randomUUID(),
    title: String(title || '').trim() || hostOf(url) || url,
    url,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });

  const saved = await persistVault();
  if (!saved) {
    state.vault.links.shift();
    renderVaultList();
    return;
  }

  if (state.query) {
    state.query = '';
    els.searchInput.value = '';
    els.searchClear.hidden = true;
  }

  els.addTitle.value = '';
  els.addUrl.value = '';
  renderVaultList();
  renderSubtitle();
  setStatus('已添加到私有文件夹');
}

function openSession({ account, key, links }) {
  state.vault.account = account;
  state.vault.key = key;
  state.vault.links = [...links].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  state.vault.until = Date.now() + UNLOCK_MS;
  state.vault.mode = 'unlock';
  state.vault.notice = '';
  state.vault.editId = null;
  state.vault.confirmId = null;
  state.vault.focusEdit = false;
  els.unlockPassword.value = '';
  clearLockError();
  render();
  startLockTimer();
  setStatus('已解锁，5 分钟内有效');
  refreshAccounts();
}

function lockVault(expired) {
  stopLockTimer();
  state.vault.account = null;
  state.vault.key = null;
  state.vault.links = [];
  state.vault.until = 0;
  state.vault.editId = null;
  state.vault.confirmId = null;
  state.vault.mode = 'unlock';
  state.vault.focusEdit = false;
  state.vault.notice = expired ? '解锁有效期已过，已自动锁定，请重新输入密码。' : '';
  state.query = '';
  els.searchInput.value = '';
  els.searchClear.hidden = true;
  render();
  if (expired) setStatus('私有文件夹已锁定');
}

/* 解锁倒计时 */

function formatRemaining(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = String(Math.floor(total / 60)).padStart(2, '0');
  const seconds = String(total % 60).padStart(2, '0');
  return `${minutes}:${seconds}`;
}

function updateCountdown() {
  const left = Math.max(0, state.vault.until - Date.now());
  els.countdown.textContent = formatRemaining(left);
  els.countdown.classList.toggle('low', left <= 60 * 1000);
}

function startLockTimer() {
  stopLockTimer();
  updateCountdown();
  lockTimer = window.setInterval(() => {
    if (!state.vault.key) {
      stopLockTimer();
      return;
    }
    if (Date.now() >= state.vault.until) {
      lockVault(true);
      return;
    }
    updateCountdown();
  }, 1000);
}

function stopLockTimer() {
  if (lockTimer) {
    clearInterval(lockTimer);
    lockTimer = null;
  }
}

/* ------------------------------------------------------------------ */
/* 渲染主循环                                                         */
/* ------------------------------------------------------------------ */

function renderSubtitle() {
  if (state.view === 'bookmarks') {
    els.subtitle.textContent = state.bookmarksLoaded
      ? `共 ${state.bookmarks.length} 个链接 · 不区分文件夹`
      : '正在读取收藏夹…';
    return;
  }
  if (isUnlocked()) {
    const name = state.vault.account ? state.vault.account.name : '私有账号';
    els.subtitle.textContent = `${name} · 已解锁 ${state.vault.links.length} 个链接`;
  } else {
    els.subtitle.textContent = '私有文件夹 · 已锁定';
  }
}

function render() {
  const isPrivate = state.view === 'private';
  document.body.classList.toggle('is-private', isPrivate);
  els.bookmarksView.hidden = isPrivate;
  els.privateView.hidden = !isPrivate;

  els.tabs.querySelectorAll('.tab').forEach((tab) => {
    tab.classList.toggle('is-on', tab.dataset.view === state.view);
  });

  const unlocked = isUnlocked();
  const searchable = !isPrivate || unlocked;
  els.searchWrap.hidden = !searchable;
  els.searchInput.placeholder = isPrivate ? '搜索私有链接…' : '搜索收藏夹…';

  if (isPrivate) renderPrivate();
  else renderBookmarks();

  renderSubtitle();
}

function switchView(view) {
  if (state.view === view) return;
  state.view = view;
  state.query = '';
  els.searchInput.value = '';
  els.searchClear.hidden = true;
  render();
}

/* ------------------------------------------------------------------ */
/* 事件处理                                                           */
/* ------------------------------------------------------------------ */

async function onUnlock(event) {
  event.preventDefault();
  const password = els.unlockPassword.value;
  if (!password) {
    showLockError('请输入密码');
    return;
  }

  clearLockError();
  setButtonBusy(els.unlockBtn, true, '验证中…');
  try {
    const result = await Vault.open(password);
    if (!result) {
      showLockError('密码不正确');
      return;
    }
    openSession(result);
  } catch {
    showLockError('解锁失败，请重试');
  } finally {
    setButtonBusy(els.unlockBtn, false, '解锁');
  }
}

async function onCreateAccount(event) {
  event.preventDefault();
  const name = els.createName.value.trim();
  const password = els.createPassword.value;
  const confirm = els.createPassword2.value;

  if (!password) {
    showLockError('请设置密码');
    return;
  }
  if (password.length < 4) {
    showLockError('密码至少 4 位');
    return;
  }
  if (password !== confirm) {
    showLockError('两次输入的密码不一致');
    return;
  }

  clearLockError();
  setButtonBusy(els.createBtn, true, '创建中…');
  try {
    const result = await Vault.create(name, password);
    els.createName.value = '';
    els.createPassword.value = '';
    els.createPassword2.value = '';
    state.accounts = [...state.accounts, result.account];
    openSession(result);
    setStatus('账号已创建并解锁');
  } catch (error) {
    showLockError(error && error.message ? error.message : '创建失败，请重试');
  } finally {
    setButtonBusy(els.createBtn, false, '创建账号并解锁');
  }
}

async function onAddSubmit(event) {
  event.preventDefault();
  if (!ensureUnlocked()) return;
  const url = normalizeUrl(els.addUrl.value);
  if (!isValidUrl(url)) {
    setStatus('请输入有效的网址');
    els.addUrl.focus();
    return;
  }
  await addPrivateLink(els.addTitle.value, url);
}

async function onAddCurrent() {
  if (!ensureUnlocked()) return;
  try {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!tab || !tab.url || !/^https?:/i.test(tab.url)) {
      setStatus('当前页面不是可保存的网页');
      return;
    }
    await addPrivateLink(tab.title || '', tab.url);
  } catch {
    setStatus('读取当前页面失败');
  }
}

async function onVaultListClick(event) {
  if (!ensureUnlocked()) return;

  const actionEl = event.target.closest('[data-action]');
  const rowEl = event.target.closest('.pv-row');
  if (!actionEl || !rowEl) return;

  const { id } = rowEl.dataset;
  const link = state.vault.links.find((item) => item.id === id);
  if (!link) return;

  const action = actionEl.dataset.action;

  if (action === 'open') {
    await openLink(link.url);
    return;
  }

  if (action === 'edit') {
    state.vault.editId = id;
    state.vault.confirmId = null;
    state.vault.focusEdit = true;
    renderVaultList();
    return;
  }

  if (action === 'remove') {
    state.vault.confirmId = id;
    state.vault.editId = null;
    renderVaultList();
    return;
  }

  if (action === 'cancel-edit' || action === 'cancel-remove') {
    state.vault.editId = null;
    state.vault.confirmId = null;
    renderVaultList();
    return;
  }

  if (action === 'save-edit') {
    const titleInput = rowEl.querySelector('.edit-title');
    const urlInput = rowEl.querySelector('.edit-url');
    const url = normalizeUrl(urlInput ? urlInput.value : '');
    if (!isValidUrl(url)) {
      setStatus('请输入有效的网址');
      if (urlInput) urlInput.focus();
      return;
    }
    if (state.vault.links.some((item) => item.id !== id && item.url === url)) {
      setStatus('该链接已在私有文件夹中');
      return;
    }

    const prev = { title: link.title, url: link.url, updatedAt: link.updatedAt };
    link.title = String(titleInput ? titleInput.value : '').trim() || hostOf(url) || url;
    link.url = url;
    link.updatedAt = Date.now();

    const saved = await persistVault();
    if (!saved) {
      Object.assign(link, prev);
      return;
    }
    state.vault.editId = null;
    renderVaultList();
    renderSubtitle();
    setStatus('已保存修改');
    return;
  }

  if (action === 'confirm-remove') {
    const index = state.vault.links.findIndex((item) => item.id === id);
    if (index < 0) return;
    const [removed] = state.vault.links.splice(index, 1);
    state.vault.confirmId = null;
    const saved = await persistVault();
    if (!saved && removed) state.vault.links.splice(index, 0, removed);
    renderVaultList();
    renderSubtitle();
    setStatus(saved ? '已删除链接' : '删除失败，请重试');
  }
}

function bindEvents() {
  els.tabs.addEventListener('click', (event) => {
    const tab = event.target.closest('.tab');
    if (tab) switchView(tab.dataset.view);
  });

  els.refreshBtn.addEventListener('click', async () => {
    await refreshBookmarks();
    await refreshAccounts();
    setStatus('已刷新');
  });

  els.searchInput.addEventListener('input', () => {
    state.query = els.searchInput.value;
    els.searchClear.hidden = !state.query;
    if (state.view === 'private') renderVaultList();
    else renderBookmarks();
  });

  els.searchClear.addEventListener('click', () => {
    state.query = '';
    els.searchInput.value = '';
    els.searchClear.hidden = true;
    els.searchInput.focus();
    if (state.view === 'private') renderVaultList();
    else renderBookmarks();
  });

  els.bmList.addEventListener('click', (event) => {
    const row = event.target.closest('.row[data-url]');
    if (row) openLink(row.dataset.url);
  });

  els.bmList.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const row = event.target.closest('.row[data-url]');
    if (!row) return;
    event.preventDefault();
    openLink(row.dataset.url);
  });

  els.pvList.addEventListener('click', onVaultListClick);

  els.pvList.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    if (!event.target.closest('[data-action="open"]')) return;
    const row = event.target.closest('.pv-row');
    if (!row) return;
    event.preventDefault();
    onVaultListClick({ target: event.target });
  });

  els.unlockForm.addEventListener('submit', onUnlock);
  els.createForm.addEventListener('submit', onCreateAccount);

  els.switchMode.addEventListener('click', () => {
    state.vault.mode = state.vault.mode === 'create' ? 'unlock' : 'create';
    renderLockCard();
    if (state.vault.mode === 'create') els.createName.focus();
    else els.unlockPassword.focus();
  });

  els.lockBtn.addEventListener('click', () => {
    if (!state.vault.key) return;
    lockVault(false);
    setStatus('已锁定私有文件夹');
  });

  els.addForm.addEventListener('submit', onAddSubmit);
  els.addCurrent.addEventListener('click', onAddCurrent);

  if (chrome.bookmarks && chrome.bookmarks.onCreated) {
    chrome.bookmarks.onCreated.addListener(scheduleBookmarkReload);
    chrome.bookmarks.onChanged.addListener(scheduleBookmarkReload);
    chrome.bookmarks.onRemoved.addListener(scheduleBookmarkReload);
    chrome.bookmarks.onMoved.addListener(scheduleBookmarkReload);
  }
}

function init() {
  bindEvents();
  render();
  refreshBookmarks();
  refreshAccounts();
}

init();
