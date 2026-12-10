import crypto from 'node:crypto';
import fs from 'node:fs/promises';

/**
 * 计算 git blob sha：sha1("blob <字节数>\0" + 内容)。
 * 远端 Contents API 返回的 sha 就是同样的算法，因此可以直接比对。
 */
export function gitBlobSha(buffer) {
  const hash = crypto.createHash('sha1');
  hash.update('blob ' + buffer.length + '\0');
  hash.update(buffer);
  return hash.digest('hex');
}

/**
 * 读取本地文件内容，返回 blob sha、base64 内容、字节数与是否含 NUL（二进制）。
 * 传入 maxBytes 时先按文件大小判断，超限只返回 { tooLarge, size }，不把整文件读进内存。
 */
export async function readLocalFile(filePath, { maxBytes } = {}) {
  if (maxBytes !== undefined) {
    const stat = await fs.stat(filePath);
    if (stat.isDirectory()) {
      const err = new Error('不是普通文件：' + filePath);
      err.code = 'EISDIR';
      throw err;
    }
    if (stat.size > maxBytes) {
      return { tooLarge: true, size: stat.size };
    }
  }

  const buffer = await fs.readFile(filePath);
  return {
    sha: gitBlobSha(buffer),
    contentBase64: buffer.toString('base64'),
    size: buffer.length,
    binary: buffer.includes(0),
  };
}

/** 读取本地文件并计算 blob sha；文件不存在（或是目录）时 sha 为 null */
export async function readLocalBlob(filePath) {
  let buffer;
  try {
    buffer = await fs.readFile(filePath);
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'EISDIR' || err.code === 'EPERM') {
      return { sha: null };
    }
    throw err;
  }
  return { sha: gitBlobSha(buffer) };
}
