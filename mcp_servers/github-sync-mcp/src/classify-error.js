/**
 * 把扩展回传的失败信息分类成「可读结果」：分类码、说明、原始 HTTP 状态、
 * GitHub 原始 message、下一步建议，以及是否可自动重试。
 * 网络层失败与 5xx 可重试；401/403/404/409/422 不重试。
 */
export function classifyExtensionError(err) {
  const details = (err && err.details) || {};
  const status = typeof details.status === 'number' ? details.status : undefined;
  const githubMessage = details.githubMessage;
  const stage = details.stage;
  const base = { status, githubMessage, stage };

  if (details.network || (err && err.code === 'network')) {
    return {
      ...base,
      code: 'network',
      message: '网络请求失败：无法连接 GitHub',
      suggestion: '检查网络或端点安全软件后重试；若持续失败，确认浏览器能访问 api.github.com',
      retryable: true,
    };
  }

  if (status === 401 || (err && err.code === 'unauthorized')) {
    return {
      ...base,
      code: 'unauthorized',
      message: '需要重新授权：GitHub token 无效或已过期',
      suggestion: '在扩展授权页重新完成设备授权，然后重试',
      retryable: false,
    };
  }

  if (status === 429 || details.rateLimited) {
    return {
      ...base,
      code: 'github_rate_limited',
      message: 'GitHub 限流：请求过于频繁，暂时无法访问',
      suggestion: '等待限流窗口重置后再重试（通常为 1 小时）',
      retryable: false,
    };
  }

  if (status === 403) {
    return {
      ...base,
      code: 'github_forbidden',
      message: '权限不足：当前 token 或账号无权写入该仓库',
      suggestion: '确认 OAuth App 的 scope 包含 repo，且账号对目标仓库有写权限',
      retryable: false,
    };
  }

  if (status === 404) {
    return {
      ...base,
      code: 'github_not_found',
      message: '仓库、分支或路径不存在',
      suggestion: '检查 owner、repo、branch 与文件路径是否正确；同步新文件前确认目标分支已存在',
      retryable: false,
    };
  }

  if (status === 409) {
    return {
      ...base,
      code: 'github_conflict',
      message: '冲突或校验失败：远端状态与写入前提不一致',
      suggestion: '先用 check_status 获取最新远端 sha，再决定是否重新同步',
      retryable: false,
    };
  }

  if (status === 422) {
    return {
      ...base,
      code: 'github_validation',
      message: '冲突或校验失败：GitHub 拒绝了请求内容',
      suggestion: '检查分支名、提交信息与文件路径是否合法',
      retryable: false,
    };
  }

  if (status !== undefined && status >= 500) {
    return {
      ...base,
      code: 'github_server_error',
      message: 'GitHub 服务端错误（HTTP ' + status + '）',
      suggestion: '稍后重试；若持续出现，查看 GitHub 状态页',
      retryable: true,
    };
  }

  return {
    ...base,
    code: (err && err.code) || 'extension_error',
    message: (err && err.message) || '同步失败',
    suggestion: '查看扩展授权页的连接与日志后重试',
    retryable: false,
  };
}
