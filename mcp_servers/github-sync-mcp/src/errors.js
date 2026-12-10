/** 带分类码的错误：code 用于在工具结果里区分失败原因，details 携带原始 HTTP 信息与重试次数 */
export class AppError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.details = details;
  }
}

export function toErrorPayload(err) {
  const details = (err && err.details) || {};
  const payload = {
    code: err && err.code ? err.code : 'internal_error',
    message: err && err.message ? err.message : '未知错误',
  };
  if (details.status !== undefined) payload.status = details.status;
  if (details.githubMessage) payload.githubMessage = details.githubMessage;
  if (details.suggestion) payload.suggestion = details.suggestion;
  if (details.attempts !== undefined) payload.attempts = details.attempts;
  return payload;
}
