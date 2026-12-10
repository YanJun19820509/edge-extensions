import { gitBlobSha } from '../../src/local-blob.js';

/**
 * 内存版 GitHub：
 * - queries 记录 check_status 的远端查询
 * - requests 记录 sync_files 的 Git Data API 请求序列（方法、路径、关键字段）
 * - 可预设远端 blob sha，可注入失败
 */
export class InMemoryGitHub {
  constructor({ headSha = 'commit-0', headTree = 'tree-0' } = {}) {
    this.files = new Map();
    this.failures = [];
    this.queries = [];
    this.requests = [];
    this.commitCount = 0;
    this.headSha = headSha;
    this.headTree = headTree;
  }

  setRemoteSha(path, sha) {
    this.files.set(path, sha);
    return this;
  }

  shaOf(path) {
    return this.files.has(path) ? this.files.get(path) : null;
  }

  /** 注入一次失败，例如 { code: 'github_forbidden', status: 403, message: '权限不足' } */
  failNext(failure) {
    this.failures.push(failure);
    return this;
  }

  takeFailure() {
    if (this.failures.length === 0) return null;
    const failure = this.failures.shift();
    const err = new Error(failure.message || '远端请求失败');
    err.code = failure.code || 'github_error';
    err.status = failure.status;
    return err;
  }

  /** 模拟扩展收到 check_status 后逐个查询 Contents API 的结果 */
  checkStatus(payload) {
    this.queries.push({ op: 'check_status', ...payload });

    const failure = this.takeFailure();
    if (failure) throw failure;

    return { results: payload.paths.map((path) => ({ path, sha: this.shaOf(path) })) };
  }

  /** 模拟扩展执行 Git Data API 写入：blob → tree → commit → 更新 ref */
  syncFiles(payload) {
    const failure = this.takeFailure();
    if (failure) throw failure;

    const base = '/repos/' + payload.owner + '/' + payload.repo;
    this.requests.push({ method: 'GET', path: base + '/git/ref/heads/' + payload.branch });

    // 扩展在写入前会再核对一次远端 sha（乐观锁），这里同样记录并校验
    const currentShas = new Map();
    for (const file of payload.files) {
      this.requests.push({ method: 'GET', path: base + '/contents/' + file.path });
      currentShas.set(file.path, this.shaOf(file.path));
    }
    const conflicts = [];
    for (const file of payload.files) {
      const remoteSha = currentShas.get(file.path) || null;
      const baseSha = file.baseSha || null;
      if (baseSha !== remoteSha) {
        conflicts.push({ path: file.path, baseSha: baseSha, remoteSha: remoteSha });
      }
    }
    if (conflicts.length > 0) {
      return { status: 'conflict', conflicts: conflicts };
    }

    this.requests.push({ method: 'GET', path: base + '/git/commits/' + this.headSha });

    const entries = [];
    const results = [];
    for (const file of payload.files) {
      if (file.deleted) {
        entries.push({ path: file.path, mode: '100644', type: 'blob', sha: null });
        results.push({ path: file.path, status: 'success', deleted: true });
        continue;
      }
      this.requests.push({
        method: 'POST',
        path: base + '/git/blobs',
        body: { content: file.contentBase64, encoding: 'base64' },
      });
      const sha = gitBlobSha(Buffer.from(file.contentBase64, 'base64'));
      entries.push({ path: file.path, mode: '100644', type: 'blob', sha });
      results.push({ path: file.path, status: 'success', blobSha: sha });
    }

    this.requests.push({
      method: 'POST',
      path: base + '/git/trees',
      body: {
        base_tree: this.headTree,
        tree: entries,
      },
    });

    const parentSha = this.headSha;
    const commitSha = 'commit-' + (this.commitCount + 1);
    this.requests.push({
      method: 'POST',
      path: base + '/git/commits',
      body: { message: payload.message, tree: 'tree-' + (this.commitCount + 1), parents: [parentSha] },
    });
    this.requests.push({
      method: 'PATCH',
      path: base + '/git/refs/heads/' + payload.branch,
      body: { sha: commitSha, force: false },
    });

    this.commitCount += 1;
    this.headSha = commitSha;
    this.headTree = 'tree-' + this.commitCount;
    for (const file of payload.files) {
      if (file.deleted) this.files.delete(file.path);
    }
    for (const result of results) {
      if (result.blobSha) this.files.set(result.path, result.blobSha);
    }

    return { commitSha, results };
  }
}
