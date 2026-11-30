#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeJsonAtomicSync } from '../antigravity-zh/sidecars/zh_cn/atomic_fs.mjs';
import { createBundleCompiler } from '../antigravity-zh/sidecars/zh_cn/bundle_compiler.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_CONTAINER_DIR = resolve(__dirname, '..');

function normalizeComparePath(p, platform = process.platform) {
  const resolved = resolve(p);
  return platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function getPluginsJsonPath(home = homedir()) {
  return join(home, '.gemini', 'config', 'plugins.json');
}

/**
 * Validate/compile the dictionary in-place and idempotently register this workspace
 * in `~/.gemini/config/plugins.json` (zero modifications to Antigravity app files or config.json).
 */
export function installPlugin({
  containerDir = DEFAULT_CONTAINER_DIR,
  stateDir = join(containerDir, 'state'),
  home = homedir(),
  platform = process.platform,
} = {}) {
  const resolvedContainer = resolve(containerDir);
  const compiler = createBundleCompiler({
    containerDir: resolvedContainer,
    stateDir,
    statIntervalMs: 0,
  });
  const bundle = compiler.getBundle(Date.now(), true);
  if (!bundle) {
    throw new Error('词库编译失败，请检查 zh_dict.json 与 zh_patterns.json 格式。');
  }

  const pluginsJsonPath = getPluginsJsonPath(home);
  mkdirSync(dirname(pluginsJsonPath), { recursive: true });
  let cfg = { entries: [] };
  if (existsSync(pluginsJsonPath)) {
    const parsed = JSON.parse(readFileSync(pluginsJsonPath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      cfg = { ...parsed, entries: Array.isArray(parsed.entries) ? [...parsed.entries] : [] };
    }
  }

  const targetKey = normalizeComparePath(resolvedContainer, platform);
  const already = cfg.entries.some(
    item => item && typeof item.path === 'string' && normalizeComparePath(item.path, platform) === targetKey,
  );
  if (!already) {
    cfg.entries.push({ path: resolvedContainer });
    writeJsonAtomicSync(pluginsJsonPath, cfg, true);
  }

  return {
    registered: !already,
    alreadyRegistered: already,
    pluginsJsonPath,
    containerDir: resolvedContainer,
    dictCount: bundle.dictCount,
    patternCount: bundle.patternCount,
    localDictCount: bundle.localDictCount || 0,
    localPatternCount: bundle.localPatternCount || 0,
    hash: bundle.hash,
  };
}

/**
 * Remove this workspace's entry from `~/.gemini/config/plugins.json` and optionally clear `state/`.
 * Source files and dictionaries inside the repository are preserved untouched.
 */
export function uninstallPlugin({
  containerDir = DEFAULT_CONTAINER_DIR,
  stateDir = join(containerDir, 'state'),
  home = homedir(),
  platform = process.platform,
  keepState = false,
} = {}) {
  const resolvedContainer = resolve(containerDir);
  const pluginsJsonPath = getPluginsJsonPath(home);
  let removed = false;

  if (existsSync(pluginsJsonPath)) {
    const cfg = JSON.parse(readFileSync(pluginsJsonPath, 'utf8'));
    if (cfg && Array.isArray(cfg.entries)) {
      const targetKey = normalizeComparePath(resolvedContainer, platform);
      const nextEntries = cfg.entries.filter(
        item => !(item && typeof item.path === 'string' && normalizeComparePath(item.path, platform) === targetKey),
      );
      if (nextEntries.length !== cfg.entries.length) {
        writeJsonAtomicSync(pluginsJsonPath, { ...cfg, entries: nextEntries }, true);
        removed = true;
      }
    }
  }

  if (!keepState && existsSync(stateDir)) {
    rmSync(stateDir, { recursive: true, force: true });
  }

  return {
    removed,
    pluginsJsonPath,
    clearedState: !keepState,
  };
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
  }
}

if (isMainModule()) {
  const [cmd, ...rest] = process.argv.slice(2);
  try {
    if (cmd === 'install') {
      const res = installPlugin();
      const overlayNote =
        res.localDictCount || res.localPatternCount
          ? `（含本地增量 ${res.localDictCount} 词条 / ${res.localPatternCount} 句式）`
          : '';
      process.stdout.write(
        `已就绪：词条 ${res.dictCount} 条 · 句式 ${res.patternCount} 条${overlayNote} · 指纹 ${res.hash}\n`,
      );
      process.stdout.write(
        res.alreadyRegistered
          ? `插件指针已存在于 ${res.pluginsJsonPath}，词库缓存已刷新。\n`
          : `插件注册完成（已写入 ${res.pluginsJsonPath}）。\n`,
      );
      process.stdout.write(`请在 Antigravity 的「Customize -> Plugins（自定义 -> 插件）」中启用「简体中文汉化」。\n`);
    } else if (cmd === 'uninstall') {
      const keepState = rest.includes('--keep-state');
      const res = uninstallPlugin({ keepState });
      process.stdout.write(
        res.removed
          ? `已从 ${res.pluginsJsonPath} 移除汉化插件注册指针${keepState ? '（保留 state/ 目录）' : '并清理缓存'}，界面将自动恢复英文。\n`
          : `未在 ${res.pluginsJsonPath} 中找到本目录注册记录${keepState ? '' : '，已清理缓存'}。\n`,
      );
    } else {
      process.stderr.write('Usage: node scripts/manage.mjs <install|uninstall> [--keep-state]\n');
      process.exitCode = 1;
    }
  } catch (err) {
    process.stderr.write(`[antigravity-zh] ${err?.message || err}\n`);
    process.exitCode = 1;
  }
}
