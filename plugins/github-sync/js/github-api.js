// 通过浏览器网络栈访问 GitHub API：分类交给 MCP 进程，这里只保留原始状态与阶段
// stage 语义：safe = 尚未产生提交，可安全重试；write = 正在创建提交或更新分支，不可重试
const API_BASE = 'https://api.github.com';

function encodeRepoPath(path) {
  return String(path)
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

async function readJson(res) {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch (err) {
    return { message: text.slice(0, 200) };
  }
}

function httpError(status, data, target, stage, extra = {}) {
  const githubMessage = (data && data.message) || '';
  const err = new Error(
    'GitHub 请求失败 ' + target + '（HTTP ' + status + '）' + (githubMessage ? '：' + githubMessage : '')
  );
  err.code = 'http_error';
  err.status = status;
  err.githubMessage = githubMessage;
  err.stage = stage;
  if (extra.rateLimited) err.rateLimited = true;
  return err;
}

function networkError(cause, stage) {
  const err = new Error('网络请求失败：' + cause.message);
  err.code = 'network';
  err.network = true;
  err.stage = stage;
  return err;
}

function repoBase(owner, repo) {
  return API_BASE + '/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo);
}

async function requestJson(url, { token, method = 'GET', body, stage } = {}) {
  let res;
  try {
    res = await fetch(url, {
      method: method,
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (err) {
    throw networkError(err, stage);
  }

  const data = await readJson(res);
  if (!res.ok) {
    const rateLimited = res.headers.get('x-ratelimit-remaining') === '0';
    throw httpError(res.status, data, url.replace(API_BASE, ''), stage, { rateLimited });
  }
  return data;
}

/** 逐个查询远端文件 sha；404 视为远端不存在（sha 为 null），但仓库或分支本身不存在时报错 */
export async function fetchRemoteShas({ token, owner, repo, branch, paths }) {
  const results = [];
  const base = repoBase(owner, repo);
  const branchPath = branch
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');

  let targetChecked = false;
  let targetMissing = false;

  // 首次遇到 404 时确认真的是文件缺失，而不是仓库或分支写错
  async function ensureTargetExists() {
    if (targetChecked) return targetMissing;
    targetChecked = true;
    try {
      await requestJson(base + '/git/ref/heads/' + branchPath, { token: token, stage: 'safe' });
    } catch (err) {
      if (err.status === 404) targetMissing = true;
      else throw err;
    }
    return targetMissing;
  }

  for (const path of paths) {
    const url =
      API_BASE +
      '/repos/' +
      encodeURIComponent(owner) +
      '/' +
      encodeURIComponent(repo) +
      '/contents/' +
      encodeRepoPath(path) +
      '?ref=' +
      encodeURIComponent(branch);

    let res;
    try {
      res = await fetch(url, {
        headers: {
          Authorization: 'Bearer ' + token,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
        },
      });
    } catch (err) {
      throw networkError(err, 'safe');
    }

    if (res.status === 404) {
      if (await ensureTargetExists()) {
        throw httpError(404, { message: '仓库或分支不存在' }, path, 'safe');
      }
      results.push({ path: path, sha: null });
      continue;
    }

    const data = await readJson(res);
    if (!res.ok) {
      throw httpError(res.status, data, path, 'safe');
    }
    results.push({ path: path, sha: data.sha || null });
  }

  return results;
}

/**
 * 用 Git Data API 组织一次原子提交：blob → tree → commit → 更新分支引用。
 * 删除项在 tree 中以 sha: null 表达，与写入项同属一个提交。
 */
export async function syncFiles({ token, owner, repo, branch, message, files }) {
  const base = repoBase(owner, repo);
  const branchPath = branch
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');

  const ref = await requestJson(base + '/git/ref/heads/' + branchPath, { token: token, stage: 'safe' });
  const headSha = ref.object && ref.object.sha;
  if (!headSha) {
    const err = new Error('读取分支 ' + branch + ' 的最新提交失败');
    err.code = 'github_error';
    err.stage = 'safe';
    throw err;
  }

  // check_status 与本请求之间远端可能已被改动，写入前再核对一次 baseSha
  const current = await fetchRemoteShas({
    token: token,
    owner: owner,
    repo: repo,
    branch: branch,
    paths: files.map((file) => file.path),
  });
  const currentShas = new Map(current.map((item) => [item.path, item.sha]));
  const conflicts = [];
  for (const file of files) {
    const remoteSha = currentShas.has(file.path) ? currentShas.get(file.path) : null;
    const baseSha = file.baseSha ?? null;
    if ((baseSha || null) !== (remoteSha || null)) {
      conflicts.push({ path: file.path, baseSha: baseSha, remoteSha: remoteSha });
    }
  }
  if (conflicts.length > 0) {
    return { status: 'conflict', conflicts: conflicts };
  }

  const headCommit = await requestJson(base + '/git/commits/' + headSha, { token: token, stage: 'safe' });

  const entries = [];
  const results = [];
  for (const file of files) {
    if (file.deleted) {
      entries.push({ path: file.path, mode: '100644', type: 'blob', sha: null });
      results.push({ path: file.path, status: 'success', deleted: true });
      continue;
    }
    const blob = await requestJson(base + '/git/blobs', {
      token: token,
      method: 'POST',
      body: { content: file.contentBase64, encoding: 'base64' },
      stage: 'safe',
    });
    entries.push({ path: file.path, mode: '100644', type: 'blob', sha: blob.sha });
    results.push({ path: file.path, status: 'success', blobSha: blob.sha });
  }

  const tree = await requestJson(base + '/git/trees', {
    token: token,
    method: 'POST',
    body: {
      base_tree: headCommit.tree.sha,
      tree: entries,
    },
    stage: 'safe',
  });

  // 从这里开始产生提交，失败不再自动重试，避免重复产生远端提交
  const commit = await requestJson(base + '/git/commits', {
    token: token,
    method: 'POST',
    body: { message: message, tree: tree.sha, parents: [headSha] },
    stage: 'write',
  });

  await requestJson(base + '/git/refs/heads/' + branchPath, {
    token: token,
    method: 'PATCH',
    body: { sha: commit.sha, force: false },
    stage: 'write',
  });

  return {
    commitSha: commit.sha,
    results: results,
  };
}
