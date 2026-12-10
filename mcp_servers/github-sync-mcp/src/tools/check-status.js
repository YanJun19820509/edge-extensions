import path from 'node:path';
import { AppError } from '../errors.js';
import { readLocalBlob } from '../local-blob.js';
import { toolSuccess } from '../mcp-result.js';
import { requireText } from '../validate.js';

function requirePaths(value) {
  if (!Array.isArray(value) || value.length === 0) {
    throw new AppError('invalid_arguments', '参数 paths 必须是非空数组');
  }
  return value.map((item) => requireText(item, 'paths[]'));
}

export const checkStatusTool = {
  name: 'check_status',
  description:
    '比较本地文件与远端仓库同路径文件的 git blob sha。返回每个路径的 localSha、remoteSha、inSync（本地与远端内容一致）与 remoteAhead（远端存在且与本地内容不同）。远端查询由扩展发起，需要扩展已配对连接。',
  inputSchema: {
    type: 'object',
    properties: {
      owner: { type: 'string', description: '仓库所属账号或组织' },
      repo: { type: 'string', description: '仓库名' },
      branch: { type: 'string', description: '分支名，默认 main' },
      paths: {
        type: 'array',
        items: { type: 'string' },
        description: '仓库内的相对路径列表',
      },
    },
    required: ['owner', 'repo', 'paths'],
    additionalProperties: false,
  },

  async run(args, { link, cwd, remoteCall }) {
    const owner = requireText(args.owner, 'owner');
    const repo = requireText(args.repo, 'repo');
    const branch = typeof args.branch === 'string' && args.branch.trim() ? args.branch.trim() : 'main';
    const paths = requirePaths(args.paths);

    const localShas = new Map();
    for (const filePath of paths) {
      const { sha } = await readLocalBlob(path.join(cwd, filePath));
      localShas.set(filePath, sha);
    }

    const remote = await remoteCall(link, 'check_status', { owner, repo, branch, paths });
    const remoteShas = new Map((remote.results || []).map((item) => [item.path, item.sha ?? null]));

    const results = paths.map((filePath) => {
      const localSha = localShas.get(filePath);
      const remoteSha = remoteShas.has(filePath) ? remoteShas.get(filePath) : null;
      return {
        path: filePath,
        localSha,
        remoteSha,
        inSync: localSha !== null && localSha === remoteSha,
        remoteAhead: remoteSha !== null && remoteSha !== localSha,
      };
    });

    return toolSuccess({ owner, repo, branch, results });
  },
};
