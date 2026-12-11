// 连接本地 MCP 进程（WebSocket + 内置握手常量），并把同步请求交给 GitHub API 执行
import { fetchRemoteShas, syncFiles } from './js/github-api.js';
import { LinkClient } from './js/link-client.js';

const WS_URL = 'ws://127.0.0.1:8765';
// 与本地 MCP 进程约定的握手常量，对应 mcp_servers/github-sync-mcp/src/config.js 的 PAIR_TOKEN
const PAIR_TOKEN = 'github-sync-extension-v1';

async function getToken() {
  const { token } = await chrome.storage.local.get('token');
  if (!token) {
    const err = new Error('扩展尚未完成设备授权，无法访问 GitHub');
    err.code = 'unauthorized';
    throw err;
  }
  return token;
}

async function handleExtensionRequest(op, payload) {
  if (op === 'check_status') {
    const token = await getToken();
    const results = await fetchRemoteShas({
      token: token,
      owner: payload.owner,
      repo: payload.repo,
      branch: payload.branch || 'main',
      paths: payload.paths || [],
    });
    return { results: results };
  }

  if (op === 'sync_files') {
    const token = await getToken();
    const result = await syncFiles({
      token: token,
      owner: payload.owner,
      repo: payload.repo,
      branch: payload.branch || 'main',
      message: payload.message,
      files: payload.files || [],
    });
    // 只有真正产生远端提交才算同步成功；冲突等情况交给 MCP 侧分类，页面不写成功日志
    if (result && result.commitSha) {
      notifySyncSuccess(payload, result);
    }
    return result;
  }

  const err = new Error('不支持的 op：' + op);
  err.code = 'unsupported_op';
  throw err;
}

// 通知授权页写一条「同步成功」日志；页面未打开时静默忽略
function notifySyncSuccess(payload, result) {
  chrome.runtime
    .sendMessage({
      type: 'sync:success',
      owner: payload.owner,
      repo: payload.repo,
      branch: payload.branch || 'main',
      commitSha: result.commitSha,
      fileCount: (result.results || []).length,
    })
    .catch(function () {});
}

const link = new LinkClient({
  url: WS_URL,
  pairToken: PAIR_TOKEN,
  onStatus: (status) => chrome.storage.local.set({ linkStatus: { ...status, at: Date.now() } }),
  onRequest: handleExtensionRequest,
});

// 点击工具栏图标时打开授权页
chrome.action.onClicked.addListener(function () {
  chrome.tabs.create({ url: chrome.runtime.getURL('auth.html') });
});

link.connect();

chrome.runtime.onStartup.addListener(() => link.reconnect());
chrome.runtime.onInstalled.addListener(() => link.reconnect());
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message) return;
  if (message.type === 'link:reconnect') {
    link.reconnect();
    sendResponse({ ok: true });
    return;
  }
  // 页面轮询用：返回真实连接状态，而不是读取可能已冻结的 storage 快照
  if (message.type === 'link:status') {
    const status = link.status;
    sendResponse({ ok: true, connected: status.connected, readyState: status.readyState });
  }
});
