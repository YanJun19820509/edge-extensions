// github-sync 端到端测试脚本
// 链路：本脚本（MCP 客户端）→ stdio → MCP 进程 → WebSocket → 扩展 → GitHub API → 远端仓库
// 用法：在 mcp_servers/github-sync-mcp 目录执行 `npm run e2e`，或用环境变量覆盖参数
//   GH_E2E_OWNER       仓库所有者（默认 YanJun19820509）
//   GH_E2E_REPO        仓库名（默认 edge-extensions）
//   GH_E2E_BRANCH      分支（默认 main）
//   GH_E2E_FILE        本地与远端共用的相对路径（默认 e2e-sync-test.txt）
//   GH_E2E_EXT_ID      扩展 ID，用于提示打开授权页（默认 nijimjdegcckmdfbdmdijeghlphegkdn）
//   GH_E2E_LINK_WAIT   等待扩展连接的秒数（默认 120）
// 加 --read-only 只做 check_status，不产生远端提交。

import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import fs from 'node:fs/promises';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const OWNER = process.env.GH_E2E_OWNER || 'YanJun19820509';
const REPO = process.env.GH_E2E_REPO || 'edge-extensions';
const BRANCH = process.env.GH_E2E_BRANCH || 'main';
const FILE = process.env.GH_E2E_FILE || 'e2e-sync-test.txt';
const EXT_ID = process.env.GH_E2E_EXT_ID || 'nijimjdegcckmdfbdmdijeghlphegkdn';
const LINK_WAIT_MS = Number(process.env.GH_E2E_LINK_WAIT || 120) * 1000;
const READ_ONLY = process.argv.includes('--read-only');

const PKG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WS_PORT = 8765;

function log(step, message) {
  console.log('[' + step + '] ' + message);
}

function fail(message) {
  console.error('\n✗ ' + message);
  process.exitCode = 1;
}

function portInUse(port) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port, timeout: 1000 });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('timeout', () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('error', () => resolve(false));
  });
}

/** 极简 MCP stdio 客户端：只实现 initialize / tools/list / tools/call */
function createClient(child) {
  const pending = new Map();
  let seq = 0;

  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (typeof msg.id === 'number' && pending.has(msg.id)) {
      const { resolve } = pending.get(msg.id);
      pending.delete(msg.id);
      resolve(msg);
    }
  });

  child.stderr.on('data', (chunk) => {
    for (const line of chunk.toString().split('\n')) {
      if (line.trim()) console.log('  [mcp] ' + line.trim());
    }
  });

  function request(method, params) {
    const id = ++seq;
    return new Promise((resolve) => {
      pending.set(id, { resolve });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  async function callTool(name, args) {
    const res = await request('tools/call', { name, arguments: args });
    if (res.error) return { ok: false, payload: { error: { code: 'protocol', message: res.error.message } } };
    const text = res.result?.content?.[0]?.text || '{}';
    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
      payload = { raw: text };
    }
    return { ok: !res.result?.isError && !payload.error, payload };
  }

  return { request, callTool };
}

async function waitForExtension(client) {
  const deadline = Date.now() + LINK_WAIT_MS;
  let warned = false;
  while (Date.now() < deadline) {
    const res = await client.callTool('check_status', {
      owner: OWNER,
      repo: REPO,
      branch: BRANCH,
      paths: [FILE],
    });
    if (res.ok) return res;
    const code = res.payload?.error?.code;
    if (code !== 'extension_not_connected') return res;
    if (!warned) {
      warned = true;
      log('link', '扩展尚未连上本地 MCP 进程。请在 Edge 打开：');
      log('link', '  edge-extension://' + EXT_ID + '/auth.html');
      log('link', '点「重连」，并保持该页面打开，然后等待本脚本自动继续…');
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  return { ok: false, payload: { error: { code: 'link_timeout', message: '等待扩展连接超时（' + LINK_WAIT_MS / 1000 + ' 秒）' } } };
}

async function main() {
  log('env', 'target ' + OWNER + '/' + REPO + ' @ ' + BRANCH + (READ_ONLY ? '（只读模式）' : '（会写入远端）'));

  if (await portInUse(WS_PORT)) {
    fail(
      '端口 ' + WS_PORT + ' 已被占用：Trae 正在运行 github-sync MCP。\n' +
        '  请先在 Trae 中临时停用 github-sync MCP（或退出 Trae），再运行本脚本；\n' +
        '  否则扩展会连到 Trae 的进程，而本脚本无法接管它的 stdio。'
    );
    return;
  }

  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: PKG_DIR,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const cleanup = () => {
    if (!child.killed) child.kill();
  };
  process.on('exit', cleanup);
  process.on('SIGINT', () => {
    cleanup();
    process.exit(130);
  });

  const client = createClient(child);
  const init = await client.request('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'github-sync-e2e', version: '1.0.0' },
  });
  log('mcp', '已连接 ' + (init.result?.serverInfo?.name || '未知服务') + ' v' + (init.result?.serverInfo?.version || '?'));
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');

  const tools = await client.request('tools/list', {});
  log('mcp', '工具列表：' + (tools.result?.tools || []).map((t) => t.name).join(', '));

  log('link', '等待扩展连接…');
  const first = await waitForExtension(client);
  if (!first.ok) {
    fail('扩展链路不可用：' + JSON.stringify(first.payload.error));
    return;
  }
  log('link', '扩展已连接，远端可访问');

  const checkArg = { owner: OWNER, repo: REPO, branch: BRANCH, paths: [FILE] };
  const before = await client.callTool('check_status', checkArg);
  if (!before.ok) {
    fail('check_status 失败：' + JSON.stringify(before.payload.error));
    return;
  }
  const beforeSha = before.payload.results.find((item) => item.path === FILE)?.sha ?? null;
  log('check', '同步前远端 sha：' + (beforeSha || '（文件不存在）'));

  if (READ_ONLY) {
    log('done', '只读模式结束，未写入远端');
    return;
  }

  const content = 'github-sync E2E test file\nsynced at ' + new Date().toISOString() + '\nrun id ' + Math.random().toString(36).slice(2, 10) + '\n';
  await fs.writeFile(path.join(PKG_DIR, FILE), content, 'utf8');
  log('file', '本地测试文件已写入 ' + FILE + '（' + content.length + ' 字节）');

  const sync = await client.callTool('sync_files', {
    owner: OWNER,
    repo: REPO,
    branch: BRANCH,
    message: 'e2e: github-sync 端到端测试提交',
    files: [{ path: FILE, expectedSha: beforeSha }],
  });
  if (!sync.ok || sync.payload.status !== 'success') {
    fail('sync_files 未成功：' + JSON.stringify(sync.payload.error || sync.payload));
    return;
  }

  const result = sync.payload.results[0];
  log('sync', '提交成功 commitSha=' + sync.payload.commitSha);
  log('sync', '文件 ' + result.path + ' localSha=' + result.localSha + ' remoteSha=' + result.remoteSha);
  log('sync', 'gitFetch：' + (sync.payload.gitFetch?.ok ? '成功' : '失败（' + sync.payload.gitFetch?.message + '）'));

  // 复核远端文件 sha 是否已变为同步返回的 remoteSha
  const after = await client.callTool('check_status', {
    owner: OWNER,
    repo: REPO,
    branch: BRANCH,
    paths: [FILE],
  });
  const afterSha = after.ok ? after.payload.results.find((item) => item.path === FILE)?.sha ?? null : null;
  if (afterSha !== result.remoteSha) {
    fail('复核失败：远端 sha ' + afterSha + ' 与同步返回的 remoteSha ' + result.remoteSha + ' 不一致');
    return;
  }

  log('done', '端到端校验通过：读出、写入、提交 sha、远端 sha 复核与 git fetch 均完成');
}

main().catch((err) => {
  fail('脚本异常：' + (err && err.stack ? err.stack : err));
  process.exit(1);
});
