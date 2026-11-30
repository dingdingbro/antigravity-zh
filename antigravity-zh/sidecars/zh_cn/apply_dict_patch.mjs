#!/usr/bin/env node
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJsonSafeSync, writeJsonAtomicSync } from './atomic_fs.mjs';
import { LOCAL_DICT_FILE_NAME, LOCAL_PATTERNS_FILE_NAME } from './bundle_compiler.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_CONTAINER_DIR = resolve(__dirname, '..', '..', '..');
const DEFAULT_BASELINE_PATH = join(__dirname, 'dict_baseline.json');

/**
 * Validate and atomically merge incremental localization patches.
 * - Default (`target = 'local'`): writes to gitignored `state/local_dict.json` & `state/local_patterns.json`
 *   so users never hit `git pull` conflicts when syncing upstream dictionary updates.
 * - Base (`target = 'base'`): merges directly into root `zh_dict.json` & `zh_patterns.json`
 *   and updates `dict_baseline.json` (for maintainers / contributors).
 * Fail-closed: any invalid structure or illegal RegExp aborts before touching any file on disk.
 */
export function applyDictPatch(
  patch,
  {
    containerDir = DEFAULT_CONTAINER_DIR,
    stateDir = join(containerDir, 'state'),
    target = 'local',
    baselinePath = containerDir === DEFAULT_CONTAINER_DIR ? DEFAULT_BASELINE_PATH : null,
  } = {},
) {
  if (target !== 'local' && target !== 'base') {
    throw new Error(`Invalid target "${target}": expected "local" or "base"`);
  }
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new Error('Patch payload must be a JSON object');
  }

  const dictPatch = patch.dict === undefined ? {} : patch.dict;
  if (!dictPatch || typeof dictPatch !== 'object' || Array.isArray(dictPatch)) {
    throw new Error('Field "dict" must be a JSON object mapping English strings to Chinese strings');
  }
  const dictEntries = [];
  for (const [k, v] of Object.entries(dictPatch)) {
    if (typeof k !== 'string' || !k.trim()) {
      throw new Error('Dictionary key must be a non-empty string');
    }
    if (typeof v !== 'string' || !v.trim()) {
      throw new Error(`Dictionary value for key ${JSON.stringify(k)} must be a non-empty string`);
    }
    dictEntries.push([k, v]);
  }

  const patternsPatch = patch.patterns === undefined ? [] : patch.patterns;
  if (!Array.isArray(patternsPatch)) {
    throw new Error('Field "patterns" must be an array of [regexString, replacementString] pairs');
  }
  const validatedPatterns = [];
  for (let i = 0; i < patternsPatch.length; i++) {
    const entry = patternsPatch[i];
    if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string' || typeof entry[1] !== 'string') {
      throw new Error(`Invalid pattern entry at index ${i}: expected [regexString, replacementString]`);
    }
    if (!entry[0].length) {
      throw new Error(`Empty regex pattern at index ${i}`);
    }
    try {
      new RegExp(entry[0]);
    } catch (err) {
      throw new Error(`Invalid RegExp at patterns[${i}] (${JSON.stringify(entry[0])}): ${err.message}`);
    }
    validatedPatterns.push([entry[0], entry[1]]);
  }

  let nextVersion = '';
  if (patch.adaptedVersion !== undefined && patch.adaptedVersion !== null) {
    if (typeof patch.adaptedVersion !== 'string' || !patch.adaptedVersion.trim()) {
      throw new Error('Field "adaptedVersion" must be a non-empty string when provided');
    }
    nextVersion = patch.adaptedVersion.trim();
  }

  const isLocal = target === 'local';
  const dictPath = isLocal ? join(stateDir, LOCAL_DICT_FILE_NAME) : join(containerDir, 'zh_dict.json');
  const patternsPath = isLocal ? join(stateDir, LOCAL_PATTERNS_FILE_NAME) : join(containerDir, 'zh_patterns.json');
  const metaPath = join(stateDir, 'version-meta.json');
  const pendingPath = join(stateDir, 'pending-strings.json');

  // Parse and validate existing target files before making any mutations
  let existingDict = {};
  if (!isLocal || existsSync(dictPath)) {
    existingDict = JSON.parse(readFileSync(dictPath, 'utf8'));
    if (!existingDict || typeof existingDict !== 'object' || Array.isArray(existingDict)) {
      throw new Error(`Existing ${dictPath} is not a valid JSON object`);
    }
  }

  let existingPatterns = [];
  if (!isLocal || existsSync(patternsPath)) {
    existingPatterns = JSON.parse(readFileSync(patternsPath, 'utf8'));
    if (!Array.isArray(existingPatterns)) {
      throw new Error(`Existing ${patternsPath} is not a valid JSON array`);
    }
  }

  let dictAdded = 0;
  let dictUpdated = 0;
  for (const [k, v] of dictEntries) {
    if (!(k in existingDict)) {
      existingDict[k] = v;
      dictAdded++;
    } else if (existingDict[k] !== v) {
      existingDict[k] = v;
      dictUpdated++;
    }
  }

  let patternsAdded = 0;
  let patternsUpdated = 0;
  const patternIndex = new Map();
  for (let i = 0; i < existingPatterns.length; i++) {
    const item = existingPatterns[i];
    if (Array.isArray(item) && typeof item[0] === 'string') {
      patternIndex.set(item[0], i);
    }
  }
  for (const [reStr, repStr] of validatedPatterns) {
    if (patternIndex.has(reStr)) {
      const idx = patternIndex.get(reStr);
      if (existingPatterns[idx][1] !== repStr) {
        existingPatterns[idx] = [reStr, repStr];
        patternsUpdated++;
      }
    } else {
      patternIndex.set(reStr, existingPatterns.length);
      existingPatterns.push([reStr, repStr]);
      patternsAdded++;
    }
  }

  if (dictAdded > 0 || dictUpdated > 0) {
    writeJsonAtomicSync(dictPath, existingDict, true);
  }
  if (patternsAdded > 0 || patternsUpdated > 0) {
    writeJsonAtomicSync(patternsPath, existingPatterns, true);
  }

  if (nextVersion) {
    const prevMeta = readJsonSafeSync(metaPath, {}) || {};
    const nextMeta = {
      adaptedVersion: nextVersion,
      dismissedVersion: prevMeta.dismissedVersion === nextVersion ? '' : String(prevMeta.dismissedVersion || ''),
      updatingVersion: '',
      updateConversationId: String(prevMeta.updateConversationId || ''),
      updateStalled: false,
      updatedAt: Date.now(),
    };
    writeJsonAtomicSync(metaPath, nextMeta, true);
    writeJsonAtomicSync(
      pendingPath,
      {
        appVersion: nextVersion,
        adaptedVersion: nextVersion,
        count: 0,
        updatedAt: Date.now(),
        items: [],
      },
      true,
    );
    if (!isLocal && baselinePath) {
      try {
        writeJsonAtomicSync(baselinePath, { adaptedVersion: nextVersion }, true);
      } catch {}
    }
  }

  return {
    ok: true,
    target,
    dictAdded,
    dictUpdated,
    patternsAdded,
    patternsUpdated,
    adaptedVersion: nextVersion || null,
  };
}

function parseCliTarget(argv) {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--target=base') return 'base';
    if (arg === '--target=local') return 'local';
    if (arg === '--target' && (argv[i + 1] === 'base' || argv[i + 1] === 'local')) {
      return argv[i + 1];
    }
  }
  return 'local';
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
    const target = parseCliTarget(process.argv.slice(2));
    const raw = readFileSync(0, 'utf8').trim();
    if (!raw) {
      throw new Error('Expected JSON patch on stdin');
    }
    const parsed = JSON.parse(raw);
    const result = applyDictPatch(parsed, { target });
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (err) {
    process.stderr.write(`[apply_dict_patch] ${err?.message || err}\n`);
    process.exitCode = 1;
  }
}
