import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AppError } from '../src/errors.js';
import { createMcpHandler } from '../src/mcp.js';
import { createRemoteCall } from '../src/remote-call.js';
import { checkStatusTool } from '../src/tools/check-status.js';
import { syncFilesTool } from '../src/tools/sync-files.js';
import { FakeExtensionTransport } from './fakes/fake-extension-transport.js';
import { InMemoryGitHub } from './fakes/in-memory-github.js';

function networkFailure(stage = 'safe') {
  return new AppError('network', '网络请求失败：Failed to fetch', { network: true, stage });
}

function httpFailure(status, githubMessage = '', stage = 'safe') {
  return new AppError('http_error', 'GitHub 请求失败（HTTP ' + status + '）', { status, githubMessage, stage });
}

function createHandler({ link, cwd = process.cwd(), sleeps = [] }) {
  return createMcpHandler({
    tools: [checkStatusTool, syncFilesTool],
    context: {
      link,
      cwd,
      remoteCall: createRemoteCall({ sleep: async (ms) => sleeps.push(ms) }),
      runGitFetch: async () => {},
    },
  });
}

function callTool(handler, name, args) {
  return handler.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name, arguments: args },
  });
}

function parseResult(result) {
  return JSON.parse(result.content[0].text);
}

async function makeRepo(files) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'github-sync-retry-'));
  for (const [name, content] of Object.entries(files)) {
    await fs.writeFile(path.join(root, name), content);
  }
  return root;
}

test('网络层失败重试两次后成功，重试间隔递增', async () => {
  const link = new FakeExtensionTransport({
    github: new InMemoryGitHub(),
    failures: [networkFailure(), networkFailure()],
  });
  const sleeps = [];
  const handler = createHandler({ link, sleeps });

  const response = await callTool(handler, 'check_status', { owner: 'o', repo: 'r', paths: ['a.txt'] });

  assert.equal(response.result.isError, undefined);
  assert.equal(link.calls.length, 3);
  assert.deepEqual(sleeps, [500, 1000]);
});

test('5xx 按可重试处理，重试成功后返回成功结果', async () => {
  const link = new FakeExtensionTransport({
    github: new InMemoryGitHub(),
    failures: [httpFailure(502), httpFailure(500)],
  });
  const sleeps = [];
  const handler = createHandler({ link, sleeps });

  const response = await callTool(handler, 'check_status', { owner: 'o', repo: 'r', paths: ['a.txt'] });

  assert.equal(response.result.isError, undefined);
  assert.equal(link.calls.length, 3);
  assert.deepEqual(sleeps, [500, 1000]);
});

test('网络失败重试耗尽后返回明确失败结果与重试次数', async () => {
  const link = new FakeExtensionTransport({
    github: new InMemoryGitHub(),
    failures: [networkFailure(), networkFailure(), networkFailure()],
  });
  const sleeps = [];
  const handler = createHandler({ link, sleeps });

  const response = await callTool(handler, 'check_status', { owner: 'o', repo: 'r', paths: ['a.txt'] });

  assert.equal(response.result.isError, true);
  const error = parseResult(response.result).error;
  assert.equal(error.code, 'network');
  assert.equal(error.attempts, 3);
  assert.match(error.suggestion, /网络/);
  assert.equal(link.calls.length, 3);
  assert.deepEqual(sleeps, [500, 1000]);
});

test('5xx 重试耗尽后返回服务端错误分类', async () => {
  const link = new FakeExtensionTransport({
    github: new InMemoryGitHub(),
    failures: [httpFailure(500), httpFailure(502), httpFailure(503)],
  });
  const handler = createHandler({ link });

  const response = await callTool(handler, 'check_status', { owner: 'o', repo: 'r', paths: ['a.txt'] });

  assert.equal(response.result.isError, true);
  const error = parseResult(response.result).error;
  assert.equal(error.code, 'github_server_error');
  assert.equal(error.status, 503);
  assert.equal(error.attempts, 3);
});

test('401 返回需要重新授权且不重试', async () => {
  const link = new FakeExtensionTransport({
    github: new InMemoryGitHub(),
    failures: [httpFailure(401, 'Bad credentials')],
  });
  const sleeps = [];
  const handler = createHandler({ link, sleeps });

  const response = await callTool(handler, 'check_status', { owner: 'o', repo: 'r', paths: ['a.txt'] });

  const error = parseResult(response.result).error;
  assert.equal(error.code, 'unauthorized');
  assert.equal(error.status, 401);
  assert.match(error.message, /重新授权/);
  assert.match(error.suggestion, /重新完成设备授权/);
  assert.equal(error.attempts, 1);
  assert.equal(link.calls.length, 1);
  assert.deepEqual(sleeps, []);
});

test('403 返回权限不足且不重试', async () => {
  const link = new FakeExtensionTransport({
    github: new InMemoryGitHub(),
    failures: [httpFailure(403, 'Resource not accessible by integration')],
  });
  const handler = createHandler({ link });

  const response = await callTool(handler, 'check_status', { owner: 'o', repo: 'r', paths: ['a.txt'] });

  const error = parseResult(response.result).error;
  assert.equal(error.code, 'github_forbidden');
  assert.equal(error.status, 403);
  assert.match(error.suggestion, /权限/);
  assert.equal(error.githubMessage, 'Resource not accessible by integration');
  assert.equal(error.attempts, 1);
  assert.equal(link.calls.length, 1);
});

test('404 返回仓库、分支或路径不存在', async () => {
  const link = new FakeExtensionTransport({
    github: new InMemoryGitHub(),
    failures: [httpFailure(404, 'Not Found')],
  });
  const handler = createHandler({ link });

  const response = await callTool(handler, 'check_status', { owner: 'o', repo: 'r', paths: ['a.txt'] });

  const error = parseResult(response.result).error;
  assert.equal(error.code, 'github_not_found');
  assert.match(error.message, /不存在/);
  assert.match(error.suggestion, /检查/);
  assert.equal(error.attempts, 1);
  assert.equal(link.calls.length, 1);
});

test('409 与 422 返回冲突或校验失败并保留 GitHub 原始 message', async () => {
  const conflictLink = new FakeExtensionTransport({
    github: new InMemoryGitHub(),
    failures: [httpFailure(409, 'Reference does not exist')],
  });
  const conflict = parseResult(
    (await callTool(createHandler({ link: conflictLink }), 'check_status', { owner: 'o', repo: 'r', paths: ['a.txt'] }))
      .result
  ).error;
  assert.equal(conflict.code, 'github_conflict');
  assert.match(conflict.message, /冲突或校验失败/);
  assert.equal(conflict.githubMessage, 'Reference does not exist');
  assert.equal(conflict.attempts, 1);
  assert.equal(conflictLink.calls.length, 1);

  const validationLink = new FakeExtensionTransport({
    github: new InMemoryGitHub(),
    failures: [httpFailure(422, 'Invalid request')],
  });
  const validation = parseResult(
    (await callTool(createHandler({ link: validationLink }), 'check_status', { owner: 'o', repo: 'r', paths: ['a.txt'] }))
      .result
  ).error;
  assert.equal(validation.code, 'github_validation');
  assert.equal(validation.githubMessage, 'Invalid request');
  assert.equal(validation.attempts, 1);
  assert.equal(validationLink.calls.length, 1);
});

test('403 限流返回限流分类而不是权限不足', async () => {
  const link = new FakeExtensionTransport({
    github: new InMemoryGitHub(),
    failures: [
      new AppError('http_error', 'GitHub 请求失败（HTTP 403）', {
        status: 403,
        githubMessage: 'API rate limit exceeded',
        rateLimited: true,
        stage: 'safe',
      }),
    ],
  });
  const handler = createHandler({ link });

  const response = await callTool(handler, 'check_status', { owner: 'o', repo: 'r', paths: ['a.txt'] });

  const error = parseResult(response.result).error;
  assert.equal(error.code, 'github_rate_limited');
  assert.match(error.suggestion, /限流/);
  assert.equal(link.calls.length, 1);
});

test('写入阶段的 5xx 同样不自动重试', async () => {
  const root = await makeRepo({ 'a.txt': 'local\n' });
  const github = new InMemoryGitHub();
  const link = new FakeExtensionTransport({
    github,
    failures: [{ op: 'sync_files', error: httpFailure(500, 'Internal Server Error', 'write') }],
  });
  const sleeps = [];
  const handler = createHandler({ link, cwd: root, sleeps });

  const response = await callTool(handler, 'sync_files', {
    owner: 'o',
    repo: 'r',
    message: 'sync',
    files: [{ path: 'a.txt' }],
  });

  const error = parseResult(response.result).error;
  assert.equal(error.code, 'github_server_error');
  assert.equal(error.attempts, 1);
  assert.equal(link.calls.length, 2);
  assert.deepEqual(sleeps, []);
});

test('进入写入阶段的网络失败不自动重试，避免重复提交', async () => {
  const root = await makeRepo({ 'a.txt': 'local\n' });
  const github = new InMemoryGitHub();
  const link = new FakeExtensionTransport({
    github,
    failures: [{ op: 'sync_files', error: networkFailure('write') }],
  });
  const sleeps = [];
  const handler = createHandler({ link, cwd: root, sleeps });

  const response = await callTool(handler, 'sync_files', {
    owner: 'o',
    repo: 'r',
    message: 'sync',
    files: [{ path: 'a.txt' }],
  });

  assert.equal(response.result.isError, true);
  const error = parseResult(response.result).error;
  assert.equal(error.code, 'network');
  assert.equal(error.attempts, 1);
  assert.deepEqual(sleeps, []);
  // check_status + 一次 sync_files，没有更多重试
  assert.equal(link.calls.length, 2);
  assert.equal(github.commitCount, 0);
});

test('读取阶段的网络失败重试后仍只产生一个远端提交', async () => {
  const root = await makeRepo({ 'a.txt': 'local\n' });
  const github = new InMemoryGitHub();
  const link = new FakeExtensionTransport({
    github,
    failures: [{ op: 'sync_files', error: networkFailure('safe') }],
  });
  const sleeps = [];
  const handler = createHandler({ link, cwd: root, sleeps });

  const response = await callTool(handler, 'sync_files', {
    owner: 'o',
    repo: 'r',
    message: 'sync',
    files: [{ path: 'a.txt' }],
  });

  const data = parseResult(response.result);
  assert.equal(data.status, 'success');
  assert.equal(github.commitCount, 1);
  assert.equal(link.calls.length, 3);
  assert.deepEqual(sleeps, [500]);
});
