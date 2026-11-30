#!/usr/bin/env node
/**
 * 插件同步与打包脚本
 *
 * 用法：
 *   node scripts/build.mjs sync               把 shared/、vendor/ 注入到各插件的 libs/ 目录，便于「加载解压缩扩展」调试
 *   node scripts/build.mjs package [插件名…]   打包成 release/<插件目录名>-<manifest版本>.zip，不带插件名则打包全部
 *
 * 插件通过自身 package.json 的 extension 字段声明需要注入的文件：
 *   {
 *     "extension": {
 *       "shared": ["js/browser.js"],       // 对应 shared/js/browser.js
 *       "vendor": ["dayjs/dayjs.min.js"]   // 对应 vendor/dayjs/dayjs.min.js
 *     }
 *   }
 * 注入后插件内的路径分别为 libs/shared/... 与 libs/vendor/...
 */
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import archiver from 'archiver';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const PLUGINS_DIR = path.join(ROOT, 'plugins');
const RELEASE_DIR = path.join(ROOT, 'release');
const STAGE_DIR = path.join(RELEASE_DIR, '.staging');

// 打包含插件目录时忽略的开发期文件/目录
const IGNORED_DIRS = new Set(['node_modules', '.git', '.vscode', 'libs']);
const IGNORED_FILES = new Set(['package.json', 'package-lock.json', 'jsconfig.json', '.DS_Store', 'Thumbs.db']);
const IGNORED_EXTS = new Set(['.md', '.zip', '.log']);

class BuildError extends Error {}

/** 读取 plugins/ 下所有含 package.json 的插件目录 */
async function getPlugins() {
  let entries = [];
  try {
    entries = await fs.readdir(PLUGINS_DIR, { withFileTypes: true });
  } catch {
    return [];
  }

  const plugins = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(PLUGINS_DIR, entry.name);
    try {
      const pkg = JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8'));
      plugins.push({ name: entry.name, dir, pkg });
    } catch {
      // 没有 package.json 的目录不是插件，跳过
    }
  }
  return plugins;
}

/** 读取并校验插件的 manifest.json */
async function readManifest(plugin) {
  const manifestPath = path.join(plugin.dir, 'manifest.json');
  let raw;
  try {
    raw = await fs.readFile(manifestPath, 'utf8');
  } catch {
    throw new BuildError(`插件 ${plugin.name} 缺少 manifest.json`);
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new BuildError(`插件 ${plugin.name} 的 manifest.json 不是合法 JSON：${err.message}`);
  }
}

/** 递归复制文件或目录，target 为完整目标路径 */
async function copyPath(from, to, { filter } = {}) {
  const stat = await fs.lstat(from).catch(() => null);
  if (!stat) throw new BuildError(`找不到要注入的文件：${path.relative(ROOT, from)}`);

  if (stat.isDirectory()) {
    await fs.mkdir(to, { recursive: true });
    for (const entry of await fs.readdir(from, { withFileTypes: true })) {
      if (filter && !filter(entry)) continue;
      await copyPath(path.join(from, entry.name), path.join(to, entry.name), { filter });
    }
    return;
  }
  await fs.mkdir(path.dirname(to), { recursive: true });
  await fs.copyFile(from, to);
}

/** 复制插件自身源码到目标目录（跳过开发期文件） */
async function copyPluginSource(plugin, targetDir) {
  const shouldIgnore = (entry) => {
    if (entry.isDirectory()) return !IGNORED_DIRS.has(entry.name);
    return !IGNORED_FILES.has(entry.name) && !IGNORED_EXTS.has(path.extname(entry.name).toLowerCase());
  };

  await fs.mkdir(targetDir, { recursive: true });
  for (const entry of await fs.readdir(plugin.dir, { withFileTypes: true })) {
    if (!shouldIgnore(entry)) continue;
    await copyPath(path.join(plugin.dir, entry.name), path.join(targetDir, entry.name));
  }
}

/** 按插件 package.json 的 extension 字段注入 shared/ 与 vendor/ */
async function injectDependencies(plugin, targetDir) {
  const ext = plugin.pkg.extension || {};
  const kinds = [
    { key: 'shared', base: path.join(ROOT, 'shared') },
    { key: 'vendor', base: path.join(ROOT, 'vendor') },
  ];

  for (const { key, base } of kinds) {
    const entries = ext[key] || [];
    for (const rel of entries) {
      await copyPath(path.join(base, rel), path.join(targetDir, 'libs', key, rel));
    }
  }
}

async function syncPlugins(plugins) {
  for (const plugin of plugins) {
    const libsDir = path.join(plugin.dir, 'libs');
    await fs.rm(libsDir, { recursive: true, force: true });
    await injectDependencies(plugin, plugin.dir);
    console.log(`[sync] ${plugin.name} -> libs/`);
  }
}

async function zipDirectory(sourceDir, zipPath) {
  await fs.mkdir(path.dirname(zipPath), { recursive: true });
  await new Promise((resolve, reject) => {
    const output = createWriteStream(zipPath);
    const archive = archiver('zip', { zlib: { level: 9 } });
    output.on('close', resolve);
    output.on('error', reject);
    archive.on('error', reject);
    archive.pipe(output);
    archive.directory(sourceDir, false);
    archive.finalize();
  });
}

async function packagePlugins(plugins) {
  if (plugins.length === 0) {
    throw new BuildError('plugins/ 下没有可打包的插件');
  }

  const results = [];
  try {
    for (const plugin of plugins) {
      const manifest = await readManifest(plugin);
      if (!manifest.version) throw new BuildError(`插件 ${plugin.name} 的 manifest.json 缺少 version`);

      const stage = path.join(STAGE_DIR, plugin.name);
      await fs.rm(stage, { recursive: true, force: true });
      await copyPluginSource(plugin, stage);
      await injectDependencies(plugin, stage);

      const zipPath = path.join(RELEASE_DIR, `${plugin.name}-${manifest.version}.zip`);
      await fs.rm(zipPath, { force: true });
      await zipDirectory(stage, zipPath);

      const { size } = await fs.stat(zipPath);
      results.push({ zipPath, size });
      console.log(`[package] ${path.relative(ROOT, zipPath)} (${(size / 1024).toFixed(1)} KB)`);
    }
  } finally {
    await fs.rm(STAGE_DIR, { recursive: true, force: true });
  }
  return results;
}

async function main() {
  const [command = 'sync', ...names] = process.argv.slice(2);
  let plugins = await getPlugins();

  if (names.length > 0) {
    const missing = names.filter((name) => !plugins.some((plugin) => plugin.name === name));
    if (missing.length > 0) throw new BuildError(`找不到插件：${missing.join('、')}`);
    plugins = plugins.filter((plugin) => names.includes(plugin.name));
  }

  if (plugins.length === 0) {
    console.log('[skip] plugins/ 下暂无插件');
    return;
  }

  if (command === 'sync') {
    await syncPlugins(plugins);
  } else if (command === 'package') {
    await packagePlugins(plugins);
  } else {
    throw new BuildError(`未知命令：${command}（可用：sync、package）`);
  }
}

main().catch((err) => {
  console.error(`[error] ${err instanceof BuildError ? err.message : err.stack || err}`);
  process.exit(1);
});
