import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { gitBlobSha } from '../src/local-blob.js';
import { createMcpHandler } from '../src/mcp.js';
import { createRemoteCall } from '../src/remote-call.js';
import { checkStatusTool } from '../src/tools/check-status.js';
import { FakeExtensionTransport } from './fakes/fake-extension-transport.js';
import { InMemoryGitHub } from './fakes/in-memory-github.js';

async function makeFixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'github-sync-check-'));
  await fs.writeFile(path.join(root, 'same.txt'), 'hello\n');
  await fs.writeFile(path.join(root, 'sizes.txt'), 'abc');
  await fs.writeFile(path.join(root, 'local-only.txt'), 'local\n');
  return root;
}

function createHandler(link, cwd) {
  return createMcpHandler({
    tools: [checkStatusTool],
    context: { link, cwd, remoteCall: createRemoteCall({ sleep: async () => {} }) },
  });
}

function callTool(handler, args) {
  return handler.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'check_status', arguments: args },
  });
}

function parseResult(result) {
  return JSON.parse(result.content[0].text);
}

test('check_status 返回本地 sha、远端 sha、是否一致与远端是否领先', async () => {
  const root = await makeFixture();
  const github = new InMemoryGitHub()
    .setRemoteSha('same.txt', gitBlobSha(Buffer.from('hello\n')))
    .setRemoteSha('sizes.txt', gitBlobSha(Buffer.from('abcd')))
    .setRemoteSha('remote-only.txt', gitBlobSha(Buffer.from('remote\n')));

  const link = new FakeExtensionTransport({ github });
  const handler = createHandler(link, root);

  const response = await callTool(handler, {
    owner: 'o',
    repo: 'r',
    paths: ['same.txt', 'sizes.txt', 'local-only.txt', 'remote-only.txt', 'missing.txt'],
  });

  assert.equal(response.result.isError, undefined);
  const data = parseResult(response.result);
  assert.equal(data.branch, 'main');

  const byPath = Object.fromEntries(data.results.map((item) => [item.path, item]));

  assert.equal(byPath['same.txt'].inSync, true);
  assert.equal(byPath['same.txt'].remoteAhead, false);

  // 大小不同（abc vs abcd）时以内容比对为准：不一致且远端领先
  assert.equal(byPath['sizes.txt'].inSync, false);
  assert.equal(byPath['sizes.txt'].remoteAhead, true);

  assert.equal(byPath['local-only.txt'].remoteSha, null);
  assert.equal(byPath['local-only.txt'].remoteAhead, false);

  assert.equal(byPath['remote-only.txt'].localSha, null);
  assert.equal(byPath['remote-only.txt'].remoteAhead, true);

  assert.equal(byPath['missing.txt'].localSha, null);
  assert.equal(byPath['missing.txt'].remoteSha, null);

  // 断言发给扩展的请求形状
  assert.deepEqual(link.calls, [
    {
      op: 'check_status',
      payload: {
        owner: 'o',
        repo: 'r',
        branch: 'main',
        paths: ['same.txt', 'sizes.txt', 'local-only.txt', 'remote-only.txt', 'missing.txt'],
      },
    },
  ]);
});

test('扩展未连接时工具立即返回明确错误', async () => {
  const root = await makeFixture();
  const link = new FakeExtensionTransport({ connected: false });
  const handler = createHandler(link, root);

  const startedAt = Date.now();
  const response = await callTool(handler, { owner: 'o', repo: 'r', paths: ['same.txt'] });
  const elapsed = Date.now() - startedAt;

  assert.equal(response.result.isError, true);
  const payload = parseResult(response.result);
  assert.equal(payload.error.code, 'extension_not_connected');
  assert.ok(elapsed < 1000, '未连接时应立即返回，实际耗时 ' + elapsed + 'ms');
});

test('扩展访问 GitHub 失败时返回分类错误', async () => {
  const root = await makeFixture();
  const github = new InMemoryGitHub().failNext({ code: 'github_forbidden', status: 403, message: '权限不足' });
  const link = new FakeExtensionTransport({ github });
  const handler = createHandler(link, root);

  const response = await callTool(handler, { owner: 'o', repo: 'r', paths: ['same.txt'] });

  assert.equal(response.result.isError, true);
  const payload = parseResult(response.result);
  assert.equal(payload.error.code, 'github_forbidden');
});

test('参数缺失时返回 invalid_arguments', async () => {
  const root = await makeFixture();
  const handler = createHandler(new FakeExtensionTransport({ github: new InMemoryGitHub() }), root);

  const response = await callTool(handler, { owner: 'o', repo: 'r', paths: [] });

  assert.equal(response.result.isError, true);
  assert.equal(parseResult(response.result).error.code, 'invalid_arguments');
});
