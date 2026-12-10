import path from 'node:path';
import { AppError } from '../errors.js';
import { readLocalFile } from '../local-blob.js';
import { toolSuccess } from '../mcp-result.js';
import { requireText } from '../validate.js';

const READ_ERROR_CODES = {
  ENOENT: 'local_file_missing',
  EISDIR: 'local_unreadable',
  EPERM: 'local_unreadable',
  EACCES: 'local_unreadable',
  ENOTDIR: 'local_unreadable',
  ELOOP: 'local_unreadable',
  ENAMETOOLONG: 'local_unreadable',
};

const MAX_FILE_BYTES = 1024 * 1024;

const REJECTION_MESSAGES = {
  delete_not_supported: '不支持删除文件：该工具只负责写入，删除请在仓库里手动处理',
  rename_not_supported: '不支持重命名文件：请按新路径写入，并手动处理旧路径',
  binary_not_supported: '文件包含 NUL 字节，按二进制处理，拒绝同步',
  file_too_large: '文件超过 1MB，拒绝同步',
};

function requireFiles(value) {
  if (!Array.isArray(value) || value.length === 0) {
    throw new AppError('invalid_arguments', '参数 files 必须是非空数组');
  }

  const seen = new Set();
  return value.map((item, index) => {
    if (!item || typeof item !== 'object') {
      throw new AppError('invalid_arguments', 'files[' + index + '] 必须是对象');
    }
    const filePath = requireText(item.path, 'files[' + index + '].path');
    if (seen.has(filePath)) {
      throw new AppError('invalid_arguments', 'files 中存在重复路径：' + filePath);
    }
    seen.add(filePath);

    const expectedSha =
      typeof item.expectedSha === 'string' && item.expectedSha.trim() ? item.expectedSha.trim() : null;
    return {
      path: filePath,
      expectedSha,
      deleted: item.deleted === true,
      renameTo: typeof item.renameTo === 'string' && item.renameTo.trim() ? item.renameTo.trim() : null,
    };
  });
}

/** 本地校验未通过（二进制、超限、删除/重命名）或读取失败时，整批不写入并逐文件给原因 */
export function blockedResult({ owner, repo, branch, files, rejections, readErrors }) {
  const hasRejection = rejections.size > 0;
  const hasReadError = readErrors.size > 0;
  let message = '有本地文件无法读取，整批未写入';
  if (hasRejection) {
    message = hasReadError ? '有文件不满足同步条件或无法读取，整批未写入' : '有文件不满足同步条件，整批未写入';
  }

  return toolSuccess({
    status: hasRejection ? 'rejected' : 'error',
    owner,
    repo,
    branch,
    message: message,
    results: files.map((file) => {
      if (rejections.has(file.path)) {
        const reason = rejections.get(file.path);
        return { path: file.path, status: 'rejected', reason, message: REJECTION_MESSAGES[reason] };
      }
      if (readErrors.has(file.path)) {
        return { path: file.path, status: 'error', reason: readErrors.get(file.path) };
      }
      return {
        path: file.path,
        status: 'skipped',
        reason: hasRejection ? 'batch_rejected' : 'batch_error',
      };
    }),
  });
}

/** 冲突时逐文件返回：冲突文件给双方 sha，其余标记为因整批冲突而跳过 */
export function conflictResult({ owner, repo, branch, message, files, conflictPaths, localShaOf, remoteShaOf, expectedShaOf }) {
  return toolSuccess({
    status: 'conflict',
    owner,
    repo,
    branch,
    message,
    results: files.map((file) =>
      conflictPaths.has(file.path)
        ? {
            path: file.path,
            status: 'conflict',
            localSha: localShaOf(file.path),
            remoteSha: remoteShaOf(file.path),
            expectedSha: expectedShaOf(file),
          }
        : {
            path: file.path,
            status: 'skipped',
            reason: 'batch_conflict',
            localSha: localShaOf(file.path),
            remoteSha: remoteShaOf(file.path),
          }
    ),
  });
}

export const syncFilesTool = {
  name: 'sync_files',
  description:
    '把本地文件批量写入远端仓库指定分支：远端不存在则创建，存在则覆盖。同步前先做本地校验：含 NUL 字节按二进制拒绝、单文件超过 1MB 拒绝、删除与重命名语义不支持。任一文件被拒绝、冲突（提供了 expectedSha 且与远端当前 sha 不一致）或无法读取时，整批都不写入，结果按文件列出状态与原因。写入成功时只产生一个远端提交，返回提交 sha，并执行一次 git fetch（不改动工作区与当前分支）。',
  inputSchema: {
    type: 'object',
    properties: {
      owner: { type: 'string', description: '仓库所属账号或组织' },
      repo: { type: 'string', description: '仓库名' },
      branch: { type: 'string', description: '分支名，默认 main' },
      message: { type: 'string', description: '远端提交信息' },
      files: {
        type: 'array',
        description: '要同步的文件列表',
        items: {
          type: 'object',
          properties: {
            path: { type: 'string', description: '仓库内的相对路径' },
            expectedSha: { type: 'string', description: '预期的远端文件 sha；省略则不阻断写入' },
            deleted: { type: 'boolean', description: '请求删除该文件：不支持，会被拒绝' },
            renameTo: { type: 'string', description: '请求重命名该文件：不支持，会被拒绝' },
          },
          required: ['path'],
          additionalProperties: false,
        },
      },
    },
    required: ['owner', 'repo', 'message', 'files'],
    additionalProperties: false,
  },

  async run(args, { link, cwd, remoteCall, runGitFetch }) {
    const owner = requireText(args.owner, 'owner');
    const repo = requireText(args.repo, 'repo');
    const branch = typeof args.branch === 'string' && args.branch.trim() ? args.branch.trim() : 'main';
    // 只校验非空，提交信息按调用方原文写入，不裁剪空白
    requireText(args.message, 'message');
    const message = args.message;
    const files = requireFiles(args.files);

    const locals = new Map();
    const readErrors = new Map();
    const rejections = new Map();

    for (const file of files) {
      if (file.deleted) {
        rejections.set(file.path, 'delete_not_supported');
        continue;
      }
      if (file.renameTo) {
        rejections.set(file.path, 'rename_not_supported');
        continue;
      }

      try {
        const local = await readLocalFile(path.join(cwd, file.path), { maxBytes: MAX_FILE_BYTES });
        if (local.tooLarge) {
          rejections.set(file.path, 'file_too_large');
          continue;
        }
        if (local.binary) {
          rejections.set(file.path, 'binary_not_supported');
          continue;
        }
        locals.set(file.path, local);
      } catch (err) {
        const reason = READ_ERROR_CODES[err.code];
        if (!reason) throw err;
        readErrors.set(file.path, reason);
      }
    }

    if (rejections.size > 0 || readErrors.size > 0) {
      return blockedResult({ owner, repo, branch, files, rejections, readErrors });
    }

    const remote = await remoteCall(link, 'check_status', {
      owner,
      repo,
      branch,
      paths: files.map((file) => file.path),
    });
    const remoteShas = new Map((remote.results || []).map((item) => [item.path, item.sha ?? null]));
    const remoteShaOf = (filePath) => (remoteShas.has(filePath) ? remoteShas.get(filePath) : null);
    const localShaOf = (filePath) => locals.get(filePath).sha;

    const conflictPaths = new Set(
      files
        .filter((file) => file.expectedSha !== null && file.expectedSha !== remoteShaOf(file.path))
        .map((file) => file.path)
    );

    if (conflictPaths.size > 0) {
      return conflictResult({
        owner,
        repo,
        branch,
        message: '存在冲突，整批未写入',
        files,
        conflictPaths,
        localShaOf,
        remoteShaOf,
        expectedShaOf: (file) => file.expectedSha,
      });
    }

    const written = await remoteCall(link, 'sync_files', {
      owner,
      repo,
      branch,
      message,
      files: files.map((file) => ({
        path: file.path,
        contentBase64: locals.get(file.path).contentBase64,
        baseSha: remoteShaOf(file.path),
      })),
    });

    // 扩展在写入前复核 baseSha，若期间远端变化会返回冲突而不是提交
    if (written.status === 'conflict') {
      const racedShas = new Map((written.conflicts || []).map((item) => [item.path, item.remoteSha ?? null]));
      return conflictResult({
        owner,
        repo,
        branch,
        message: '远端文件在写入前已发生变化，整批未写入',
        files,
        conflictPaths: new Set(racedShas.keys()),
        localShaOf,
        remoteShaOf: (filePath) => (racedShas.has(filePath) ? racedShas.get(filePath) : remoteShaOf(filePath)),
        expectedShaOf: (file) => remoteShaOf(file.path),
      });
    }

    const gitFetch = await recordGitFetch(runGitFetch, cwd);
    const blobShas = new Map((written.results || []).map((item) => [item.path, item.blobSha]));

    return toolSuccess({
      status: 'success',
      owner,
      repo,
      branch,
      commitSha: written.commitSha,
      results: files.map((file) => ({
        path: file.path,
        status: 'success',
        localSha: localShaOf(file.path),
        remoteSha: blobShas.get(file.path) ?? localShaOf(file.path),
        commitSha: written.commitSha,
      })),
      gitFetch,
    });
  },
};

/** git fetch 失败不影响「提交已写入」的事实，因此作为结果字段返回而不是工具错误 */
export async function recordGitFetch(runGitFetch, cwd) {
  try {
    await runGitFetch(cwd);
    return { ok: true };
  } catch (err) {
    return { ok: false, message: err.message || String(err) };
  }
}
