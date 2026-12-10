import { classifyExtensionError } from './classify-error.js';
import { AppError } from './errors.js';

const DEFAULT_DELAYS = [500, 1000];
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 带重试的扩展调用：网络层失败与 5xx 最多重试两次，间隔递增。
 * 一旦进入写入阶段（stage === 'write'），不再自动重试，避免重复产生远端提交。
 */
export function createRemoteCall({ delays = DEFAULT_DELAYS, sleep = defaultSleep } = {}) {
  return async function remoteCall(link, op, payload) {
    let attempts = 0;

    for (;;) {
      attempts += 1;
      try {
        return await link.request(op, payload);
      } catch (err) {
        const info = classifyExtensionError(err);
        const canRetry = info.retryable && info.stage !== 'write' && attempts <= delays.length;

        if (!canRetry) {
          throw new AppError(info.code, info.message, {
            status: info.status,
            githubMessage: info.githubMessage,
            suggestion: info.suggestion,
            attempts,
          });
        }

        await sleep(delays[attempts - 1]);
      }
    }
  };
}
