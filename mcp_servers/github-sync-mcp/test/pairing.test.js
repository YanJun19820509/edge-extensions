import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import WebSocket from 'ws';
import { PAIR_TOKEN } from '../src/config.js';
import { ExtensionLink } from '../src/extension-link.js';
import { startWsServer } from '../src/ws-server.js';

function openSocket(url) {
  const socket = new WebSocket(url);
  return new Promise((resolve, reject) => {
    socket.once('open', () => resolve(socket));
    socket.once('error', reject);
  });
}

function nextMessage(socket, predicate) {
  return new Promise((resolve) => {
    const onMessage = (data) => {
      const message = JSON.parse(data.toString());
      if (predicate(message)) {
        socket.off('message', onMessage);
        resolve(message);
      }
    };
    socket.on('message', onMessage);
  });
}

test('扩展侧握手常量与本地进程保持一致', async () => {
  const backgroundPath = new URL('../../../plugins/github-sync/background.js', import.meta.url);
  const source = await readFile(backgroundPath, 'utf8');
  const match = source.match(/const PAIR_TOKEN = '([^']+)'/);
  assert.equal(match && match[1], PAIR_TOKEN);
});

test('握手常量不一致时连接被拒绝并给出可读错误', async () => {
  const link = new ExtensionLink();
  const server = await startWsServer({ port: 0, pairToken: 'right-token', link });
  const socket = await openSocket('ws://127.0.0.1:' + server.port);

  const reply = nextMessage(socket, (message) => message.type === 'pair_error');
  socket.send(JSON.stringify({ type: 'pair', token: 'wrong-token' }));

  const message = await reply;
  assert.equal(message.code, 'invalid_token');
  assert.match(message.message, /握手校验/);

  await new Promise((resolve) => socket.once('close', resolve));
  assert.equal(link.connected, false);
  await server.close();
});

test('非扩展来源（网页 Origin）的连接被拒绝', async () => {
  const link = new ExtensionLink();
  const server = await startWsServer({ port: 0, pairToken: 'pair-token', link });

  const socket = new WebSocket('ws://127.0.0.1:' + server.port, {
    headers: { Origin: 'https://evil.example' },
  });
  const closed = new Promise((resolve) => socket.once('close', (code) => resolve(code)));
  await new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });

  assert.equal(await closed, 4004);
  assert.equal(link.connected, false);
  await server.close();
});

test('握手通过后可以完成一次请求-响应', async () => {
  const link = new ExtensionLink();
  const server = await startWsServer({ port: 0, pairToken: 'pair-token', link });
  const socket = await openSocket('ws://127.0.0.1:' + server.port);

  const paired = nextMessage(socket, (message) => message.type === 'paired');
  socket.send(JSON.stringify({ type: 'pair', token: 'pair-token' }));
  await paired;
  assert.equal(link.connected, true);

  socket.on('message', (data) => {
    const message = JSON.parse(data.toString());
    if (typeof message.id !== 'number') return;
    socket.send(
      JSON.stringify({
        id: message.id,
        result: { results: message.payload.paths.map((path) => ({ path, sha: 'remote-sha' })) },
      })
    );
  });

  const result = await link.request('check_status', { owner: 'o', repo: 'r', branch: 'main', paths: ['a.txt'] });
  assert.deepEqual(result.results, [{ path: 'a.txt', sha: 'remote-sha' }]);

  socket.close();
  await server.close();
});

test('没有扩展连接时请求立即失败', async () => {
  const link = new ExtensionLink();
  const startedAt = Date.now();

  await assert.rejects(
    link.request('check_status', {}),
    (err) => err.code === 'extension_not_connected'
  );
  assert.ok(Date.now() - startedAt < 100);
});
