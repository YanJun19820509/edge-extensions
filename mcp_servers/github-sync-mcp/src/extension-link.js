import { AppError } from './errors.js';

/**
 * 与扩展之间的请求-响应通道：一次只保留一个已配对连接。
 * 未连接时 request 立即失败，绝不进入等待。
 */
export class ExtensionLink {
  constructor({ timeoutMs = 15000 } = {}) {
    this.timeoutMs = timeoutMs;
    this.client = null;
    this.pending = new Map();
    this.seq = 0;
  }

  get connected() {
    return this.client !== null;
  }

  attach(client) {
    this.detach(this.client);
    this.client = client;
  }

  detach(client) {
    if (!client || this.client !== client) return;
    this.client = null;
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new AppError('extension_disconnected', '扩展连接已断开'));
      this.pending.delete(id);
    }
  }

  request(op, payload) {
    if (!this.client) {
      return Promise.reject(
        new AppError(
          'extension_not_connected',
          '扩展未连接：请确认扩展已安装并填入配对 token，本地 MCP 进程正在运行，且扩展已完成设备授权'
        )
      );
    }

    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new AppError('extension_timeout', '扩展未在 ' + this.timeoutMs + 'ms 内响应 ' + op));
      }, this.timeoutMs);

      this.pending.set(id, { resolve, reject, timer });

      try {
        this.client.send(JSON.stringify({ id, op, payload }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new AppError('extension_send_failed', '向扩展发送请求失败：' + err.message));
      }
    });
  }

  /** 把扩展回传的消息分发到对应的未决请求 */
  handleResponse(msg) {
    if (!msg || typeof msg.id !== 'number') return;
    const entry = this.pending.get(msg.id);
    if (!entry) return;

    this.pending.delete(msg.id);
    clearTimeout(entry.timer);

    if (msg.error) {
      entry.reject(
        new AppError(msg.error.code || 'extension_error', msg.error.message || '扩展处理失败', {
          status: msg.error.status,
          githubMessage: msg.error.githubMessage,
          network: msg.error.network === true,
          rateLimited: msg.error.rateLimited === true,
          stage: msg.error.stage,
        })
      );
      return;
    }
    entry.resolve(msg.result);
  }
}
