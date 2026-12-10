import { AppError } from '../errors.js';
import { toolSuccess } from '../mcp-result.js';
import { readStagedChanges } from '../staged.js';
import { requireText } from '../validate.js';
import { blockedResult, conflictResult, recordGitFetch } from './sync-files.js';

export const syncStagedTool = {
  name: 'sync_staged',
  description:
    '把暂存区（git index）里的全部变化写入远端仓库指定分支：新增与修改按索引内容写入，删除在远端删除，重命名展开为删除旧路径加写入新路径。内容取自索引区，未暂存的编辑不会进入远端。任一文件为二进制、超过 1MB 或无法读取时整批不写入。成功后只执行一次 git fetch，不改动工作区、索引与当前分支。',
  inputSchema: {
    type: 'object',
    properties: {
      owner: { type: 'string', description: '仓库所属账号或组织' },
      repo: { type: 'string', description: '仓库名' },
      branch: { type: 'string', description: '远端分支名，默认取本地当前分支' },
      message: { type: 'string', description: '远端提交信息（由调用方生成）' },
    },
    required: ['owner', 'repo', 'message'],
    additionalProperties: false,
  },

  async run(args, { link, cwd, remoteCall, runGitFetch }) {
    const owner = requireText(args.owner, 'owner');
    const repo = requireText(args.repo, 'repo');
    // 只校验非空，提交信息按调用方原文写入
    requireText(args.message, 'message');
    const message = args.message;
    const branchArg = typeof args.branch === 'string' && args.branch.trim() ? args.branch.trim() : null;

    const staged = await readStagedChanges(cwd);
    const branch = branchArg || staged.branch;
    if (!branch || branch === 'HEAD') {
      throw new AppError('invalid_arguments', '当前处于游离 HEAD，无法确定分支，请显式传入 branch');
    }

    const files = staged.files;
    if (files.length === 0) {
      return toolSuccess({ status: 'empty', owner, repo, branch, message: '暂存区没有可同步的变化', results: [] });
    }

    if (staged.rejections.size > 0 || staged.readErrors.size > 0) {
      return blockedResult({
        owner,
        repo,
        branch,
        files,
        rejections: staged.rejections,
        readErrors: staged.readErrors,
      });
    }

    const remote = await remoteCall(link, 'check_status', {
      owner,
      repo,
      branch,
      paths: files.map((file) => file.path),
    });
    const remoteShas = new Map((remote.results || []).map((item) => [item.path, item.sha ?? null]));
    const remoteShaOf = (filePath) => (remoteShas.has(filePath) ? remoteShas.get(filePath) : null);

    // 远端已不存在的删除项没有写入动作，但仍作为「已一致」计入逐文件结果
    const alreadyAbsent = new Set();
    const payloadFiles = [];
    for (const file of files) {
      const baseSha = remoteShaOf(file.path);
      if (file.deleted) {
        if (baseSha === null) {
          alreadyAbsent.add(file.path);
          continue;
        }
        payloadFiles.push({ path: file.path, deleted: true, baseSha });
        continue;
      }
      payloadFiles.push({
        path: file.path,
        contentBase64: staged.locals.get(file.path).contentBase64,
        baseSha,
      });
    }

    if (payloadFiles.length === 0) {
      return toolSuccess({
        status: 'empty',
        owner,
        repo,
        branch,
        message: '暂存区的变化在远端已全部一致，无需写入',
        results: files.map((file) => ({ path: file.path, status: 'success', deleted: true, alreadyAbsent: true })),
      });
    }

    const written = await remoteCall(link, 'sync_files', { owner, repo, branch, message, files: payloadFiles });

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
        localShaOf: (filePath) => (staged.locals.has(filePath) ? staged.locals.get(filePath).sha : null),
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
      message: '已写入远端',
      commitSha: written.commitSha,
      results: files.map((file) => {
        if (alreadyAbsent.has(file.path)) {
          return { path: file.path, status: 'success', deleted: true, alreadyAbsent: true };
        }
        if (file.deleted) {
          return { path: file.path, status: 'success', deleted: true, commitSha: written.commitSha };
        }
        return {
          path: file.path,
          status: 'success',
          localSha: staged.locals.get(file.path).sha,
          remoteSha: blobShas.get(file.path) ?? null,
          commitSha: written.commitSha,
        };
      }),
      gitFetch,
    });
  },
};
