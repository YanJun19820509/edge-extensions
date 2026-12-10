import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createMcpHandler } from '../src/mcp.js';
import { createRemoteCall } from '../src/remote-call.js';
import { syncFilesTool } from '../src/tools/sync-files.js';
import { FakeExtensionTransport } from './fakes/fake-extension-transport.js';
import { InMemoryGitHub } from './fakes/in-memory-github.js';

async function makeRepo(files) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'github-sync-boundary-'));
  for (const [name, content] of Object.entries(files)) {
    await fs.writeFile(path.join(root, name), content);
  }
  return root;
}

function createHandler({ link, cwd }) {
  return createMcpHandler({
    tools: [syncFilesTool],
    context: { link, cwd, remoteCall: createRemoteCall({ sleep: async () => {} }), runGitFetch: async () => {} },
  });
}

function callSync(handler, args) {
  return handler.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'sync_files', arguments: args },
  });
}

function parseResult(result) {
  return JSON.parse(result.content[0].text);
}

async function setup(files) {
  const root = await makeRepo(files);
  const github = new InMemoryGitHub();
  const link = new FakeExtensionTransport({ github });
  return { github, link, handler: createHandler({ link, cwd: root }) };
}

test('含 NUL 字节的文件按二进制拒绝，不产生任何远端请求', async () => {
  const { github, link, handler } = await setup({ 'bin.dat': Buffer.from([0x68, 0x00, 0x69]) });

  const response = await callSync(handler, {
    owner: 'o',
    repo: 'r',
    message: 'sync',
    files: [{ path: 'bin.dat' }],
  });

  const data = parseResult(response.result);
  assert.equal(data.status, 'rejected');
  assert.equal(data.results[0].status, 'rejected');
  assert.equal(data.results[0].reason, 'binary_not_supported');
  assert.match(data.results[0].message, /NUL/);

  assert.deepEqual(link.calls, []);
  assert.equal(github.requests.length, 0);
  assert.equal(github.commitCount, 0);
});

test('单文件超过 1MB 时拒绝同步', async () => {
  const { github, link, handler } = await setup({ 'big.txt': Buffer.alloc(1024 * 1024 + 1, 0x61) });

  const response = await callSync(handler, {
    owner: 'o',
    repo: 'r',
    message: 'sync',
    files: [{ path: 'big.txt' }],
  });

  const data = parseResult(response.result);
  assert.equal(data.status, 'rejected');
  assert.equal(data.results[0].reason, 'file_too_large');
  assert.match(data.results[0].message, /1MB/);
  assert.deepEqual(link.calls, []);
  assert.equal(github.requests.length, 0);
  assert.equal(github.commitCount, 0);
});

test('正好 1MB 的文件不受影响，可以正常同步', async () => {
  const { github, link, handler } = await setup({ 'exact.txt': Buffer.alloc(1024 * 1024, 0x61) });

  const response = await callSync(handler, {
    owner: 'o',
    repo: 'r',
    message: 'sync',
    files: [{ path: 'exact.txt' }],
  });

  const data = parseResult(response.result);
  assert.equal(data.status, 'success');
  assert.equal(github.commitCount, 1);
  assert.equal(link.calls.length, 2);
});

test('请求删除文件时明确返回不支持', async () => {
  const { github, link, handler } = await setup({ 'a.txt': 'a\n' });

  const response = await callSync(handler, {
    owner: 'o',
    repo: 'r',
    message: 'sync',
    files: [{ path: 'a.txt', deleted: true }],
  });

  const data = parseResult(response.result);
  assert.equal(data.status, 'rejected');
  assert.equal(data.results[0].reason, 'delete_not_supported');
  assert.match(data.results[0].message, /不支持删除/);
  assert.deepEqual(link.calls, []);
  assert.equal(github.commitCount, 0);
});

test('请求重命名文件时明确返回不支持', async () => {
  const { github, link, handler } = await setup({ 'a.txt': 'a\n' });

  const response = await callSync(handler, {
    owner: 'o',
    repo: 'r',
    message: 'sync',
    files: [{ path: 'a.txt', renameTo: 'b.txt' }],
  });

  const data = parseResult(response.result);
  assert.equal(data.status, 'rejected');
  assert.equal(data.results[0].reason, 'rename_not_supported');
  assert.match(data.results[0].message, /不支持重命名/);
  assert.deepEqual(link.calls, []);
  assert.equal(github.commitCount, 0);
});

test('批量中有一个文件被拒绝时整批不写入，并列出被拒绝文件与原因', async () => {
  const { github, link, handler } = await setup({
    'ok.txt': 'ok\n',
    'bin.dat': Buffer.from([0x00, 0x01]),
  });

  const response = await callSync(handler, {
    owner: 'o',
    repo: 'r',
    message: 'sync',
    files: [{ path: 'ok.txt' }, { path: 'bin.dat' }],
  });

  const data = parseResult(response.result);
  assert.equal(data.status, 'rejected');
  const byPath = Object.fromEntries(data.results.map((item) => [item.path, item]));
  assert.equal(byPath['bin.dat'].status, 'rejected');
  assert.equal(byPath['bin.dat'].reason, 'binary_not_supported');
  assert.equal(byPath['ok.txt'].status, 'skipped');
  assert.equal(byPath['ok.txt'].reason, 'batch_rejected');

  // 校验在远端交互之前完成
  assert.deepEqual(link.calls, []);
  assert.equal(github.requests.length, 0);
  assert.equal(github.commitCount, 0);
});

test('拒绝与读取失败混合时分别标注，整批仍不写入', async () => {
  const { github, link, handler } = await setup({ 'bin.dat': Buffer.from([0x00, 0x01]) });

  const response = await callSync(handler, {
    owner: 'o',
    repo: 'r',
    message: 'sync',
    files: [{ path: 'bin.dat' }, { path: 'missing.txt' }],
  });

  const data = parseResult(response.result);
  assert.equal(data.status, 'rejected');
  assert.match(data.message, /无法读取/);
  const byPath = Object.fromEntries(data.results.map((item) => [item.path, item]));
  assert.equal(byPath['bin.dat'].status, 'rejected');
  assert.equal(byPath['bin.dat'].reason, 'binary_not_supported');
  assert.equal(byPath['missing.txt'].status, 'error');
  assert.equal(byPath['missing.txt'].reason, 'local_file_missing');

  assert.deepEqual(link.calls, []);
  assert.equal(github.commitCount, 0);
});
