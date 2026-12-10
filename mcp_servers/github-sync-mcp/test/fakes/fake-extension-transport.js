import { AppError } from '../../src/errors.js';

/**
 * 假扩展传输：替代 WebSocket 与浏览器，按 op 返回内存版 GitHub 的结果。
 * 测试可直接断言 calls，确认工具发出了什么请求。
 */
export class FakeExtensionTransport {
  constructor({ github = null, connected = true, beforeRequest = null, failures = [] } = {}) {
    this.github = github;
    this.connected = connected;
    this.beforeRequest = beforeRequest;
    this.failures = failures;
    this.calls = [];
  }

  request(op, payload) {
    this.calls.push({ op, payload });

    if (this.beforeRequest) this.beforeRequest(op, payload);

    if (!this.connected) {
      return Promise.reject(new AppError('extension_not_connected', '扩展未连接'));
    }

    const next = this.failures[0];
    const matches = next instanceof Error || (next && (next.op === undefined || next.op === op));
    if (next && matches) {
      this.failures.shift();
      return Promise.reject(next instanceof Error ? next : next.error);
    }

    if (op === 'check_status') {
      try {
        return Promise.resolve(this.github.checkStatus(payload));
      } catch (err) {
        return Promise.reject(err);
      }
    }

    if (op === 'sync_files') {
      try {
        return Promise.resolve(this.github.syncFiles(payload));
      } catch (err) {
        return Promise.reject(err);
      }
    }

    return Promise.reject(new AppError('unsupported_op', '不支持的 op：' + op));
  }
}
