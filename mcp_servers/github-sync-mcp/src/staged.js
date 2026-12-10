import { spawn } from 'node:child_process';
import { AppError } from './errors.js';
import { gitBlobSha } from './local-blob.js';

export const MAX_FILE_BYTES = 1024 * 1024;

/** 执行 git 并把 stdout 收成 Buffer；非零退出统一转成 AppError */
function runGit(cwd, args, { timeoutMs = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = [];
    let stderr = '';

    const timer = setTimeout(() => {
      child.kill();
      reject(new AppError('git_timeout', 'git ' + args[0] + ' 超过 ' + timeoutMs + 'ms 未完成'));
    }, timeoutMs);

    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new AppError('git_unavailable', '无法执行 git：' + err.message));
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve(Buffer.concat(chunks));
        return;
      }
      reject(
        new AppError('git_failed', 'git ' + args[0] + ' 退出码 ' + code + (stderr ? '：' + stderr.trim() : ''))
      );
    });
  });
}

/** 解析 `git diff --cached --name-status -z -M` 的输出，重命名展开为删除旧路径 + 写入新路径 */
function parseNameStatus(raw) {
  const parts = raw.split('\0');
  const files = [];
  let i = 0;

  while (i < parts.length && parts[i]) {
    const status = parts[i++];
    const kind = status[0];

    if (kind === 'R' || kind === 'C') {
      const from = parts[i++];
      const to = parts[i++];
      if (kind === 'R') files.push({ path: from, deleted: true });
      files.push({ path: to, deleted: false });
      continue;
    }

    const filePath = parts[i++];
    if (kind === 'U') {
      throw new AppError('unmerged_index', '暂存区存在未解决的冲突：' + filePath);
    }
    files.push({ path: filePath, deleted: kind === 'D' });
  }

  return files;
}

/**
 * 读取暂存区的完整变更集。
 * 内容一律取自索引区（`git cat-file`），不读工作区，未暂存的编辑不会混入同步内容。
 * 返回 locals（新增/修改文件的 blob sha 与 base64 内容）、rejections（二进制、超限）与 readErrors。
 */
export async function readStagedChanges(cwd) {
  let branch;
  try {
    branch = (await runGit(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])).toString('utf8').trim();
  } catch (err) {
    throw new AppError('not_a_git_repo', '当前目录不是可用的 git 仓库：' + err.message);
  }

  const raw = (await runGit(cwd, ['diff', '--cached', '--name-status', '-z', '-M'])).toString('utf8');
  const files = parseNameStatus(raw);

  const locals = new Map();
  const rejections = new Map();
  const readErrors = new Map();

  for (const file of files) {
    if (file.deleted) continue;

    try {
      const size = Number((await runGit(cwd, ['cat-file', '-s', ':' + file.path], { timeoutMs: 10000 })).toString('utf8').trim());
      if (size > MAX_FILE_BYTES) {
        rejections.set(file.path, 'file_too_large');
        continue;
      }
      const buffer = await runGit(cwd, ['cat-file', 'blob', ':' + file.path], { timeoutMs: 10000 });
      if (buffer.includes(0)) {
        rejections.set(file.path, 'binary_not_supported');
        continue;
      }
      locals.set(file.path, { sha: gitBlobSha(buffer), contentBase64: buffer.toString('base64') });
    } catch (err) {
      if (err.code === 'git_failed' || err.code === 'git_timeout') {
        readErrors.set(file.path, 'local_unreadable');
        continue;
      }
      throw err;
    }
  }

  return { branch, files, locals, rejections, readErrors };
}
