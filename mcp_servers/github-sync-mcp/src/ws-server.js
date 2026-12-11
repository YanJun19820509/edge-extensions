import { WebSocketServer } from 'ws';

const PAIR_TIMEOUT_MS = 5000;
const HEARTBEAT_MS = 20000;

/**
 * 本机 WebSocket 服务端：只监听 127.0.0.1，连接后必须先发配对消息。
 * 非浏览器客户端不带 Origin，允许连接；浏览器来源只接受 chrome-extension://，
 * 挡掉任意网页对本地端口的驱动。配对常量不一致时回 pair_error 再关闭连接。
 */
export async function startWsServer({ port, pairToken, link, host = '127.0.0.1', logger = () => {} }) {
  const wss = new WebSocketServer({ host, port });

  await new Promise((resolve, reject) => {
    wss.once('listening', resolve);
    wss.once('error', reject);
  });

  wss.on('connection', (socket, req) => {
    const origin = req.headers.origin;
    if (origin && !origin.startsWith('chrome-extension://')) {
      logger('拒绝非扩展来源的连接：' + origin);
      socket.close(4004, 'origin not allowed');
      return;
    }

    let paired = false;
    const pairTimer = setTimeout(() => {
      if (!paired) socket.close(4001, 'pair timeout');
    }, PAIR_TIMEOUT_MS);

    socket.on('message', (data) => {
      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch (err) {
        socket.close(4002, 'invalid json');
        return;
      }

      if (!paired) {
        if (msg.type !== 'pair' || msg.token !== pairToken) {
          socket.send(JSON.stringify({ type: 'pair_error', code: 'invalid_token', message: '握手校验未通过' }));
          socket.close(4003, 'invalid token');
          return;
        }
        paired = true;
        clearTimeout(pairTimer);
        link.attach(socket);
        socket.send(JSON.stringify({ type: 'paired' }));
        logger('扩展已完成配对');
        return;
      }

      link.handleResponse(msg);
    });

    socket.on('close', () => {
      clearTimeout(pairTimer);
      if (paired) {
        link.detach(socket);
        logger('扩展连接已断开');
      }
    });

    socket.on('error', (err) => logger('WebSocket 错误：' + err.message));
  });

  // 协议级 ping 只用于探测对端是否存活；浏览器对 pong 的自动应答不产生 JS 事件，
  // 不能重置 MV3 service worker 的空闲计时。真正的保活由扩展每 20 秒发送的 heartbeat 数据帧完成。
  const heartbeat = setInterval(() => {
    for (const socket of wss.clients) {
      if (socket.readyState === 1) socket.ping();
    }
  }, HEARTBEAT_MS);
  heartbeat.unref();

  return {
    wss,
    port: wss.address().port,
    close: () =>
      new Promise((resolve) => {
        clearInterval(heartbeat);
        wss.close(() => resolve());
      }),
  };
}
