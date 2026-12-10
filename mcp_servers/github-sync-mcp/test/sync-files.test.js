import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { gitBlobSha } from '../src/local-blob.js';
import { createMcpHandler } from '../src/mcp.js';
import { createRemoteCall } from '../src/remote-call.js';
import { syncFilesTool } from '../src/tools/sync-files.js';
import { FakeExtensionTransport } from './fakes/fake-extension-transport.js';
import { InMemoryGitHub } from './fakes/in-memory-github.js';

async function makeRepo(files) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'github-sync-files-'));
  for (const [name, content] of Object.entries(files)) {
    await fs.writeFile(path.join(root, name), content);
  }
  return root;
}

function createHandler({ link, cwd, runGitFetch }) {
  return createMcpHandler({
    tools: [syncFilesTool],
    context: { link, cwd, runGitFetch, remoteCall: createRemoteCall({ sleep: async () => {} }) },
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

function trackGitFetch() {
  const calls = [];
  return {
    calls,
    runGitFetch: async (cwd) => {
      calls.push(cwd);
    },
  };
}

test('远端不存在时创建文件，返回提交 sha 并触发一次 git fetch', async () => {
  const root = await makeRepo({ 'new.txt': 'hello\n' });
  const github = new InMemoryGitHub();
  const link = new FakeExtensionTransport({ github });
  const git = trackGitFetch();
  const handler = createHandler({ link, cwd: root, runGitFetch: git.runGitFetch });

  const response = await callSync(handler, {
    owner: 'o',
    repo: 'r',
    message: 'sync: 新增 new.txt',
    files: [{ path: 'new.txt' }],
  });

  const data = parseResult(response.result);
  assert.equal(data.status, 'success');
  assert.equal(data.branch, 'main');
  assert.equal(data.commitSha, 'commit-1');
  assert.deepEqual(data.gitFetch, { ok: true });
  assert.equal(github.shaOf('new.txt'), gitBlobSha(Buffer.from('hello\n')));
  assert.equal(await fs.readFile(path.join(root, 'new.txt'), 'utf8'), 'hello\n');
  assert.deepEqual(git.calls, [root]);

  // ref → 乐观锁复核 → head commit → blob → tree → commit → ref 更新
  assert.deepEqual(
    github.requests.map((item) => item.method),
    ['GET', 'GET', 'GET', 'POST', 'POST', 'POST', 'PATCH']
  );
  assert.match(github.requests[0].path, /\/git\/ref\/heads\/main$/);
  assert.match(github.requests[1].path, /\/contents\/new\.txt$/);
  assert.match(github.requests[2].path, /\/git\/commits\/commit-0$/);
  assert.equal(github.requests[3].body.encoding, 'base64');
  assert.equal(github.requests[4].body.tree[0].path, 'new.txt');
  assert.equal(github.requests[5].body.message, 'sync: 新增 new.txt');
  assert.deepEqual(github.requests[5].body.parents, ['commit-0']);
  assert.equal(github.requests[6].body.force, false);

  assert.deepEqual(
    link.calls.map((item) => item.op),
    ['check_status', 'sync_files']
  );
});

test('远端已有该路径时覆盖并返回新的提交 sha', async () => {
  const root = await makeRepo({ 'a.txt': 'v2\n' });
  const github = new InMemoryGitHub().setRemoteSha('a.txt', gitBlobSha(Buffer.from('v1\n')));
  const link = new FakeExtensionTransport({ github });
  const git = trackGitFetch();
  const handler = createHandler({ link, cwd: root, runGitFetch: git.runGitFetch });

  const response = await callSync(handler, {
    owner: 'o',
    repo: 'r',
    branch: 'dev',
    message: 'sync: 更新 a.txt',
    files: [{ path: 'a.txt' }],
  });

  const data = parseResult(response.result);
  assert.equal(data.status, 'success');
  assert.equal(data.commitSha, 'commit-1');
  assert.equal(github.shaOf('a.txt'), gitBlobSha(Buffer.from('v2\n')));
  assert.match(github.requests[0].path, /\/git\/ref\/heads\/dev$/);
  assert.match(github.requests[6].path, /\/git\/refs\/heads\/dev$/);
  assert.equal(git.calls.length, 1);
});

test('expectedSha 与远端不一致时判定冲突，不写入也不触发 git fetch', async () => {
  const root = await makeRepo({ 'a.txt': 'local\n' });
  const remoteSha = gitBlobSha(Buffer.from('remote\n'));
  const github = new InMemoryGitHub().setRemoteSha('a.txt', remoteSha);
  const link = new FakeExtensionTransport({ github });
  const git = trackGitFetch();
  const handler = createHandler({ link, cwd: root, runGitFetch: git.runGitFetch });

  const response = await callSync(handler, {
    owner: 'o',
    repo: 'r',
    message: 'sync: 冲突',
    files: [{ path: 'a.txt', expectedSha: 'deadbeef' }],
  });

  const data = parseResult(response.result);
  assert.equal(data.status, 'conflict');
  assert.equal(data.results[0].status, 'conflict');
  assert.equal(data.results[0].remoteSha, remoteSha);
  assert.equal(data.results[0].expectedSha, 'deadbeef');
  assert.equal(data.results[0].localSha, gitBlobSha(Buffer.from('local\n')));

  assert.equal(github.commitCount, 0);
  assert.equal(github.requests.length, 0);
  assert.deepEqual(git.calls, []);
  assert.deepEqual(link.calls.map((item) => item.op), ['check_status']);
});

test('未提供 expectedSha 时不阻断写入', async () => {
  const root = await makeRepo({ 'a.txt': 'local\n' });
  const github = new InMemoryGitHub().setRemoteSha('a.txt', gitBlobSha(Buffer.from('remote\n')));
  const link = new FakeExtensionTransport({ github });
  const git = trackGitFetch();
  const handler = createHandler({ link, cwd: root, runGitFetch: git.runGitFetch });

  const response = await callSync(handler, {
    owner: 'o',
    repo: 'r',
    message: 'sync: 覆盖',
    files: [{ path: 'a.txt' }],
  });

  assert.equal(parseResult(response.result).status, 'success');
  assert.equal(github.commitCount, 1);
});

test('多文件一次调用只产生一个提交，新增与覆盖的文件内容都正确', async () => {
  const root = await makeRepo({ 'new.txt': 'brand new\n', 'old.txt': 'v2\n' });
  const oldRemoteSha = gitBlobSha(Buffer.from('v1\n'));
  const github = new InMemoryGitHub().setRemoteSha('old.txt', oldRemoteSha);
  const link = new FakeExtensionTransport({ github });
  const git = trackGitFetch();
  const handler = createHandler({ link, cwd: root, runGitFetch: git.runGitFetch });

  const response = await callSync(handler, {
    owner: 'o',
    repo: 'r',
    message: 'sync: 批量更新',
    files: [{ path: 'new.txt' }, { path: 'old.txt', expectedSha: oldRemoteSha }],
  });

  const data = parseResult(response.result);
  assert.equal(data.status, 'success');
  assert.equal(data.commitSha, 'commit-1');
  assert.equal(data.results.length, 2);
  assert.deepEqual(
    data.results.map((item) => [item.path, item.status, item.commitSha]),
    [
      ['new.txt', 'success', 'commit-1'],
      ['old.txt', 'success', 'commit-1'],
    ]
  );

  // 只产生一个提交、一次 ref 更新、一次 git fetch
  assert.equal(github.commitCount, 1);
  assert.equal(github.requests.filter((item) => item.method === 'PATCH').length, 1);
  assert.equal(git.calls.length, 1);

  // 两个 blob、一个 tree，tree 里两项内容都正确
  const treeRequest = github.requests.find((item) => item.path.endsWith('/git/trees'));
  assert.equal(treeRequest.body.tree.length, 2);
  assert.equal(github.shaOf('new.txt'), gitBlobSha(Buffer.from('brand new\n')));
  assert.equal(github.shaOf('old.txt'), gitBlobSha(Buffer.from('v2\n')));
  assert.equal(
    github.requests.find((item) => item.path.endsWith('/git/commits') && item.method === 'POST').body.message,
    'sync: 批量更新'
  );
});

test('任一文件冲突时整批不写入，并列出所有冲突文件与双方 sha', async () => {
  const root = await makeRepo({ 'ok.txt': 'ok local\n', 'bad.txt': 'bad local\n', 'bad2.txt': 'bad2 local\n' });
  const okRemoteSha = gitBlobSha(Buffer.from('ok remote\n'));
  const badRemoteSha = gitBlobSha(Buffer.from('bad remote\n'));
  const bad2RemoteSha = gitBlobSha(Buffer.from('bad2 remote\n'));
  const github = new InMemoryGitHub()
    .setRemoteSha('ok.txt', okRemoteSha)
    .setRemoteSha('bad.txt', badRemoteSha)
    .setRemoteSha('bad2.txt', bad2RemoteSha);
  const link = new FakeExtensionTransport({ github });
  const git = trackGitFetch();
  const handler = createHandler({ link, cwd: root, runGitFetch: git.runGitFetch });

  const response = await callSync(handler, {
    owner: 'o',
    repo: 'r',
    message: 'sync: 批量冲突',
    files: [
      { path: 'ok.txt', expectedSha: okRemoteSha },
      { path: 'bad.txt', expectedSha: 'stale-sha' },
      { path: 'bad2.txt', expectedSha: 'stale-sha-2' },
    ],
  });

  const data = parseResult(response.result);
  assert.equal(data.status, 'conflict');

  const byPath = Object.fromEntries(data.results.map((item) => [item.path, item]));
  assert.equal(byPath['bad.txt'].status, 'conflict');
  assert.equal(byPath['bad.txt'].remoteSha, badRemoteSha);
  assert.equal(byPath['bad.txt'].expectedSha, 'stale-sha');
  assert.equal(byPath['bad2.txt'].status, 'conflict');
  assert.equal(byPath['bad2.txt'].remoteSha, bad2RemoteSha);
  assert.equal(byPath['ok.txt'].status, 'skipped');
  assert.equal(byPath['ok.txt'].reason, 'batch_conflict');
  assert.equal(byPath['ok.txt'].remoteSha, okRemoteSha);

  // 远端没有新增任何提交，也没有 git fetch
  assert.equal(github.commitCount, 0);
  assert.equal(github.requests.length, 0);
  assert.deepEqual(git.calls, []);
});

test('检查后远端才变化时，扩展复核 baseSha 返回冲突且整批不写入', async () => {
  const root = await makeRepo({ 'a.txt': 'local\n' });
  const baseSha = gitBlobSha(Buffer.from('remote\n'));
  const github = new InMemoryGitHub().setRemoteSha('a.txt', baseSha);
  const link = new FakeExtensionTransport({
    github,
    // 模拟 check_status 之后、写入之前远端被别人改动
    beforeRequest: (op) => {
      if (op === 'sync_files') github.setRemoteSha('a.txt', 'changed-after-check');
    },
  });
  const git = trackGitFetch();
  const handler = createHandler({ link, cwd: root, runGitFetch: git.runGitFetch });

  const response = await callSync(handler, {
    owner: 'o',
    repo: 'r',
    message: 'sync: 竞态',
    files: [{ path: 'a.txt' }],
  });

  const data = parseResult(response.result);
  assert.equal(data.status, 'conflict');
  assert.equal(data.results[0].status, 'conflict');
  assert.equal(data.results[0].expectedSha, baseSha);
  assert.equal(data.results[0].remoteSha, 'changed-after-check');

  assert.equal(github.commitCount, 0);
  assert.deepEqual(git.calls, []);
  // 只发生了读取类请求，没有 blob/tree/commit/ref 写入
  assert.deepEqual(
    github.requests.map((item) => item.method),
    ['GET', 'GET']
  );
});

test('本地文件缺失时整批返回逐文件错误且不写入', async () => {
  const root = await makeRepo({ 'ok.txt': 'ok\n' });
  const github = new InMemoryGitHub();
  const link = new FakeExtensionTransport({ github });
  const git = trackGitFetch();
  const handler = createHandler({ link, cwd: root, runGitFetch: git.runGitFetch });

  const response = await callSync(handler, {
    owner: 'o',
    repo: 'r',
    message: 'sync',
    files: [{ path: 'ok.txt' }, { path: 'missing.txt' }],
  });

  const data = parseResult(response.result);
  assert.equal(data.status, 'error');
  const byPath = Object.fromEntries(data.results.map((item) => [item.path, item]));
  assert.equal(byPath['missing.txt'].status, 'error');
  assert.equal(byPath['missing.txt'].reason, 'local_file_missing');
  assert.equal(byPath['ok.txt'].status, 'skipped');
  assert.equal(byPath['ok.txt'].reason, 'batch_error');

  assert.equal(github.commitCount, 0);
  assert.deepEqual(git.calls, []);
});

test('files 中存在重复路径时返回 invalid_arguments', async () => {
  const root = await makeRepo({ 'a.txt': 'a\n' });
  const github = new InMemoryGitHub();
  const link = new FakeExtensionTransport({ github });
  const git = trackGitFetch();
  const handler = createHandler({ link, cwd: root, runGitFetch: git.runGitFetch });

  const response = await callSync(handler, {
    owner: 'o',
    repo: 'r',
    message: 'sync',
    files: [{ path: 'a.txt' }, { path: 'a.txt' }],
  });

  assert.equal(response.result.isError, true);
  assert.equal(parseResult(response.result).error.code, 'invalid_arguments');
});
