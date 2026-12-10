import readline from 'node:readline';
import { WS_PORT, PAIR_TOKEN } from './config.js';
import { ExtensionLink } from './extension-link.js';
import { runGitFetch } from './git-fetch.js';
import { createMcpHandler } from './mcp.js';
import { createRemoteCall } from './remote-call.js';
import { checkStatusTool } from './tools/check-status.js';
import { syncFilesTool } from './tools/sync-files.js';
import { syncStagedTool } from './tools/sync-staged.js';
import { startWsServer } from './ws-server.js';

// stdout 是 MCP 通道，日志一律写 stderr
function log(message) {
  process.stderr.write('[github-sync-mcp] ' + message + '\n');
}

function writeMessage(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

async function main() {
  const link = new ExtensionLink();

  let wsServer;
  try {
    wsServer = await startWsServer({ port: WS_PORT, pairToken: PAIR_TOKEN, link, logger: log });
  } catch (err) {
    log('启动 WebSocket 服务失败（端口 ' + WS_PORT + '）：' + err.message);
    process.exit(1);
  }

  log('WebSocket 服务已启动：ws://127.0.0.1:' + wsServer.port);
  log('握手校验已启用：内置常量 + chrome-extension:// 来源白名单');

  const handler = createMcpHandler({
    tools: [checkStatusTool, syncFilesTool, syncStagedTool],
    context: {
      link,
      cwd: process.cwd(),
      remoteCall: createRemoteCall(),
      runGitFetch: (cwd) => runGitFetch(cwd),
    },
  });

  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    let message;
    try {
      message = JSON.parse(trimmed);
    } catch (err) {
      writeMessage({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON 解析失败' } });
      return;
    }

    try {
      const response = await handler.handleMessage(message);
      if (response) writeMessage(response);
    } catch (err) {
      log('处理消息失败：' + (err.stack || err.message));
    }
  });

  rl.on('close', async () => {
    await wsServer.close();
    process.exit(0);
  });
}

main().catch((err) => {
  log('启动失败：' + (err.stack || err.message));
  process.exit(1);
});
