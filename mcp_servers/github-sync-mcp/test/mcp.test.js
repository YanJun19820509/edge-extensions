import test from 'node:test';
import assert from 'node:assert/strict';
import { createMcpHandler } from '../src/mcp.js';
import { checkStatusTool } from '../src/tools/check-status.js';
import { FakeExtensionTransport } from './fakes/fake-extension-transport.js';

function createHandler(link = new FakeExtensionTransport({ connected: false })) {
  return createMcpHandler({ tools: [checkStatusTool], context: { link, cwd: process.cwd() } });
}

test('initialize 返回协议版本与工具能力', async () => {
  const handler = createHandler();
  const response = await handler.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'trae', version: '0' } },
  });

  assert.equal(response.result.protocolVersion, '2024-11-05');
  assert.deepEqual(response.result.capabilities, { tools: { listChanged: false } });
  assert.equal(response.result.serverInfo.name, 'github-sync-mcp');
});

test('tools/list 列出 check_status 及其入参 schema', async () => {
  const handler = createHandler();
  const response = await handler.handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' });

  assert.equal(response.result.tools.length, 1);
  const tool = response.result.tools[0];
  assert.equal(tool.name, 'check_status');
  assert.deepEqual(tool.inputSchema.required, ['owner', 'repo', 'paths']);
});

test('未知工具返回协议错误', async () => {
  const handler = createHandler();
  const response = await handler.handleMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'sync_files', arguments: {} },
  });

  assert.equal(response.error.code, -32602);
});

test('通知类消息不产生响应', async () => {
  const handler = createHandler();
  const response = await handler.handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(response, null);
});

test('扩展未连接时 tools/call 返回 isError 而非挂起', async () => {
  const handler = createHandler();
  const startedAt = Date.now();
  const response = await handler.handleMessage({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'check_status', arguments: { owner: 'o', repo: 'r', paths: ['a.txt'] } },
  });

  assert.equal(response.result.isError, true);
  assert.ok(Date.now() - startedAt < 1000);
});
