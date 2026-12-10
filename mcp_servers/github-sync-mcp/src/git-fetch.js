import { spawn } from 'node:child_process';
import { AppError } from './errors.js';

/**
 * 只执行 git fetch：更新远端跟踪引用，不改动工作区与当前分支。
 * spawn 可注入，测试里替换成假 runner 以断言调用次数与参数。
 */
export function runGitFetch(cwd, { spawnImpl = spawn, timeoutMs = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnImpl('git', ['fetch'], { cwd, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';

    const timer = setTimeout(() => {
      child.kill();
      reject(new AppError('git_fetch_timeout', 'git fetch 超过 ' + timeoutMs + 'ms 未完成'));
    }, timeoutMs);

    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new AppError('git_fetch_failed', '执行 git fetch 失败：' + err.message));
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve();
        return;
      }
      reject(new AppError('git_fetch_failed', 'git fetch 退出码 ' + code + (stderr ? '：' + stderr.trim() : '')));
    });
  });
}
