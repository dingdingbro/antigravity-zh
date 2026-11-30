import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { readJsonSafeSync, writeJsonAtomicSync } from './atomic_fs.mjs';
import { mountZhCN } from './page_runtime.mjs';

export const BUNDLE_CACHE_FILE_NAME = 'bundle-cache.json';
export const LOCAL_DICT_FILE_NAME = 'local_dict.json';
export const LOCAL_PATTERNS_FILE_NAME = 'local_patterns.json';
const CACHE_SCHEMA_VERSION = 2;
const STAT_CHECK_INTERVAL_MS = 3_000;

function readOptionalOverlayFile(filePath) {
  const st = statSync(filePath, { throwIfNoEntry: false });
  if (!st?.isFile()) return '';
  return readFileSync(filePath, 'utf8');
}

function statPart(filePath) {
  const st = statSync(filePath, { throwIfNoEntry: false });
  return st?.isFile() ? `${st.size}:${Math.trunc(st.mtimeMs)}` : '-';
}

/**
 * Compile and cache the self-contained browser localization bundle inside the plugin workspace.
 * Supports layered base (`zh_dict.json` / `zh_patterns.json`) + optional local overlay
 * (`state/local_dict.json` / `state/local_patterns.json`) so user AI sync never causes git pull conflicts.
 * Uses zero-FD `statSync` mtime checks so edits auto hot-reload in 2-4s without any `fs.watch` handle.
 */
export function createBundleCompiler({
  containerDir,
  stateDir,
  statIntervalMs = STAT_CHECK_INTERVAL_MS,
} = {}) {
  const dictPath = join(containerDir, 'zh_dict.json');
  const patternsPath = join(containerDir, 'zh_patterns.json');
  const localDictPath = stateDir ? join(stateDir, LOCAL_DICT_FILE_NAME) : null;
  const localPatternsPath = stateDir ? join(stateDir, LOCAL_PATTERNS_FILE_NAME) : null;
  const cachePath = stateDir ? join(stateDir, BUNDLE_CACHE_FILE_NAME) : null;
  const runtimeFnStr = mountZhCN.toString();

  let current = null;
  let lastStatAt = 0;
  let lastSig = '';

  function computeStatSig() {
    const ds = statSync(dictPath, { throwIfNoEntry: false });
    const ps = statSync(patternsPath, { throwIfNoEntry: false });
    if (!ds?.isFile() || !ps?.isFile()) return null;
    const localDictSig = localDictPath ? statPart(localDictPath) : '-';
    const localPatSig = localPatternsPath ? statPart(localPatternsPath) : '-';
    return `${ds.size}:${Math.trunc(ds.mtimeMs)}|${ps.size}:${Math.trunc(ps.mtimeMs)}|${localDictSig}|${localPatSig}`;
  }

  function compileFromDisk() {
    const dictRaw = readFileSync(dictPath, 'utf8');
    const patternsRaw = readFileSync(patternsPath, 'utf8');
    const localDictRaw = localDictPath ? readOptionalOverlayFile(localDictPath) : '';
    const localPatternsRaw = localPatternsPath ? readOptionalOverlayFile(localPatternsPath) : '';

    const hash = createHash('sha256')
      .update(runtimeFnStr)
      .update('\0')
      .update(dictRaw)
      .update('\0')
      .update(patternsRaw)
      .update('\0')
      .update(localDictRaw)
      .update('\0')
      .update(localPatternsRaw)
      .digest('hex')
      .slice(0, 16);

    if (current && current.hash === hash) {
      return current;
    }

    if (!current && cachePath) {
      const cached = readJsonSafeSync(cachePath);
      if (
        cached?.version === CACHE_SCHEMA_VERSION &&
        cached?.hash === hash &&
        typeof cached.dictCount === 'number' &&
        typeof cached.patternCount === 'number' &&
        typeof cached.bodyExpr === 'string'
      ) {
        current = {
          hash,
          dictCount: cached.dictCount,
          patternCount: cached.patternCount,
          localDictCount: Number(cached.localDictCount || 0),
          localPatternCount: Number(cached.localPatternCount || 0),
          bodyExpr: cached.bodyExpr,
          buildCode(ownerTs) {
            return `(${cached.bodyExpr})(${Number(ownerTs)})`;
          },
        };
        return current;
      }
    }

    const baseDict = JSON.parse(dictRaw);
    const basePatterns = JSON.parse(patternsRaw);
    if (!baseDict || typeof baseDict !== 'object' || Array.isArray(baseDict)) {
      throw new Error('zh_dict.json must be a JSON object');
    }
    if (!Array.isArray(basePatterns)) {
      throw new Error('zh_patterns.json must be a JSON array');
    }

    let localDictObj = {};
    let localDictCount = 0;
    if (localDictRaw.trim()) {
      const parsedLocal = JSON.parse(localDictRaw);
      if (!parsedLocal || typeof parsedLocal !== 'object' || Array.isArray(parsedLocal)) {
        throw new Error('state/local_dict.json must be a JSON object');
      }
      localDictObj = parsedLocal;
      localDictCount = Object.keys(localDictObj).length;
    }

    let localPatternList = [];
    if (localPatternsRaw.trim()) {
      const parsedLocalPats = JSON.parse(localPatternsRaw);
      if (!Array.isArray(parsedLocalPats)) {
        throw new Error('state/local_patterns.json must be a JSON array');
      }
      localPatternList = parsedLocalPats;
    }

    const mergedDict = localDictCount > 0 ? { ...baseDict, ...localDictObj } : baseDict;

    const mergedPatterns = [];
    const patIndex = new Map();
    const pushValidatedPatterns = (list, label) => {
      for (let i = 0; i < list.length; i++) {
        const item = list[i];
        if (!Array.isArray(item) || typeof item[0] !== 'string' || typeof item[1] !== 'string') {
          throw new Error(`Invalid pattern entry in ${label} at index ${i}`);
        }
        new RegExp(item[0]);
        if (patIndex.has(item[0])) {
          mergedPatterns[patIndex.get(item[0])] = [item[0], item[1]];
        } else {
          patIndex.set(item[0], mergedPatterns.length);
          mergedPatterns.push([item[0], item[1]]);
        }
      }
    };
    pushValidatedPatterns(basePatterns, 'zh_patterns.json');
    pushValidatedPatterns(localPatternList, 'state/local_patterns.json');

    const dictCount = Object.keys(mergedDict).length;
    const patternCount = mergedPatterns.length;
    const localPatternCount = localPatternList.length;
    const bodyExpr = `ownerTs=>(${runtimeFnStr})(ownerTs,${JSON.stringify(hash)},${JSON.stringify(mergedDict)},${JSON.stringify(mergedPatterns)})`;

    if (cachePath) {
      try {
        writeJsonAtomicSync(cachePath, {
          version: CACHE_SCHEMA_VERSION,
          updatedAt: Date.now(),
          hash,
          dictCount,
          patternCount,
          localDictCount,
          localPatternCount,
          bodyExpr,
        });
      } catch {}
    }

    current = {
      hash,
      dictCount,
      patternCount,
      localDictCount,
      localPatternCount,
      bodyExpr,
      buildCode(ownerTs) {
        return `(${bodyExpr})(${Number(ownerTs)})`;
      },
    };
    return current;
  }

  function getBundle(ownerTs, forceCheck = false) {
    const now = Date.now();
    if (!current || forceCheck || now - lastStatAt >= statIntervalMs) {
      lastStatAt = now;
      try {
        const sig = computeStatSig();
        if (sig && sig !== lastSig) {
          compileFromDisk();
          lastSig = sig;
        } else if (!current && sig) {
          compileFromDisk();
          lastSig = sig;
        }
      } catch {
        // If volume is momentarily busy or JSON is mid-save, retain previous valid in-memory bundle
      }
    }
    if (!current) return null;
    return {
      hash: current.hash,
      dictCount: current.dictCount,
      patternCount: current.patternCount,
      localDictCount: current.localDictCount || 0,
      localPatternCount: current.localPatternCount || 0,
      code: current.buildCode(ownerTs),
    };
  }

  // Eagerly compile once on initialization
  getBundle(0, true);

  return {
    getBundle,
  };
}
