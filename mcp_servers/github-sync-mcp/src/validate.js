import { AppError } from './errors.js';

export function requireText(value, field) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new AppError('invalid_arguments', '参数 ' + field + ' 必须是非空字符串');
  }
  return value.trim();
}
