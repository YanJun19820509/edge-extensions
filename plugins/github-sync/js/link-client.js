// 与本地 MCP 进程的 WebSocket 连接：配对、重连、请求路由
const MAX_BACKOFF_MS = 30000;
// MV3 保活：配对后每 20 秒发一条数据帧，Chrome 116+ 据此重置 service worker 的 30 秒空闲计时
const KEEPALIVE_MS = 20000;

export class LinkClient {
  constructor({ url, pairToken, onStatus, onRequest }) {
    this.url = url;
    this.pairToken = pairToken;
    this.onStatus = onStatus;
    this.onRequest = onRequest;
    this.socket = null;
    this.attempt = 0;
    this.reconnectTimer = null;
    this.rejected = false;
    this.paired = false;
    this.keepAliveTimer = null;
  }

  /** 供页面探活：是否已完成配对，以及底层 socket 的 readyState */
  get status() {
    return {
      connected: this.paired,
      readyState: this.socket ? this.socket.readyState : null,
    };
  }

  /** 手动重连时调用 */
  async reconnect() {
    this.clearReconnectTimer();
    this.attempt = 0;
    this.rejected = false;
    this.closeSocket();
    await this.connect();
  }

  async connect() {
    if (this.socket) return;

    this.onStatus({ state: 'connecting', detail: '正在连接本地 MCP 进程…' });

    let socket;
    try {
      socket = new WebSocket(this.url);
    } catch (err) {
      this.scheduleReconnect('无法创建连接：' + err.message);
      return;
    }
    this.socket = socket;

    socket.addEventListener('open', () => {
      socket.send(JSON.stringify({ type: 'pair', token: this.pairToken }));
    });

    socket.addEventListener('message', (event) => this.handleMessage(event.data));

    socket.addEventListener('close', () => {
      const isCurrent = this.socket === socket;
      if (isCurrent) {
        this.socket = null;
        this.paired = false;
        this.stopKeepAlive();
      }
      if (isCurrent && !this.rejected) this.scheduleReconnect('本地 MCP 进程未连接');
    });

    socket.addEventListener('error', () => {
      // 交给 close 事件统一处理重连
    });
  }

  handleMessage(raw) {
    let message;
    try {
      message = JSON.parse(raw);
    } catch (err) {
      return;
    }

    if (message.type === 'paired') {
      this.attempt = 0;
      this.paired = true;
      this.startKeepAlive();
      this.onStatus({ state: 'connected', detail: '已与本地 MCP 进程配对' });
      return;
    }

    if (message.type === 'pair_error') {
      this.rejected = true;
      this.onStatus({ state: 'pair_rejected', detail: message.message || '配对失败' });
      this.closeSocket();
      return;
    }

    if (typeof message.id === 'number') {
      this.handleRequest(message);
    }
  }

  async handleRequest(message) {
    let reply;
    try {
      const result = await this.onRequest(message.op, message.payload || {});
      reply = { id: message.id, result: result };
    } catch (err) {
      reply = {
        id: message.id,
        error: {
          code: err.code || 'extension_error',
          message: err.message || String(err),
          status: err.status,
          githubMessage: err.githubMessage,
          network: err.network === true,
          rateLimited: err.rateLimited === true,
          stage: err.stage,
        },
      };
    }
    this.send(reply);
  }

  send(message) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify(message));
    return true;
  }

  closeSocket() {
    if (!this.socket) return;
    const socket = this.socket;
    this.socket = null;
    this.paired = false;
    this.stopKeepAlive();
    socket.close();
  }

  // 定时发送数据帧属于 WebSocket 活动，能重置 service worker 空闲计时；协议级 ping 不产生 JS 事件，起不到保活作用
  startKeepAlive() {
    this.stopKeepAlive();
    this.keepAliveTimer = setInterval(() => {
      this.send({ type: 'heartbeat' });
      // 同时刷新连接快照的时间戳，页面据此判断状态是否已过期
      this.onStatus({ state: 'connected', detail: '已与本地 MCP 进程配对' });
    }, KEEPALIVE_MS);
  }

  stopKeepAlive() {
    if (!this.keepAliveTimer) return;
    clearInterval(this.keepAliveTimer);
    this.keepAliveTimer = null;
  }

  scheduleReconnect(detail) {
    if (this.reconnectTimer) return;
    this.attempt += 1;
    const delay = Math.min(1000 * Math.pow(2, this.attempt - 1), MAX_BACKOFF_MS);
    this.onStatus({
      state: 'offline',
      detail: detail + '，' + Math.round(delay / 1000) + ' 秒后重试',
    });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  clearReconnectTimer() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}
