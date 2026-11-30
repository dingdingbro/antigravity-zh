import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readJsonSafeSync, writeJsonAtomicSync } from './atomic_fs.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const VERSION_META_FILE_NAME = 'version-meta.json';
export const PENDING_STRINGS_FILE_NAME = 'pending-strings.json';
export const DICT_BASELINE_FILE_NAME = 'dict_baseline.json';
export const DICT_BASELINE_VERSION = '2.36.0';
export const INLINE_CANDIDATE_LIMIT = 70;
const MAX_PENDING_STRINGS = 300;
const PERSIST_THROTTLE_MS = 4_000;
const DEFAULT_RUN_STATE_POLL_MS = 5_000;

/**
 * Read installed Antigravity client version read-only without modifying Antigravity.app.
 */
export function detectInstalledAppVersion({
  platform = process.platform,
  appPlistPath = '/Applications/Antigravity.app/Contents/Info.plist',
} = {}) {
  if (platform !== 'darwin' || !existsSync(appPlistPath)) return null;
  try {
    const raw = readFileSync(appPlistPath, 'utf8');
    const xmlMatch = raw.match(
      /<key>\s*CFBundleShortVersionString\s*<\/key>\s*<string>\s*([^<\s]+)\s*<\/string>/,
    );
    if (xmlMatch?.[1]) return xmlMatch[1].trim();
  } catch {}
  try {
    const out = execFileSync(
      '/usr/bin/plutil',
      ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', appPlistPath],
      { encoding: 'utf8', timeout: 2_000 },
    ).trim();
    if (out && /^[0-9]+\.[0-9]+/.test(out)) return out;
  } catch {}
  return null;
}

/**
 * Read the authoritative dictionary baseline version (never falls back to hostVersion).
 */
export function readDictBaselineVersion(baselinePath = join(__dirname, DICT_BASELINE_FILE_NAME)) {
  const data = readJsonSafeSync(baselinePath);
  if (data && typeof data.adaptedVersion === 'string' && data.adaptedVersion.trim()) {
    return data.adaptedVersion.trim();
  }
  return DICT_BASELINE_VERSION;
}

/**
 * Dynamically look up the Antigravity `projectId` for `containerDir` from `conversation_summaries.db` (read-only).
 * Uses `workspace_uris LIKE ? ESCAPE '\'` across the full table (no LIMIT 200 cutoff), then verifies exact URI match.
 */
export function resolveWorkspaceProjectId(containerDir, productRoots = [], home = homedir()) {
  const targetUri = pathToFileURL(resolve(containerDir)).href;
  const escapedLike = targetUri.replace(/[\\%_]/g, '\\$&');
  const roots = productRoots.length
    ? productRoots
    : ['antigravity', 'antigravity-ide'].map(p => join(home, '.gemini', p));

  for (const root of roots) {
    const dbPath = join(root, 'conversation_summaries.db');
    if (!statSync(dbPath, { throwIfNoEntry: false })?.isFile()) continue;
    let db = null;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      const rows = db
        .prepare(
          "SELECT project_id, workspace_uris FROM conversation_summaries WHERE project_id != '' AND workspace_uris LIKE ? ESCAPE '\\' ORDER BY last_modified_time DESC",
        )
        .all(`%${escapedLike}%`);
      for (const row of rows) {
        try {
          const uris = JSON.parse(row.workspace_uris || '[]');
          if (Array.isArray(uris) && uris.includes(targetUri) && typeof row.project_id === 'string') {
            return row.project_id;
          }
        } catch {}
      }
    } catch {
      // Ignore busy/missing DB and try next root
    } finally {
      try {
        db?.close();
      } catch {}
    }
  }
  return null;
}

/**
 * Compare dotted numeric version strings (e.g. "2.38.0" vs "2.36.0").
 */
export function compareVersions(a, b) {
  const pa = String(a || '')
    .replace(/^v/i, '')
    .split('.')
    .map(n => Number.parseInt(n, 10));
  const pb = String(b || '')
    .replace(/^v/i, '')
    .split('.')
    .map(n => Number.parseInt(n, 10));
  if (pa.some(Number.isNaN) || pb.some(Number.isNaN)) return 0;
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va !== vb) return va > vb ? 1 : -1;
  }
  return 0;
}

/**
 * Resolve bundled `agy-node` executable across macOS / Linux / Windows, falling back to `node`.
 */
export function resolveAgyNodeBin({ platform = process.platform, home = homedir(), env = process.env } = {}) {
  const candidates = [];
  if (platform === 'darwin') {
    candidates.push(join(home, 'Library', 'Application Support', 'Antigravity', 'bin', 'agy-node'));
  } else if (platform === 'win32') {
    const appData = env.APPDATA || join(home, 'AppData', 'Roaming');
    const localAppData = env.LOCALAPPDATA || join(home, 'AppData', 'Local');
    candidates.push(
      join(appData, 'Antigravity', 'bin', 'agy-node.exe'),
      join(localAppData, 'Programs', 'Antigravity', 'resources', 'app', 'bin', 'agy-node.exe'),
    );
  } else {
    const xdgConfig = env.XDG_CONFIG_HOME || join(home, '.config');
    candidates.push(join(xdgConfig, 'Antigravity', 'bin', 'agy-node'));
  }
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return 'node';
}

/**
 * Build a self-contained background update prompt with absolute paths, inline candidate strings,
 * and a single piped invocation to the validated `apply_dict_patch.mjs` merger.
 */
export function buildUpdatePrompt({
  containerDir,
  stateDir = join(containerDir, 'state'),
  hostVersion,
  adaptedVersion,
  items = [],
  home = homedir(),
  platform = process.platform,
  env = process.env,
  inlineLimit = INLINE_CANDIDATE_LIMIT,
}) {
  const rootAbs = resolve(containerDir);
  const stateAbs = resolve(stateDir);
  const dictPath = resolve(rootAbs, 'zh_dict.json');
  const patternsPath = resolve(rootAbs, 'zh_patterns.json');
  const pendingPath = resolve(stateAbs, PENDING_STRINGS_FILE_NAME);
  const metaPath = resolve(stateAbs, VERSION_META_FILE_NAME);
  const patchScriptPath = resolve(rootAbs, 'antigravity-zh', 'sidecars', 'zh_cn', 'apply_dict_patch.mjs');
  const nodeBin = resolveAgyNodeBin({ platform, home, env });

  const normalizedItems = Array.isArray(items)
    ? items.filter(s => typeof s === 'string' && s.trim())
    : [];
  const inlined = normalizedItems.slice(0, inlineLimit);
  const overflowCount = Math.max(0, normalizedItems.length - inlined.length);

  const lines = [
    `Antigravity 客户端已从 v${adaptedVersion} 升级至 v${hostVersion}，实测捕获到 ${normalizedItems.length} 条候选未翻译界面英文。`,
    `请严格遵守以下规则完成词库增量同步（严禁全量 read_file/cat 读取词典，严禁向工作区外或系统临时目录写入临时文件）：`,
    `- 项目根目录：${rootAbs}`,
    `- 权威词典（只读参考）：${dictPath}`,
    `- 正则句式（只读参考）：${patternsPath}`,
    `- 待译清单：${pendingPath}`,
    `- 版本状态：${metaPath}`,
    `- 内置安全校验合并脚本（默认写入 state/local_* 本地增量层，零 git 冲突）：${patchScriptPath}`,
    ``,
    `候选词条（内联前 ${inlined.length} 条 / 共 ${normalizedItems.length} 条）：`,
    JSON.stringify(inlined, null, 2),
  ];

  if (overflowCount > 0) {
    lines.push(`（其余 ${overflowCount} 条请按绝对路径读取 ${pendingPath} 中的 items 数组）`);
  }

  lines.push(
    ``,
    `执行步骤：`,
    `1. 仅筛选属于 Antigravity 通用 UI 的英文词条，剔除专有名词、模型名、路径或偶发用户文本；按既有中文术语习惯翻译为简洁地道的简体中文（固定词条放 dict，含动态变量句式放 patterns）。`,
    `2. 不要手工编辑词典或临场写合并脚本，直接把合法 JSON 通过 stdin 管道传给内置校验脚本完成原子合并与版本推进：`,
    `   "${nodeBin}" "${patchScriptPath}"`,
    `   JSON 格式：{"dict":{"English":"中文"},"patterns":[["^regex$","替换"]],"adaptedVersion":"${hostVersion}"}`,
    `3. 即使筛选后有效新增词条为 0 条，也请务必向该脚本传入 {"dict":{},"patterns":[],"adaptedVersion":"${hostVersion}"}，以便原子推进基准版本并消除左下角提示微标。`,
  );

  return lines.join('\n');
}

/**
 * Create a self-contained version sync & background update manager inside the plugin workspace.
 * Zero persistent file descriptors; zero background model calls unless user explicitly clicks update.
 */
export function createVersionSyncManager({
  containerDir,
  stateDir,
  productRoots = [],
  env = process.env,
  fetchImpl = globalThis.fetch,
  home = homedir(),
  now = Date.now,
  baselinePath = join(__dirname, DICT_BASELINE_FILE_NAME),
  dictBaselineVersion = null,
  runStatePollIntervalMs = DEFAULT_RUN_STATE_POLL_MS,
  initialHostVersion = detectInstalledAppVersion(),
} = {}) {
  const metaPath = join(stateDir, VERSION_META_FILE_NAME);
  const pendingPath = join(stateDir, PENDING_STRINGS_FILE_NAME);
  const resolvedBaselineVersion =
    typeof dictBaselineVersion === 'string' && dictBaselineVersion.trim()
      ? dictBaselineVersion.trim()
      : readDictBaselineVersion(baselinePath);

  let hostVersion = initialHostVersion || '';
  let lastMetaSig = '';
  let meta = loadOrInitMeta();
  let pendingSet = new Set(loadPendingItems());
  let pendingDirty = false;
  let lastPendingPersistAt = 0;
  let launchingUpdate = false;
  let pollingRunState = false;
  let lastRunStatePollAt = 0;
  let lastKnownBundleHash = '';
  let startFailed = false;
  let lastError = '';

  function computeFileSig(p) {
    const st = statSync(p, { throwIfNoEntry: false });
    return st?.isFile() ? `${st.size}:${Math.trunc(st.mtimeMs)}` : '';
  }

  function normalizeMeta(raw) {
    return {
      adaptedVersion: String(raw?.adaptedVersion || resolvedBaselineVersion).trim(),
      dismissedVersion: typeof raw?.dismissedVersion === 'string' ? raw.dismissedVersion.trim() : '',
      updatingVersion: typeof raw?.updatingVersion === 'string' ? raw.updatingVersion.trim() : '',
      updateConversationId:
        typeof raw?.updateConversationId === 'string' ? raw.updateConversationId.trim() : '',
      updateStalled: raw?.updateStalled === true,
      updatedAt: Number(raw?.updatedAt || now()),
    };
  }

  function loadOrInitMeta() {
    const existing = readJsonSafeSync(metaPath);
    if (existing && typeof existing.adaptedVersion === 'string' && existing.adaptedVersion.trim()) {
      const normalized = normalizeMeta(existing);
      // If upstream repo dictionary baseline advanced via `git pull`, align local adaptedVersion upward
      if (compareVersions(resolvedBaselineVersion, normalized.adaptedVersion) > 0) {
        normalized.adaptedVersion = resolvedBaselineVersion;
        normalized.updatingVersion = '';
        normalized.updateStalled = false;
        normalized.updatedAt = now();
        try {
          writeJsonAtomicSync(metaPath, normalized, true);
        } catch {}
      }
      lastMetaSig = computeFileSig(metaPath);
      return normalized;
    }
    // Strictly initialize from dictionary baseline version — NEVER overwrite with current hostVersion!
    const initial = {
      adaptedVersion: resolvedBaselineVersion,
      dismissedVersion: '',
      updatingVersion: '',
      updateConversationId: '',
      updateStalled: false,
      updatedAt: now(),
    };
    try {
      writeJsonAtomicSync(metaPath, initial, true);
      lastMetaSig = computeFileSig(metaPath);
    } catch {}
    return initial;
  }

  function saveMeta(patch) {
    meta = {
      ...meta,
      ...patch,
      updatedAt: now(),
    };
    try {
      writeJsonAtomicSync(metaPath, meta, true);
      lastMetaSig = computeFileSig(metaPath);
    } catch {}
    return meta;
  }

  function loadPendingItems() {
    const raw = readJsonSafeSync(pendingPath);
    if (raw && Array.isArray(raw.items)) {
      return raw.items.filter(s => typeof s === 'string' && s.trim()).slice(0, MAX_PENDING_STRINGS);
    }
    return [];
  }

  function persistPendingStrings(force = false) {
    if (!pendingDirty && !force) return;
    const currentNow = now();
    if (!force && currentNow - lastPendingPersistAt < PERSIST_THROTTLE_MS) return;
    try {
      writeJsonAtomicSync(
        pendingPath,
        {
          appVersion: hostVersion,
          adaptedVersion: meta.adaptedVersion,
          count: pendingSet.size,
          updatedAt: currentNow,
          items: [...pendingSet],
        },
        true,
      );
      pendingDirty = false;
      lastPendingPersistAt = currentNow;
    } catch {}
  }

  function reloadMetaIfChangedOnDisk() {
    const sig = computeFileSig(metaPath);
    if (sig && sig !== lastMetaSig) {
      const disk = readJsonSafeSync(metaPath);
      if (disk && typeof disk.adaptedVersion === 'string' && disk.adaptedVersion.trim()) {
        meta = normalizeMeta(disk);
        lastMetaSig = sig;
        if (meta.adaptedVersion === hostVersion) {
          pendingSet.clear();
          pendingDirty = false;
          startFailed = false;
          lastError = '';
        }
      }
    }
  }

  function observeBundleHash(bundleHash) {
    if (!bundleHash) return;
    if (!lastKnownBundleHash) {
      lastKnownBundleHash = bundleHash;
      return;
    }
    if (bundleHash !== lastKnownBundleHash) {
      lastKnownBundleHash = bundleHash;
      if (hostVersion && (meta.updatingVersion === hostVersion || meta.updateStalled) && meta.adaptedVersion !== hostVersion) {
        pendingSet.clear();
        startFailed = false;
        lastError = '';
        saveMeta({
          adaptedVersion: hostVersion,
          updatingVersion: '',
          updateStalled: false,
        });
        persistPendingStrings(true);
      }
    }
  }

  async function pollUpdateStatus({ force = false } = {}) {
    reloadMetaIfChangedOnDisk();
    const isActivelyUpdating = Boolean(
      hostVersion &&
        meta.adaptedVersion !== hostVersion &&
        meta.updatingVersion === hostVersion &&
        meta.updateConversationId &&
        !launchingUpdate,
    );
    if (!isActivelyUpdating || pollingRunState) {
      return getRendererSyncPayload();
    }

    const currentNow = now();
    if (!force && currentNow - lastRunStatePollAt < runStatePollIntervalMs) {
      return getRendererSyncPayload();
    }

    const lsAddr = env.ANTIGRAVITY_LS_ADDRESS;
    const csrf = env.ANTIGRAVITY_CSRF_TOKEN;
    if (!lsAddr || !csrf) {
      return getRendererSyncPayload();
    }

    pollingRunState = true;
    lastRunStatePollAt = currentNow;
    try {
      const res = await fetchImpl(`http://${lsAddr}/product.v1.ConversationService/GetConversation`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'x-antigravity-csrf-token': csrf,
        },
        body: JSON.stringify({ conversationId: meta.updateConversationId }),
        signal: AbortSignal.timeout(5_000),
      });

      reloadMetaIfChangedOnDisk();
      if (meta.adaptedVersion === hostVersion) {
        return getRendererSyncPayload();
      }

      if (!res.ok) {
        lastError = `GetConversation HTTP ${res.status}`;
        saveMeta({ updatingVersion: '', updateStalled: true });
        return getRendererSyncPayload();
      }

      const data = await res.json();
      const runState = String(data?.conversation?.state?.runState || data?.state?.runState || '');
      if (runState !== 'RUN_STATE_RUNNING') {
        // Re-check disk in case apply_dict_patch.mjs just completed milliseconds before IDLE
        reloadMetaIfChangedOnDisk();
        if (meta.adaptedVersion !== hostVersion) {
          lastError = runState ? `会话状态已变更为 ${runState}` : '会话已结束';
          saveMeta({ updatingVersion: '', updateStalled: true });
        }
      }
    } catch (err) {
      reloadMetaIfChangedOnDisk();
      if (meta.adaptedVersion !== hostVersion) {
        lastError = String(err?.message || err);
        saveMeta({ updatingVersion: '', updateStalled: true });
      }
    } finally {
      pollingRunState = false;
    }

    return getRendererSyncPayload();
  }

  function reportRendererSnapshot({ appVersion, untranslated = [] } = {}) {
    reloadMetaIfChangedOnDisk();
    if (typeof appVersion === 'string' && appVersion.trim() && appVersion.trim() !== hostVersion) {
      const nextVer = appVersion.trim();
      if (hostVersion && nextVer !== meta.adaptedVersion && pendingSet.size > 0) {
        pendingSet.clear();
        pendingDirty = true;
      }
      hostVersion = nextVer;
      startFailed = false;
      lastError = '';
    }

    const mismatch = Boolean(hostVersion && meta.adaptedVersion && hostVersion !== meta.adaptedVersion);
    if (!mismatch) {
      return getRendererSyncPayload();
    }

    if (Array.isArray(untranslated)) {
      for (const raw of untranslated) {
        if (pendingSet.size >= MAX_PENDING_STRINGS) break;
        const s = typeof raw === 'string' ? raw.trim() : '';
        if (s && !pendingSet.has(s)) {
          pendingSet.add(s);
          pendingDirty = true;
        }
      }
      persistPendingStrings(false);
    }

    return getRendererSyncPayload();
  }

  function getRendererSyncPayload() {
    reloadMetaIfChangedOnDisk();
    const mismatch = Boolean(hostVersion && meta.adaptedVersion && hostVersion !== meta.adaptedVersion);
    const dismissed = mismatch && meta.dismissedVersion === hostVersion;
    const updating = mismatch && (launchingUpdate || meta.updatingVersion === hostVersion);
    const updateStalled = mismatch && !updating && meta.updateStalled === true;
    const items = [...pendingSet];
    const shouldShow = mismatch && !dismissed && (items.length > 0 || updating || updateStalled || startFailed);
    const showConversationId = updating || updateStalled ? meta.updateConversationId : '';

    return {
      mismatch,
      shouldShow,
      appVersion: hostVersion,
      adaptedVersion: meta.adaptedVersion,
      dismissed,
      updating,
      updateStalled,
      startFailed: mismatch && !updating && startFailed,
      lastError: mismatch && !updating ? lastError : '',
      updateConversationId: showConversationId,
      fallbackPrompt:
        mismatch && !updating && startFailed
          ? buildUpdatePrompt({
              containerDir,
              stateDir,
              hostVersion,
              adaptedVersion: meta.adaptedVersion,
              items,
              home,
              env,
            })
          : '',
      untranslatedCount: items.length,
      samples: items.slice(0, 4),
    };
  }

  async function handleRendererAction(action) {
    if (!action || typeof action !== 'object') return getRendererSyncPayload();

    if (action.type === 'dismiss' && hostVersion) {
      startFailed = false;
      lastError = '';
      saveMeta({
        dismissedVersion: hostVersion,
        updatingVersion: meta.updatingVersion === hostVersion ? '' : meta.updatingVersion,
        updateStalled: false,
      });
      return getRendererSyncPayload();
    }

    if (action.type === 'start-update' && hostVersion && !launchingUpdate && meta.updatingVersion !== hostVersion) {
      launchingUpdate = true;
      startFailed = false;
      lastError = '';
      try {
        persistPendingStrings(true);
        const createdId = await startBackgroundUpdateConversation({
          containerDir,
          stateDir,
          hostVersion,
          adaptedVersion: meta.adaptedVersion,
          items: [...pendingSet],
          productRoots,
          env,
          fetchImpl,
          home,
        });
        lastRunStatePollAt = now();
        saveMeta({
          updatingVersion: hostVersion,
          updateConversationId: createdId || '',
          updateStalled: false,
        });
      } catch (err) {
        startFailed = true;
        lastError = String(err?.message || err);
        saveMeta({
          updatingVersion: '',
          updateStalled: false,
        });
      } finally {
        launchingUpdate = false;
      }
      return getRendererSyncPayload();
    }

    return getRendererSyncPayload();
  }

  return {
    observeBundleHash,
    pollUpdateStatus,
    reportRendererSnapshot,
    getRendererSyncPayload,
    handleRendererAction,
  };
}

async function startBackgroundUpdateConversation({
  containerDir,
  stateDir,
  hostVersion,
  adaptedVersion,
  items,
  productRoots,
  env,
  fetchImpl,
  home,
}) {
  const lsAddr = env.ANTIGRAVITY_LS_ADDRESS;
  const csrf = env.ANTIGRAVITY_CSRF_TOKEN;
  if (!lsAddr || !csrf) {
    throw new Error('Missing ANTIGRAVITY_LS_ADDRESS or ANTIGRAVITY_CSRF_TOKEN');
  }

  const projectId = resolveWorkspaceProjectId(containerDir, productRoots, home);
  const promptText = buildUpdatePrompt({
    containerDir,
    stateDir,
    hostVersion,
    adaptedVersion,
    items,
    home,
    env,
  });

  const body = {
    title: `词库增量同步 v${hostVersion}（${items.length} 处新词）`,
    model: 'flash',
    tags: ['zh-dict-sync'],
    prompt: [{ text: promptText }],
    ...(projectId ? { projectId } : {}),
  };

  const res = await fetchImpl(`http://${lsAddr}/product.v1.ConversationService/CreateConversation`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Connect-Protocol-Version': '1',
      'x-antigravity-csrf-token': csrf,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) {
    throw new Error(`CreateConversation HTTP ${res.status}`);
  }
  const data = await res.json();
  const id = data?.conversation?.id;
  if (!id) throw new Error('CreateConversation returned no conversation id');
  return String(id);
}
