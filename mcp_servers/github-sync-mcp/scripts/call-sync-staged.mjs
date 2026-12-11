/**
 * 独立驱动 github-sync-mcp：以 stdio 方式拉起 src/server.js，
 * 依次发送 initialize / notifications/initialized / tools/call sync_staged。
 *
 * 只在「扩展未连接」时重试（该失败发生在任何写入之前，重试无副作用），
 * 其它错误立即退出，避免重复产生远端提交。
 *
 * 用法（在 mcp_servers/github-sync-mcp 目录下）：
 *   node scripts/call-sync-staged.mjs
 *   node scripts/call-sync-staged.mjs --owner YanJun19820509 --repo edge-extensions --branch main --message "提交信息"
 *   node scripts/call-sync-staged.mjs --tool check_status
 *
 * 注意：8765 端口被 Trae 里已启动的 github-sync MCP 占用时，本脚本拉起的新进程会绑定失败退出；
 * 运行前请在 Trae 的 MCP 面板停用该 server，让本脚本独占 8765。
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CALL_TIMEOUT_MS = 120000;

function parseArgs(argv) {
  const opts = {
    tool: 'sync_staged',
    owner: 'YanJun19820509',
    repo: 'edge-extensions',
    branch: 'main',
    message: '同步 github-sync 插件授权页改动：auth.css、auth.html、auth.js',
    retries: 20,
    interval: 3000,
  };
  const numberKeys = new Set(['retries', 'interval']);

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const name = token.slice(2);
    if (!(name in opts)) {
      console.warn('忽略未知参数：' + token);
      continue;
    }
    const value = argv[i + 1];
    if (value === undefined) throw new Error('参数缺少取值：' + token);
    opts[name] = numberKeys.has(name) ? Number(value) : value;
    i += 1;
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const child = spawn(process.execPath, ['src/server.js'], {
  cwd: serverDir,
  stdio: ['pipe', 'pipe', 'pipe'],
});

let seq = 0;
let exited = false;
let exitInfo = '';
const pending = new Map();

readline.createInterface({ input: child.stdout }).on('line', (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    console.error('[协议] 无法解析的服务器输出：' + line);
    return;
  }
  if (typeof message.id === 'number' && pending.has(message.id)) {
    const entry = pending.get(message.id);
    pending.delete(message.id);
    clearTimeout(entry.timer);
    if (message.error) entry.reject(new Error(message.error.message || '协议错误'));
    else entry.resolve(message.result);
  }
});

child.stderr.on('data', (chunk) => {
  const text = chunk.toString().trim();
  if (text) console.error('[server] ' + text);
});

child.on('exit', (code, signal) => {
  exited = true;
  exitInfo = '退出码 ' + code + (signal ? '，信号 ' + signal : '');
  for (const [id, entry] of pending) {
    clearTimeout(entry.timer);
    pending.delete(id);
    entry.reject(new Error('MCP 进程已退出（' + exitInfo + '）'));
  }
});

function request(method, params) {
  if (exited) return Promise.reject(new Error('MCP 进程已退出（' + exitInfo + '）'));
  const id = ++seq;
  const payload = { jsonrpc: '2.0', id, method };
  if (params !== undefined) payload.params = params;

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('等待 ' + method + ' 响应超时（' + CALL_TIMEOUT_MS + 'ms）'));
    }, CALL_TIMEOUT_MS);

    pending.set(id, { resolve, reject, timer });
    child.stdin.write(JSON.stringify(payload) + '\n');
  });
}

function notify(method, params) {
  const payload = { jsonrpc: '2.0', method };
  if (params !== undefined) payload.params = params;
  child.stdin.write(JSON.stringify(payload) + '\n');
}

/** 工具结果里的 content[0].text 是 JSON 字符串，解析出来便于判断错误码 */
function parseToolResult(result) {
  const text = result && Array.isArray(result.content) ? result.content[0]?.text : undefined;
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function buildArguments() {
  const base = { owner: opts.owner, repo: opts.repo, branch: opts.branch };
  if (opts.tool === 'sync_files') return { ...base, message: opts.message, files: [] };
  return { ...base, message: opts.message };
}

async function main() {
  const init = await request('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'call-github-sync-mcp', version: '0.0.0' },
  });
  console.log('已连接服务器：' + JSON.stringify(init.serverInfo || {}));
  notify('notifications/initialized');

  const list = await request('tools/list');
  console.log('可用工具：' + (list.tools || []).map((tool) => tool.name).join(', '));

  for (let attempt = 1; attempt <= opts.retries; attempt += 1) {
    console.log('\n第 ' + attempt + '/' + opts.retries + ' 次调用 ' + opts.tool + ' …');
    const result = await request('tools/call', { name: opts.tool, arguments: buildArguments() });
    const payload = parseToolResult(result);
    console.log(JSON.stringify(payload ?? result, null, 2));

    if (!result.isError) {
      console.log('\n成功：' + (payload?.commitSha ? '远端提交 ' + payload.commitSha : '见上方结果'));
      return 0;
    }

    const code = payload?.error?.code || 'unknown';
    if (code !== 'extension_not_connected') {
      console.error('\n失败（' + code + '）：该错误不在重试范围，已停止');
      return 1;
    }

    if (attempt === opts.retries) {
      console.error('\n重试用尽：扩展始终未连接');
      return 1;
    }

    console.log('扩展未连接，' + opts.interval / 1000 + ' 秒后重试——请现在点扩展图标打开授权页唤醒 service worker');
    await sleep(opts.interval);
  }

  return 1;
}

main()
  .then((code) => shutdown(code))
  .catch((err) => {
    console.error('\n执行失败：' + err.message);
    if (exited) {
      console.error('提示：若提示端口 8765 被占用，请先在 Trae 的 MCP 面板停用 github-sync 再运行本脚本');
    }
    shutdown(1);
  });

function shutdown(code) {
  if (exited) {
    process.exit(code);
    return;
  }
  child.stdin.end();
  const timer = setTimeout(() => {
    child.kill();
    process.exit(code);
  }, 3000);
  child.on('exit', () => {
    clearTimeout(timer);
    process.exit(code);
  });
}
