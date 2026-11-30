#!/usr/bin/env node
import { existsSync, realpathSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyDictPatch } from '../antigravity-zh/sidecars/zh_cn/apply_dict_patch.mjs';
import { readJsonSafeSync } from '../antigravity-zh/sidecars/zh_cn/atomic_fs.mjs';
import { LOCAL_DICT_FILE_NAME, LOCAL_PATTERNS_FILE_NAME } from '../antigravity-zh/sidecars/zh_cn/bundle_compiler.mjs';
import { DICT_BASELINE_FILE_NAME, VERSION_META_FILE_NAME } from '../antigravity-zh/sidecars/zh_cn/version_sync.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_CONTAINER_DIR = resolve(__dirname, '..');

/**
 * Promote gitignored local AI overlay entries (`state/local_dict.json` & `state/local_patterns.json`)
 * into tracked repository base files (`zh_dict.json`, `zh_patterns.json`, `dict_baseline.json`).
 * Designed for maintainers and PR contributors after running local AI dictionary sync.
 */
export function promoteLocalDict({
  containerDir = DEFAULT_CONTAINER_DIR,
  stateDir = join(containerDir, 'state'),
  baselinePath = join(containerDir, 'antigravity-zh', 'sidecars', 'zh_cn', DICT_BASELINE_FILE_NAME),
  adaptedVersion = '',
  keepLocal = false,
} = {}) {
  const localDictPath = join(stateDir, LOCAL_DICT_FILE_NAME);
  const localPatternsPath = join(stateDir, LOCAL_PATTERNS_FILE_NAME);
  const metaPath = join(stateDir, VERSION_META_FILE_NAME);

  const localDict = existsSync(localDictPath) ? readJsonSafeSync(localDictPath, {}) || {} : {};
  const localPatterns = existsSync(localPatternsPath) ? readJsonSafeSync(localPatternsPath, []) || [] : [];
  const meta = readJsonSafeSync(metaPath, {}) || {};
  const targetVersion = String(adaptedVersion || meta.adaptedVersion || '').trim();

  const result = applyDictPatch(
    {
      dict: localDict,
      patterns: localPatterns,
      ...(targetVersion ? { adaptedVersion: targetVersion } : {}),
    },
    {
      containerDir,
      stateDir,
      baselinePath,
      target: 'base',
    },
  );

  if (!keepLocal) {
    rmSync(localDictPath, { force: true });
    rmSync(localPatternsPath, { force: true });
  }

  return {
    ...result,
    clearedLocalOverlay: !keepLocal,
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
  try {
    const argv = process.argv.slice(2);
    let version = '';
    let keepLocal = false;
    for (let i = 0; i < argv.length; i++) {
      if (argv[i].startsWith('--version=')) version = argv[i].slice('--version='.length);
      else if (argv[i] === '--version' && argv[i + 1]) version = argv[++i];
      else if (argv[i] === '--keep-local') keepLocal = true;
    }
    const res = promoteLocalDict({ adaptedVersion: version, keepLocal });
    process.stdout.write(
      `已合入主词典：新增词条 ${res.dictAdded} 条、更新 ${res.dictUpdated} 条；新增句式 ${res.patternsAdded} 条、更新 ${res.patternsUpdated} 条；基线版本 ${res.adaptedVersion || '未变更'}\n`,
    );
  } catch (err) {
    process.stderr.write(`[promote_local_dict] ${err?.message || err}\n`);
    process.exitCode = 1;
  }
}
