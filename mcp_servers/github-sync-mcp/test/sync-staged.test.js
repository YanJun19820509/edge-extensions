import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { gitBlobSha } from '../src/local-blob.js';
import { createMcpHandler } from '../src/mcp.js';
import { createRemoteCall } from '../src/remote-call.js';
import { syncStagedTool } from '../src/tools/sync-staged.js';
import { FakeExtensionTransport } from './fakes/fake-extension-transport.js';
import { InMemoryGitHub } from './fakes/in-memory-github.js';

const exec = promisify(execFile);

async function git(root, ...args) {
  return exec('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args], { cwd: root });
}

/** 建一个已提交基线文件的临时仓库，后续用例在它的基础上制造暂存变化 */
async function makeRepo(files) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'github-sync-staged-'));
  await git(root, 'init', '-q');
  for (const [name, content] of Object.entries(files || {})) {
    await fs.writeFile(path.join(root, name), content);
  }
  await git(root, 'add', '-A');
  await git(root, 'commit', '-q', '-m', 'baseline');
  return root;
}

function createHandler({ link, cwd, runGitFetch }) {
  return createMcpHandler({
    tools: [syncStagedTool],
    context: { link, cwd, runGitFetch, remoteCall: createRemoteCall({ sleep: async () => {} }) },
  });
}

function callStaged(handler, args) {
  return handler.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'sync_staged', arguments: args },
  });
}

function parseResult(result) {
  return JSON.parse(result.content[0].text);
}

function trackGitFetch({ fail = false } = {}) {
  const calls = [];
  return {
    calls,
    runGitFetch: async (cwd) => {
      calls.push(cwd);
      if (fail) throw new Error('fetch failed');
    },
  };
}

test('暂存新增文件后一次调用写入远端并只 fetch 一次', async () => {
  const root = await makeRepo({ 'keep.txt': 'keep\n' });
  await fs.writeFile(path.join(root, 'new.txt'), 'hello\n');
  await git(root, 'add', 'new.txt');

  const github = new InMemoryGitHub();
  const link = new FakeExtensionTransport({ github });
  const gitFetch = trackGitFetch();
  const handler = createHandler({ link, cwd: root, runGitFetch: gitFetch.runGitFetch });

  const response = await callStaged(handler, { owner: 'o', repo: 'r', message: 'feat: 新增 new.txt' });
  const data = parseResult(response.result);

  assert.equal(data.status, 'success');
  assert.equal(data.commitSha, 'commit-1');
  assert.deepEqual(data.gitFetch, { ok: true });
  assert.deepEqual(
    data.results.map((item) => [item.path, item.status]),
    [['new.txt', 'success']]
  );
  assert.equal(github.shaOf('new.txt'), gitBlobSha(Buffer.from('hello\n')));
  assert.deepEqual(gitFetch.calls, [root]);

  const syncCall = link.calls.find((item) => item.op === 'sync_files');
  assert.deepEqual(
    syncCall.payload.files.map((item) => item.path),
    ['new.txt']
  );
  assert.equal(syncCall.payload.message, 'feat: 新增 new.txt');
  assert.equal(syncCall.payload.branch, data.branch);
});

test('同步内容取自索引区，未暂存的工作区改动不会进入远端', async () => {
  const root = await makeRepo({ 'a.txt': 'v1\n' });
  await fs.writeFile(path.join(root, 'a.txt'), 'v2 staged\n');
  await git(root, 'add', 'a.txt');
  await fs.writeFile(path.join(root, 'a.txt'), 'v3 worktree\n');

  const github = new InMemoryGitHub().setRemoteSha('a.txt', gitBlobSha(Buffer.from('v1\n')));
  const link = new FakeExtensionTransport({ github });
  const gitFetch = trackGitFetch();
  const handler = createHandler({ link, cwd: root, runGitFetch: gitFetch.runGitFetch });

  const response = await callStaged(handler, { owner: 'o', repo: 'r', message: 'fix: 更新 a.txt' });
  const data = parseResult(response.result);

  assert.equal(data.status, 'success');
  assert.equal(github.shaOf('a.txt'), gitBlobSha(Buffer.from('v2 staged\n')));
  assert.equal(data.results[0].localSha, gitBlobSha(Buffer.from('v2 staged\n')));
});

test('暂存删除的客户端文件在远端以 tree sha:null 删除', async () => {
  const root = await makeRepo({ 'gone.txt': 'bye\n', 'keep.txt': 'keep\n' });
  await git(root, 'rm', 'gone.txt');

  const github = new InMemoryGitHub().setRemoteSha('gone.txt', gitBlobSha(Buffer.from('bye\n')));
  const link = new FakeExtensionTransport({ github });
  const gitFetch = trackGitFetch();
  const handler = createHandler({ link, cwd: root, runGitFetch: gitFetch.runGitFetch });

  const response = await callStaged(handler, { owner: 'o', repo: 'r', message: 'chore: 删除 gone.txt' });
  const data = parseResult(response.result);

  assert.equal(data.status, 'success');
  assert.deepEqual(data.results, [{ path: 'gone.txt', status: 'success', deleted: true, commitSha: 'commit-1' }]);
  assert.equal(github.shaOf('gone.txt'), null);

  const blobPosts = github.requests.filter((item) => item.path.endsWith('/git/blobs'));
  assert.equal(blobPosts.length, 0);
  const treeRequest = github.requests.find((item) => item.path.endsWith('/git/trees'));
  assert.deepEqual(treeRequest.body.tree, [{ path: 'gone.txt', mode: '100644', type: 'blob', sha: null }]);
  assert.equal(github.commitCount, 1);
});

test('远端已不存在的删除项不写入，按已一致返回', async () => {
  const root = await makeRepo({ 'gone.txt': 'bye\n' });
  await git(root, 'rm', 'gone.txt');

  const github = new InMemoryGitHub();
  const link = new FakeExtensionTransport({ github });
  const gitFetch = trackGitFetch();
  const handler = createHandler({ link, cwd: root, runGitFetch: gitFetch.runGitFetch });

  const response = await callStaged(handler, { owner: 'o', repo: 'r', message: 'chore: 删除 gone.txt' });
  const data = parseResult(response.result);

  assert.equal(data.status, 'empty');
  assert.equal(github.commitCount, 0);
  assert.deepEqual(gitFetch.calls, []);
  assert.deepEqual(link.calls.map((item) => item.op), ['check_status']);
});

test('暂存重命名展开为删除旧路径加写入新路径', async () => {
  const root = await makeRepo({ 'old.txt': 'same content\n' });
  await git(root, 'mv', 'old.txt', 'new.txt');

  const github = new InMemoryGitHub().setRemoteSha('old.txt', gitBlobSha(Buffer.from('same content\n')));
  const link = new FakeExtensionTransport({ github });
  const gitFetch = trackGitFetch();
  const handler = createHandler({ link, cwd: root, runGitFetch: gitFetch.runGitFetch });

  const response = await callStaged(handler, { owner: 'o', repo: 'r', message: 'refactor: 重命名 old.txt' });
  const data = parseResult(response.result);

  assert.equal(data.status, 'success');
  const syncCall = link.calls.find((item) => item.op === 'sync_files');
  assert.deepEqual(
    syncCall.payload.files.map((item) => [item.path, item.deleted === true]),
    [
      ['old.txt', true],
      ['new.txt', false],
    ]
  );
  assert.equal(github.shaOf('old.txt'), null);
  assert.equal(github.shaOf('new.txt'), gitBlobSha(Buffer.from('same content\n')));
  assert.equal(github.commitCount, 1);
});

test('新增、修改与删除混合时只产生一个提交', async () => {
  const root = await makeRepo({ 'mod.txt': 'v1\n', 'del.txt': 'bye\n' });
  await fs.writeFile(path.join(root, 'mod.txt'), 'v2\n');
  await fs.writeFile(path.join(root, 'add.txt'), 'new\n');
  await git(root, 'rm', '-q', 'del.txt');
  await git(root, 'add', 'mod.txt', 'add.txt');

  const github = new InMemoryGitHub()
    .setRemoteSha('mod.txt', gitBlobSha(Buffer.from('v1\n')))
    .setRemoteSha('del.txt', gitBlobSha(Buffer.from('bye\n')));
  const link = new FakeExtensionTransport({ github });
  const gitFetch = trackGitFetch();
  const handler = createHandler({ link, cwd: root, runGitFetch: gitFetch.runGitFetch });

  const response = await callStaged(handler, { owner: 'o', repo: 'r', message: 'feat: 混合变更' });
  const data = parseResult(response.result);

  assert.equal(data.status, 'success');
  assert.equal(data.results.length, 3);
  assert.equal(github.commitCount, 1);
  assert.equal(github.requests.filter((item) => item.method === 'PATCH').length, 1);
  assert.equal(gitFetch.calls.length, 1);
});

test('暂存区为空时返回 empty，不调用扩展也不 fetch', async () => {
  const root = await makeRepo({ 'a.txt': 'a\n' });
  const github = new InMemoryGitHub();
  const link = new FakeExtensionTransport({ github });
  const gitFetch = trackGitFetch();
  const handler = createHandler({ link, cwd: root, runGitFetch: gitFetch.runGitFetch });

  const response = await callStaged(handler, { owner: 'o', repo: 'r', message: 'noop' });
  const data = parseResult(response.result);

  assert.equal(data.status, 'empty');
  assert.deepEqual(data.results, []);
  assert.deepEqual(link.calls, []);
  assert.deepEqual(gitFetch.calls, []);
});

test('暂存二进制文件时整批拒绝且不写入', async () => {
  const root = await makeRepo({ 'ok.txt': 'ok\n' });
  await fs.writeFile(path.join(root, 'blob.bin'), Buffer.from([0x61, 0x00, 0x62]));
  await fs.writeFile(path.join(root, 'ok.txt'), 'changed\n');
  await git(root, 'add', '-A');

  const github = new InMemoryGitHub();
  const link = new FakeExtensionTransport({ github });
  const gitFetch = trackGitFetch();
  const handler = createHandler({ link, cwd: root, runGitFetch: gitFetch.runGitFetch });

  const response = await callStaged(handler, { owner: 'o', repo: 'r', message: 'try' });
  const data = parseResult(response.result);

  assert.equal(data.status, 'rejected');
  const byPath = Object.fromEntries(data.results.map((item) => [item.path, item]));
  assert.equal(byPath['blob.bin'].status, 'rejected');
  assert.equal(byPath['blob.bin'].reason, 'binary_not_supported');
  assert.equal(byPath['ok.txt'].status, 'skipped');
  assert.equal(github.commitCount, 0);
  assert.deepEqual(gitFetch.calls, []);
});

test('暂存文件超过 1MB 时整批拒绝', async () => {
  const root = await makeRepo({ 'keep.txt': 'keep\n' });
  await fs.writeFile(path.join(root, 'big.txt'), 'a'.repeat(1024 * 1024 + 1));
  await git(root, 'add', 'big.txt');

  const github = new InMemoryGitHub();
  const link = new FakeExtensionTransport({ github });
  const gitFetch = trackGitFetch();
  const handler = createHandler({ link, cwd: root, runGitFetch: gitFetch.runGitFetch });

  const response = await callStaged(handler, { owner: 'o', repo: 'r', message: 'try' });
  const data = parseResult(response.result);

  assert.equal(data.status, 'rejected');
  assert.equal(data.results[0].path, 'big.txt');
  assert.equal(data.results[0].reason, 'file_too_large');
  assert.equal(github.commitCount, 0);
});

test('检查后远端变化时返回冲突且不写入、不 fetch', async () => {
  const root = await makeRepo({ 'a.txt': 'v1\n' });
  await fs.writeFile(path.join(root, 'a.txt'), 'v2\n');
  await git(root, 'add', 'a.txt');

  const github = new InMemoryGitHub().setRemoteSha('a.txt', gitBlobSha(Buffer.from('v1\n')));
  const link = new FakeExtensionTransport({
    github,
    beforeRequest: (op) => {
      if (op === 'sync_files') github.setRemoteSha('a.txt', 'changed-after-check');
    },
  });
  const gitFetch = trackGitFetch();
  const handler = createHandler({ link, cwd: root, runGitFetch: gitFetch.runGitFetch });

  const response = await callStaged(handler, { owner: 'o', repo: 'r', message: 'fix: 冲突' });
  const data = parseResult(response.result);

  assert.equal(data.status, 'conflict');
  assert.equal(data.results[0].status, 'conflict');
  assert.equal(data.results[0].remoteSha, 'changed-after-check');
  assert.equal(github.commitCount, 0);
  assert.deepEqual(gitFetch.calls, []);
});

test('git fetch 失败时仍返回写入成功并记录失败原因', async () => {
  const root = await makeRepo({ 'keep.txt': 'keep\n' });
  await fs.writeFile(path.join(root, 'new.txt'), 'hello\n');
  await git(root, 'add', 'new.txt');

  const github = new InMemoryGitHub();
  const link = new FakeExtensionTransport({ github });
  const gitFetch = trackGitFetch({ fail: true });
  const handler = createHandler({ link, cwd: root, runGitFetch: gitFetch.runGitFetch });

  const response = await callStaged(handler, { owner: 'o', repo: 'r', message: 'feat: 新增' });
  const data = parseResult(response.result);

  assert.equal(data.status, 'success');
  assert.equal(data.gitFetch.ok, false);
  assert.match(data.gitFetch.message, /fetch failed/);
  assert.equal(github.commitCount, 1);
});

test('显式传入 branch 时写入该分支', async () => {
  const root = await makeRepo({ 'keep.txt': 'keep\n' });
  await fs.writeFile(path.join(root, 'new.txt'), 'hello\n');
  await git(root, 'add', 'new.txt');

  const github = new InMemoryGitHub();
  const link = new FakeExtensionTransport({ github });
  const gitFetch = trackGitFetch();
  const handler = createHandler({ link, cwd: root, runGitFetch: gitFetch.runGitFetch });

  const response = await callStaged(handler, { owner: 'o', repo: 'r', branch: 'dev', message: 'feat: 新增' });
  const data = parseResult(response.result);

  assert.equal(data.branch, 'dev');
  assert.match(github.requests[0].path, /\/git\/ref\/heads\/dev$/);
});

test('扩展未连接时立即返回 extension_not_connected', async () => {
  const root = await makeRepo({ 'keep.txt': 'keep\n' });
  await fs.writeFile(path.join(root, 'new.txt'), 'hello\n');
  await git(root, 'add', 'new.txt');

  const link = new FakeExtensionTransport({ connected: false });
  const gitFetch = trackGitFetch();
  const handler = createHandler({ link, cwd: root, runGitFetch: gitFetch.runGitFetch });

  const response = await callStaged(handler, { owner: 'o', repo: 'r', message: 'feat' });

  assert.equal(response.result.isError, true);
  assert.equal(parseResult(response.result).error.code, 'extension_not_connected');
  assert.deepEqual(gitFetch.calls, []);
});
