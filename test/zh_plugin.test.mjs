import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { writeFileAtomicSync, readJsonSafeSync } from '../antigravity-zh/sidecars/zh_cn/atomic_fs.mjs';
import {
  BUNDLE_CACHE_FILE_NAME,
  createBundleCompiler,
  LOCAL_DICT_FILE_NAME,
  LOCAL_PATTERNS_FILE_NAME,
} from '../antigravity-zh/sidecars/zh_cn/bundle_compiler.mjs';
import { mountZhCN } from '../antigravity-zh/sidecars/zh_cn/page_runtime.mjs';
import { filterMainWindowTargets, resolveVerifiedOrigin } from '../antigravity-zh/sidecars/zh_cn/zh_injector.mjs';
import { applyDictPatch } from '../antigravity-zh/sidecars/zh_cn/apply_dict_patch.mjs';
import {
  buildUpdatePrompt,
  createVersionSyncManager,
  DICT_BASELINE_VERSION,
  INLINE_CANDIDATE_LIMIT,
  PENDING_STRINGS_FILE_NAME,
  resolveWorkspaceProjectId,
  VERSION_META_FILE_NAME,
} from '../antigravity-zh/sidecars/zh_cn/version_sync.mjs';
import {
  coordinateColdStartDebugChannel,
  GUARD_FILE_NAME,
  parseWindowsProcesses,
  WORKER_LOG_NAME,
} from '../antigravity-zh/sidecars/zh_cn/debug_relaunch.mjs';
import {
  DEBUG_ARGS,
  resolveSafeCwd,
  runRelaunchWorker,
  stripHostEnv,
} from '../antigravity-zh/sidecars/zh_cn/relaunch_worker.mjs';
import { installPlugin, uninstallPlugin } from '../scripts/manage.mjs';
import { promoteLocalDict } from '../scripts/promote_local_dict.mjs';

const CONTAINER_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const STATE_DIR = join(CONTAINER_DIR, 'state');

function makeExternalTempDir() {
  mkdirSync(STATE_DIR, { recursive: true });
  return mkdtempSync(join(STATE_DIR, '.test-zh-'));
}

test('plugin directory strictly adheres to 0% 4x-rate-multiplier redline', () => {
  const pluginDir = join(CONTAINER_DIR, 'antigravity-zh');
  const items = readdirSync(pluginDir).sort();
  assert.deepEqual(items, ['logo.svg', 'plugin.json', 'sidecars']);
  for (const forbidden of ['agents', 'rules', 'skills', 'hooks.json', 'mcp_config.json']) {
    assert.equal(existsSync(join(pluginDir, forbidden)), false, `Forbidden item present: ${forbidden}`);
  }
});

test('writeFileAtomicSync replaces files atomically and leaves zero .tmp files in workspace', () => {
  const dir = makeExternalTempDir();
  try {
    const target = join(dir, 'sample.json');
    writeFileAtomicSync(target, '{"ok":true}\n');
    assert.deepEqual(readJsonSafeSync(target), { ok: true });
    const leftovers = readdirSync(dir).filter(name => name.endsWith('.tmp'));
    assert.deepEqual(leftovers, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createBundleCompiler compiles real zh_dict.json + zh_patterns.json and hot-reloads on edit', () => {
  const dir = makeExternalTempDir();
  try {
    const realCompiler = createBundleCompiler({
      containerDir: CONTAINER_DIR,
      stateDir: dir,
      statIntervalMs: 0,
    });
    const realBundle = realCompiler.getBundle(1001, true);
    assert.ok(realBundle);
    assert.ok(realBundle.dictCount >= 4000);
    assert.ok(realBundle.patternCount >= 800);
    assert.equal(realBundle.hash.length, 16);
    assert.equal(existsSync(join(dir, BUNDLE_CACHE_FILE_NAME)), true);

    const mockContainer = join(dir, 'mock-container');
    const mockState = join(dir, 'mock-state');
    mkdirSync(mockContainer, { recursive: true });
    writeFileSync(join(mockContainer, 'zh_dict.json'), JSON.stringify({ Settings: '设置' }), 'utf8');
    writeFileSync(join(mockContainer, 'zh_patterns.json'), JSON.stringify([['^Open (\\d+)$', '打开 $1']]), 'utf8');

    const compiler = createBundleCompiler({
      containerDir: mockContainer,
      stateDir: mockState,
      statIntervalMs: 0,
    });
    const b1 = compiler.getBundle(1, true);
    assert.equal(b1.dictCount, 1);

    writeFileSync(join(mockContainer, 'zh_dict.json'), '{broken json', 'utf8');
    const bBroken = compiler.getBundle(1, true);
    assert.equal(bBroken.hash, b1.hash);

    writeFileSync(join(mockContainer, 'zh_dict.json'), JSON.stringify({ Settings: '偏好设置', Close: '关闭' }), 'utf8');
    const b2 = compiler.getBundle(1, true);
    assert.notEqual(b2.hash, b1.hash);
    assert.equal(b2.dictCount, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('mountZhCN translates UI, mounts non-conflicting badge above settings-button on mismatch, and restores cleanly on dispose()', () => {
  class MockText {
    constructor(data) {
      this.nodeType = 3;
      this.data = data;
      this.parentNode = null;
      this.parentElement = null;
      this.nextSibling = null;
      this.isConnected = true;
    }
  }
  class MockElement {
    constructor(tagName, id = '') {
      this.nodeType = 1;
      this.tagName = tagName.toUpperCase();
      this.id = id;
      this.style = { cssText: '' };
      this.dataset = {};
      this.attrs = new Map();
      this.children = [];
      this.parentNode = null;
      this.parentElement = null;
      this.nextSibling = null;
      this.shadowRoot = null;
      this.isConnected = true;
    }
    get firstChild() {
      return this.children[0] || null;
    }
    get childNodes() {
      return this.children;
    }
    get nextElementSibling() {
      if (!this.parentElement) return null;
      const idx = this.parentElement.children.indexOf(this);
      return idx >= 0 ? this.parentElement.children[idx + 1] || null : null;
    }
    appendChild(child) {
      if (this.children.length > 0) {
        this.children[this.children.length - 1].nextSibling = child;
      }
      child.parentNode = this;
      child.parentElement = this;
      child.nextSibling = null;
      this.children.push(child);
      return child;
    }
    insertBefore(child, refNode) {
      const existingIdx = this.children.indexOf(child);
      if (existingIdx >= 0) this.children.splice(existingIdx, 1);
      const refIdx = this.children.indexOf(refNode);
      child.parentNode = this;
      child.parentElement = this;
      if (refIdx === -1) {
        this.children.push(child);
      } else {
        this.children.splice(refIdx, 0, child);
      }
      for (let i = 0; i < this.children.length; i++) {
        this.children[i].nextSibling = this.children[i + 1] || null;
      }
      return child;
    }
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
      this.parentNode = null;
      this.isConnected = false;
    }
    attachShadow() {
      const sr = {
        nodeType: 11,
        innerHTML: '',
        rowEl: { dataset: {}, innerHTML: '' },
        cardEl: { hidden: true, innerHTML: '', style: {}, querySelector: () => null, getBoundingClientRect: () => ({ height: 220 }) },
        querySelector(sel) {
          if (sel === '[data-el="row"]') return this.rowEl;
          if (sel === '[data-el="card"]') return this.cardEl;
          return null;
        },
      };
      this.shadowRoot = sr;
      return sr;
    }
    getBoundingClientRect() {
      return { left: 8, top: 900, right: 248, bottom: 932, width: 240, height: 32 };
    }
    setAttribute(k, v) {
      this.attrs.set(k, String(v));
    }
    getAttribute(k) {
      return this.attrs.has(k) ? this.attrs.get(k) : null;
    }
    removeAttribute(k) {
      this.attrs.delete(k);
    }
    hasAttribute(k) {
      return this.attrs.has(k);
    }
    matches(selector) {
      const parts = selector.split(',').map(s => s.trim());
      for (const p of parts) {
        if (p.startsWith('#') && this.id === p.slice(1)) return true;
        if (p === '[data-markdown-root]' && this.hasAttribute('data-markdown-root')) return true;
        if (p === '[data-agy-zh-skip]' && this.hasAttribute('data-agy-zh-skip')) return true;
        if (p.toUpperCase() === this.tagName) return true;
      }
      return false;
    }
    closest(selector) {
      let cur = this;
      while (cur && cur.nodeType === 1) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    contains(target) {
      let cur = target;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    set lang(v) {
      this.setAttribute('lang', v);
    }
    get lang() {
      return this.getAttribute('lang') || '';
    }
  }

  const docEl = new MockElement('html');
  docEl.setAttribute('lang', 'en');

  const footer = docEl.appendChild(new MockElement('div'));
  const settingsBtn = footer.appendChild(new MockElement('button'));
  settingsBtn.setAttribute('data-testid', 'settings-button');
  const settingsText = settingsBtn.appendChild(new MockText('Settings'));

  const newFeatureBtn = docEl.appendChild(new MockElement('button'));
  newFeatureBtn.appendChild(new MockText('Auto-compact threshold'));
  const properNounSpan = docEl.appendChild(new MockElement('span'));
  properNounSpan.appendChild(new MockText('Gemini 4 Carbon'));

  const miniBarHost = docEl.appendChild(new MockElement('div', 'agy-mini-bar-auto-host'));
  const miniShadow = { nodeType: 11, children: [new MockElement('span')] };
  const miniBarText = miniShadow.children[0].appendChild(new MockText('Settings'));
  miniBarHost.shadowRoot = miniShadow;

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevLocation = globalThis.location;
  const prevMutationObserver = globalThis.MutationObserver;
  const prevNodeFilter = globalThis.NodeFilter;
  const origArrayMap = Array.prototype.map;

  let activeDialog = null;
  globalThis.window = globalThis;
  globalThis.__APP_CONFIG__ = { appVersion: '2.37.0' };
  globalThis.location = { pathname: '/c/demo' };
  globalThis.NodeFilter = { SHOW_ELEMENT: 1, SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 };
  globalThis.MutationObserver = class {
    observe() {}
    disconnect() {}
  };
  globalThis.document = {
    documentElement: docEl,
    addEventListener() {},
    removeEventListener() {},
    createElement: tag => new MockElement(tag),
    querySelector(sel) {
      if (sel === '[data-testid="settings-button"]') return settingsBtn;
      if (sel === '[role="dialog"]') return activeDialog;
      return null;
    },
    createTreeWalker(root, whatToShow, filter) {
      const list = [];
      function collect(node) {
        for (const child of node.children || []) {
          if (child.nodeType === 1) {
            const verdict = filter?.acceptNode ? filter.acceptNode(child) : 1;
            if (verdict === 2) continue;
            if (whatToShow & 1) list.push(child);
            collect(child);
          } else if (child.nodeType === 3 && (whatToShow & 4)) {
            list.push(child);
          }
        }
      }
      collect(root);
      let idx = -1;
      return {
        currentNode: null,
        nextNode() {
          idx++;
          if (idx >= list.length) return null;
          this.currentNode = list[idx];
          return this.currentNode;
        },
      };
    },
  };

  try {
    mountZhCN(100, 'hash_v1', { Settings: '设置' }, []);
    assert.equal(settingsText.data, '设置');
    assert.equal(miniBarText.data, 'Settings');

    globalThis.__agyZhCN.syncVersionState(
      {
        mismatch: true,
        shouldShow: true,
        appVersion: '2.37.0',
        adaptedVersion: '2.36.0',
        updating: false,
        updateStalled: true,
        updateConversationId: 'conv-stalled-1',
        untranslatedCount: 1,
        samples: ['Auto-compact threshold'],
      },
      100,
    );

    const st = globalThis.__agyZhCN.readState(100);
    assert.equal(st.appVersion, '2.37.0');
    assert.deepEqual(st.newUntranslated, ['Auto-compact threshold']);

    // Verify badge sits inside footer strictly BEFORE settingsBtn (0% overlap on Settings!)
    assert.equal(footer.children.length, 2);
    assert.equal(footer.children[0].id, 'agy-zh-update-host');
    assert.equal(footer.children[1], settingsBtn);

    // Open card via row click and verify stalled state renders "查看同步会话" + "重试后台更新"
    const hostShadow = footer.children[0].shadowRoot;
    hostShadow.rowEl.onclick({ stopPropagation() {} });
    assert.ok(hostShadow.cardEl.innerHTML.includes('查看同步会话'));
    assert.ok(hostShadow.cardEl.innerHTML.includes('重试后台更新'));

    // Start failure state renders "复制同步指令" fallback button
    globalThis.__agyZhCN.syncVersionState(
      {
        mismatch: true,
        shouldShow: true,
        appVersion: '2.37.0',
        adaptedVersion: '2.36.0',
        updating: false,
        updateStalled: false,
        startFailed: true,
        fallbackPrompt: 'test fallback prompt',
        untranslatedCount: 1,
      },
      100,
    );
    assert.ok(hostShadow.cardEl.innerHTML.includes('复制同步指令'));

    // Settings dialog auto-hides the update widget
    activeDialog = new MockElement('div');
    globalThis.__agyZhCN.syncVersionState(
      { mismatch: true, shouldShow: true, appVersion: '2.37.0', adaptedVersion: '2.36.0', untranslatedCount: 1 },
      100,
    );
    assert.equal(footer.children.length, 1);
    assert.equal(footer.children[0], settingsBtn);

    globalThis.__agyZhCN.dispose();
    assert.equal(settingsText.data, 'Settings');
    assert.equal(Array.prototype.map, origArrayMap);
  } finally {
    delete globalThis.__agyZhCN;
    delete globalThis.__APP_CONFIG__;
    Array.prototype.map = origArrayMap;
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.location = prevLocation;
    globalThis.MutationObserver = prevMutationObserver;
    globalThis.NodeFilter = prevNodeFilter;
  }
});

test('missing state/version-meta.json strictly initializes from dictionary baseline version, NEVER hostVersion', () => {
  const dir = makeExternalTempDir();
  try {
    const manager = createVersionSyncManager({
      containerDir: CONTAINER_DIR,
      stateDir: dir,
      productRoots: [],
      dictBaselineVersion: '2.36.0',
      initialHostVersion: '2.39.0', // Client is already ahead when state/ is missing!
    });

    const meta = readJsonSafeSync(join(dir, VERSION_META_FILE_NAME));
    assert.equal(meta.adaptedVersion, '2.36.0');
    assert.notEqual(meta.adaptedVersion, '2.39.0');

    const payload = manager.getRendererSyncPayload();
    assert.equal(payload.adaptedVersion, '2.36.0');
    assert.equal(payload.appVersion, '2.39.0');
    assert.equal(payload.mismatch, true);
    assert.equal(DICT_BASELINE_VERSION, '2.36.0');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('GetConversation runState polling prevents deadlock on IDLE/error and CreateConversation failure exposes fallbackPrompt', async () => {
  const dir = makeExternalTempDir();
  try {
    let clock = 1_800_000_000_000;
    let nextRunState = 'RUN_STATE_RUNNING';
    let failGetConversation = false;
    let failCreateConversation = true;
    let getCalls = 0;

    const manager = createVersionSyncManager({
      containerDir: CONTAINER_DIR,
      stateDir: dir,
      productRoots: [],
      dictBaselineVersion: '2.36.0',
      initialHostVersion: '2.37.0',
      now: () => clock,
      runStatePollIntervalMs: 5_000,
      env: {
        ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:5387',
        ANTIGRAVITY_CSRF_TOKEN: 'test-csrf',
      },
      fetchImpl: async (url, init) => {
        if (url.endsWith('/CreateConversation')) {
          if (failCreateConversation) {
            return { ok: false, status: 503, async json() { return {}; } };
          }
          return {
            ok: true,
            async json() {
              return { conversation: { id: 'conv-sync-237' } };
            },
          };
        }
        if (url.endsWith('/GetConversation')) {
          getCalls++;
          assert.equal(init.headers['Connect-Protocol-Version'], '1');
          assert.equal(init.headers['x-antigravity-csrf-token'], 'test-csrf');
          if (failGetConversation) {
            return { ok: false, status: 404, async json() { return {}; } };
          }
          return {
            ok: true,
            async json() {
              return { conversation: { id: 'conv-sync-237', state: { runState: nextRunState } } };
            },
          };
        }
        throw new Error(`Unexpected URL ${url}`);
      },
    });

    manager.reportRendererSnapshot({
      appVersion: '2.37.0',
      untranslated: ['Auto-compact threshold', 'Resume background tasks'],
    });

    // 1) CreateConversation RPC fails -> startFailed=true & fallbackPrompt populated for clipboard copy
    const failedState = await manager.handleRendererAction({ type: 'start-update', version: '2.37.0' });
    assert.equal(failedState.updating, false);
    assert.equal(failedState.startFailed, true);
    assert.ok(failedState.fallbackPrompt.includes('apply_dict_patch.mjs'));
    assert.ok(failedState.fallbackPrompt.includes('Auto-compact threshold'));

    // 2) Retry succeeds -> enters updating state
    failCreateConversation = false;
    const runningState = await manager.handleRendererAction({ type: 'start-update', version: '2.37.0' });
    assert.equal(runningState.updating, true);
    assert.equal(runningState.startFailed, false);
    assert.equal(runningState.updateConversationId, 'conv-sync-237');

    // 3) Throttled poll (< 5s) does NOT call GetConversation
    clock += 2_000;
    await manager.pollUpdateStatus();
    assert.equal(getCalls, 0);

    // 4) Poll after 5s with RUN_STATE_RUNNING stays updating=true
    clock += 4_000;
    const stillRunning = await manager.pollUpdateStatus();
    assert.equal(getCalls, 1);
    assert.equal(stillRunning.updating, true);
    assert.equal(stillRunning.updateStalled, false);

    // 5) Poll after another 5s when session becomes RUN_STATE_IDLE without advancing adaptedVersion -> unlocks!
    clock += 5_500;
    nextRunState = 'RUN_STATE_IDLE';
    const stalled = await manager.pollUpdateStatus();
    assert.equal(getCalls, 2);
    assert.equal(stalled.updating, false);
    assert.equal(stalled.updateStalled, true);
    assert.equal(stalled.updateConversationId, 'conv-sync-237');
    assert.equal(stalled.shouldShow, true);

    // 6) Retry again then simulate deleted conversation (HTTP 404) -> also unlocks cleanly to updateStalled!
    await manager.handleRendererAction({ type: 'start-update', version: '2.37.0' });
    clock += 6_000;
    failGetConversation = true;
    const errStalled = await manager.pollUpdateStatus();
    assert.equal(errStalled.updating, false);
    assert.equal(errStalled.updateStalled, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('resolveWorkspaceProjectId finds project beyond 200 newer rows and buildUpdatePrompt uses absolute paths + inlined items', () => {
  const dir = makeExternalTempDir();
  try {
    const fakeWorkspace = join(dir, 'my-zh-project');
    mkdirSync(fakeWorkspace, { recursive: true });
    const targetUri = pathToFileURL(resolve(fakeWorkspace)).href;

    const dbPath = join(dir, 'conversation_summaries.db');
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        workspace_uris TEXT NOT NULL,
        last_modified_time INTEGER NOT NULL
      );
    `);
    const ins = db.prepare(
      'INSERT INTO conversation_summaries (conversation_id, project_id, workspace_uris, last_modified_time) VALUES (?, ?, ?, ?)',
    );
    // Insert target project at timestamp 1 (older than 250 newer unrelated conversations!)
    ins.run('old-zh-conv', 'proj-target-zh-999', JSON.stringify([targetUri]), 1);
    for (let i = 0; i < 250; i++) {
      ins.run(`other-${i}`, `proj-other-${i}`, JSON.stringify([`file:///other/repo-${i}`]), 1000 + i);
    }
    db.close();

    const foundId = resolveWorkspaceProjectId(fakeWorkspace, [dir]);
    assert.equal(foundId, 'proj-target-zh-999');

    // Verify buildUpdatePrompt uses absolute paths and inlines up to INLINE_CANDIDATE_LIMIT (70) items
    const manyItems = Array.from({ length: 85 }, (_, i) => `Untranslated Label ${i + 1}`);
    const prompt = buildUpdatePrompt({
      containerDir: fakeWorkspace,
      stateDir: join(fakeWorkspace, 'state'),
      hostVersion: '2.37.0',
      adaptedVersion: '2.36.0',
      items: manyItems,
    });
    assert.ok(prompt.includes(resolve(fakeWorkspace, 'zh_dict.json')));
    assert.ok(prompt.includes(resolve(fakeWorkspace, 'zh_patterns.json')));
    assert.ok(prompt.includes(resolve(fakeWorkspace, 'state', PENDING_STRINGS_FILE_NAME)));
    assert.ok(prompt.includes(resolve(fakeWorkspace, 'antigravity-zh', 'sidecars', 'zh_cn', 'apply_dict_patch.mjs')));
    assert.ok(prompt.includes(`Untranslated Label ${INLINE_CANDIDATE_LIMIT}`));
    assert.equal(prompt.includes(`Untranslated Label ${INLINE_CANDIDATE_LIMIT + 1}`), false);
    assert.ok(prompt.includes('其余 15 条'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('applyDictPatch merges valid patches atomically, rejects illegal regex without corrupting files, and advances version on 0 additions', () => {
  const dir = makeExternalTempDir();
  try {
    const mockRoot = join(dir, 'root');
    const mockState = join(mockRoot, 'state');
    const mockBaseline = join(dir, 'dict_baseline.json');
    mkdirSync(mockState, { recursive: true });

    const origDictRaw = `${JSON.stringify({ Settings: '设置' }, null, 2)}\n`;
    const origPatRaw = `${JSON.stringify([['^Open (\\d+)$', '打开 $1']], null, 2)}\n`;
    writeFileSync(join(mockRoot, 'zh_dict.json'), origDictRaw, 'utf8');
    writeFileSync(join(mockRoot, 'zh_patterns.json'), origPatRaw, 'utf8');
    writeFileSync(mockBaseline, JSON.stringify({ adaptedVersion: '2.36.0' }), 'utf8');
    writeFileSync(
      join(mockState, VERSION_META_FILE_NAME),
      JSON.stringify({ adaptedVersion: '2.36.0', updatingVersion: '2.37.0', updateStalled: false }),
      'utf8',
    );
    writeFileSync(
      join(mockState, PENDING_STRINGS_FILE_NAME),
      JSON.stringify({ items: ['Auto-compact threshold'] }),
      'utf8',
    );

    // 1) Illegal regex must throw AND leave every file untouched
    assert.throws(
      () =>
        applyDictPatch(
          {
            dict: { 'New Label': '新标签' },
            patterns: [['[unclosed-regex', '无效']],
            adaptedVersion: '2.37.0',
          },
          { containerDir: mockRoot, stateDir: mockState, baselinePath: mockBaseline, target: 'base' },
        ),
      /Invalid RegExp/,
    );
    assert.equal(readFileSync(join(mockRoot, 'zh_dict.json'), 'utf8'), origDictRaw);
    assert.equal(readFileSync(join(mockRoot, 'zh_patterns.json'), 'utf8'), origPatRaw);
    assert.equal(readJsonSafeSync(join(mockState, VERSION_META_FILE_NAME)).adaptedVersion, '2.36.0');

    // 2) Default target='local' writes to gitignored state/local_* without touching tracked base files
    const resLocal = applyDictPatch(
      {
        dict: { 'Auto-compact threshold': '自动压缩阈值' },
        patterns: [['^Synced (\\d+) items$', '已同步 $1 项']],
        adaptedVersion: '2.37.0',
      },
      { containerDir: mockRoot, stateDir: mockState, baselinePath: mockBaseline },
    );
    assert.equal(resLocal.target, 'local');
    assert.equal(resLocal.dictAdded, 1);
    assert.equal(resLocal.patternsAdded, 1);
    assert.equal(readFileSync(join(mockRoot, 'zh_dict.json'), 'utf8'), origDictRaw);
    assert.equal(readFileSync(join(mockRoot, 'zh_patterns.json'), 'utf8'), origPatRaw);
    assert.equal(readJsonSafeSync(join(mockState, LOCAL_DICT_FILE_NAME))['Auto-compact threshold'], '自动压缩阈值');
    assert.equal(readJsonSafeSync(join(mockState, LOCAL_PATTERNS_FILE_NAME)).length, 1);
    assert.equal(readJsonSafeSync(join(mockState, VERSION_META_FILE_NAME)).adaptedVersion, '2.37.0');
    assert.equal(readJsonSafeSync(join(mockState, VERSION_META_FILE_NAME)).updatingVersion, '');
    assert.deepEqual(readJsonSafeSync(join(mockState, PENDING_STRINGS_FILE_NAME)).items, []);
    assert.equal(readJsonSafeSync(mockBaseline).adaptedVersion, '2.36.0');

    // Verify layered bundle compiler merges base + local overlay cleanly
    const layeredCompiler = createBundleCompiler({
      containerDir: mockRoot,
      stateDir: mockState,
      statIntervalMs: 0,
    });
    const layeredBundle = layeredCompiler.getBundle(1, true);
    assert.equal(layeredBundle.dictCount, 2);
    assert.equal(layeredBundle.patternCount, 2);
    assert.equal(layeredBundle.localDictCount, 1);
    assert.equal(layeredBundle.localPatternCount, 1);

    // Promote local overlay into tracked base files + baseline and clear local overlay
    const promoted = promoteLocalDict({
      containerDir: mockRoot,
      stateDir: mockState,
      baselinePath: mockBaseline,
    });
    assert.equal(promoted.dictAdded, 1);
    assert.equal(promoted.patternsAdded, 1);
    assert.equal(promoted.clearedLocalOverlay, true);
    assert.equal(readJsonSafeSync(join(mockRoot, 'zh_dict.json'))['Auto-compact threshold'], '自动压缩阈值');
    assert.equal(readJsonSafeSync(join(mockRoot, 'zh_patterns.json')).length, 2);
    assert.equal(readJsonSafeSync(mockBaseline).adaptedVersion, '2.37.0');
    assert.equal(existsSync(join(mockState, LOCAL_DICT_FILE_NAME)), false);
    assert.equal(existsSync(join(mockState, LOCAL_PATTERNS_FILE_NAME)), false);
    assert.deepEqual(readdirSync(mockRoot).filter(n => n.endsWith('.tmp')), []);
    assert.deepEqual(readdirSync(mockState).filter(n => n.endsWith('.tmp')), []);

    // 3) Zero additions (e.g. all captured items were proper nouns) still advances version & clears pending items!
    writeFileSync(
      join(mockState, PENDING_STRINGS_FILE_NAME),
      JSON.stringify({ items: ['Some Proper Noun'] }),
      'utf8',
    );
    const resZero = applyDictPatch(
      { dict: {}, patterns: [], adaptedVersion: '2.38.0' },
      { containerDir: mockRoot, stateDir: mockState, baselinePath: mockBaseline, target: 'base' },
    );
    assert.equal(resZero.dictAdded, 0);
    assert.equal(resZero.patternsAdded, 0);
    assert.equal(resZero.adaptedVersion, '2.38.0');
    assert.equal(readJsonSafeSync(join(mockState, VERSION_META_FILE_NAME)).adaptedVersion, '2.38.0');
    assert.deepEqual(readJsonSafeSync(join(mockState, PENDING_STRINGS_FILE_NAME)).items, []);
    assert.equal(readJsonSafeSync(mockBaseline).adaptedVersion, '2.38.0');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('resolveVerifiedOrigin & filterMainWindowTargets strictly accept main window and reject plugin:// & data: pages', () => {
  const dir = makeExternalTempDir();
  try {
    const daemonDir = join(dir, 'daemon');
    mkdirSync(daemonDir, { recursive: true });
    writeFileSync(
      join(daemonDir, 'hub_5387.json'),
      JSON.stringify({ httpPort: 5387, httpsPort: 59123 }),
      'utf8',
    );

    const verifiedOrigin = resolveVerifiedOrigin([dir], { ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:5387' });
    assert.equal(verifiedOrigin, 'https://127.0.0.1:59123');

    const targets = [
      {
        id: 'main-win-1',
        type: 'page',
        url: 'https://127.0.0.1:59123/c/12345678-1234-1234-1234-123456789abc',
        webSocketDebuggerUrl: 'ws://127.0.0.1:61000/devtools/page/main-win-1',
      },
      {
        id: 'plugin-iframe',
        type: 'iframe',
        url: 'plugin://peer-extension/index.html',
        webSocketDebuggerUrl: 'ws://127.0.0.1:61000/devtools/page/plugin-iframe',
      },
      {
        id: 'aux-passkeys',
        type: 'page',
        url: 'data:text/html;charset=utf-8,%3C!DOCTYPE%20html%3E%0A%3Chtml%20lang%3D%22en%22%3E%3Chead%3E%3Ctitle%3EPasskeys%3C%2Ftitle%3E',
        webSocketDebuggerUrl: 'ws://127.0.0.1:61000/devtools/page/aux-passkeys',
      },
    ];

    const matched = filterMainWindowTargets(targets, { port: 61000, verifiedOrigin });
    assert.equal(matched.length, 1);
    assert.equal(matched[0].id, 'main-win-1');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('coordinateColdStartDebugChannel reuses ready port/flag and yields to peer plugin lock without race', async () => {
  const dir = makeExternalTempDir();
  try {
    const ownState = join(dir, 'own-state');
    const peerState = join(dir, 'peer-state');
    const portFile = join(dir, 'DevToolsActivePort');
    mkdirSync(ownState, { recursive: true });
    mkdirSync(peerState, { recursive: true });

    writeFileSync(portFile, '61234\n/devtools/browser/abc\n', 'utf8');
    const portReady = await coordinateColdStartDebugChannel({
      stateDir: ownState,
      portFile,
      spawnImpl: () => {
        throw new Error('must not spawn when port file is ready');
      },
    });
    assert.equal(portReady.scheduled, false);
    assert.equal(portReady.reason, 'port-file-ready');
    rmSync(portFile, { force: true });

    const fakeNow = 1_795_960_000_000;
    writeFileSync(
      join(peerState, GUARD_FILE_NAME),
      JSON.stringify({ lastAt: fakeNow - 750, lastReason: 'auto', pids: [70002] }),
      'utf8',
    );
    const peerYield = await coordinateColdStartDebugChannel({
      stateDir: ownState,
      peerStateDirs: [peerState],
      portFile,
      platform: 'darwin',
      now: () => fakeNow,
      execFileImpl: async () => ({
        stdout: '70002 00:02 /Applications/Antigravity.app/Contents/MacOS/Antigravity\n',
        stderr: '',
      }),
      existsSyncImpl: () => true,
    });
    assert.equal(peerYield.scheduled, false);
    assert.equal(peerYield.reason, 'peer-relaunch-active');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('runRelaunchWorker scrubs host env, spawns with cwd="/", and writes atomic ring log', async () => {
  const dir = makeExternalTempDir();
  try {
    assert.deepEqual(
      stripHostEnv({
        PATH: '/usr/bin',
        ELECTRON_RUN_AS_NODE: '1',
        NODE_OPTIONS: '--inspect',
        ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:5000',
        AGY_FOO: 'bar',
      }),
      { PATH: '/usr/bin' },
    );

    const logFile = join(dir, WORKER_LOG_NAME);
    let checks = 0;
    const spawned = [];
    const res = await runRelaunchWorker(
      {
        platform: 'darwin',
        targetPath: '/Applications/Antigravity.app',
        pids: [88888],
        debugArgs: DEBUG_ARGS,
        extraArgs: ['/path/to/antigravity-zh'],
        logFile,
        reason: 'auto',
      },
      {
        killImpl: () => {},
        isPidAliveImpl: () => ++checks < 2,
        sleepImpl: async () => {},
        lockDrainMaxMs: 0,
        spawnImpl: (cmd, args, opts) => {
          spawned.push({ cmd, args, opts });
          const emitter = new EventEmitter();
          emitter.unref = () => {};
          queueMicrotask(() => emitter.emit('exit', 0, null));
          return emitter;
        },
        env: { PATH: '/usr/bin', ELECTRON_RUN_AS_NODE: '1', ANTIGRAVITY_CSRF_TOKEN: 'secret' },
      },
    );

    assert.equal(res.launched, true);
    assert.equal(spawned[0].opts.cwd, '/');
    assert.equal(spawned[0].opts.env.ELECTRON_RUN_AS_NODE, undefined);
    const logEntry = JSON.parse(readFileSync(logFile, 'utf8').trim());
    assert.equal(logEntry.outcome, 'launched');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Windows process parsing, graceful taskkill relaunch, and cross-platform manage.mjs install/uninstall work cleanly', async () => {
  const dir = makeExternalTempDir();
  try {
    const fakeNow = 1_795_960_010_000;
    const winJson = JSON.stringify([
      {
        ProcessId: 4012,
        CreationDate: `/Date(${fakeNow - 4_000})/`,
        ExecutablePath: 'C:\\Users\\demo\\AppData\\Local\\Programs\\Antigravity\\Antigravity.exe',
        CommandLine: '"C:\\Users\\demo\\AppData\\Local\\Programs\\Antigravity\\Antigravity.exe"',
      },
      {
        ProcessId: 4099,
        CreationDate: `/Date(${fakeNow - 3_000})/`,
        ExecutablePath: 'C:\\Users\\demo\\AppData\\Local\\Programs\\Antigravity\\Antigravity.exe',
        CommandLine: '"C:\\Users\\demo\\AppData\\Local\\Programs\\Antigravity\\Antigravity.exe" --type=renderer',
      },
    ]);
    const parsed = parseWindowsProcesses(winJson, fakeNow);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].pid, 4012);
    assert.equal(parsed[0].uptimeSec, 4);
    assert.equal(resolveSafeCwd('win32', { SystemRoot: 'C:\\Windows' }, 'C:\\Users\\demo'), 'C:\\Windows');

    const quitPids = [];
    const spawned = [];
    let checks = 0;
    const winRes = await runRelaunchWorker(
      {
        platform: 'win32',
        targetPath: 'C:\\Users\\demo\\AppData\\Local\\Programs\\Antigravity\\Antigravity.exe',
        pids: [4012],
        debugArgs: DEBUG_ARGS,
        logFile: join(dir, WORKER_LOG_NAME),
        reason: 'auto',
      },
      {
        gracefulWinQuitImpl: async pid => {
          quitPids.push(pid);
        },
        isPidAliveImpl: () => ++checks < 2,
        sleepImpl: async () => {},
        postExitSettleMs: 0,
        earlyExitWindowMs: 1,
        env: { SystemRoot: 'C:\\Windows', ELECTRON_RUN_AS_NODE: '1' },
        spawnImpl: (cmd, args, opts) => {
          spawned.push({ cmd, args, opts });
          const emitter = new EventEmitter();
          emitter.unref = () => {};
          return emitter;
        },
      },
    );
    assert.equal(winRes.launched, true);
    assert.deepEqual(quitPids, [4012]);
    assert.equal(spawned[0].cmd, 'C:\\Users\\demo\\AppData\\Local\\Programs\\Antigravity\\Antigravity.exe');
    assert.equal(spawned[0].opts.cwd, 'C:\\Windows');

    // Cross-platform manage.mjs install & uninstall idempotency in isolated mock home
    const mockHome = join(dir, 'mock-home');
    const mockRepo = join(dir, 'mock-repo');
    const mockState = join(mockRepo, 'state');
    mkdirSync(mockRepo, { recursive: true });
    writeFileSync(join(mockRepo, 'zh_dict.json'), JSON.stringify({ Settings: '设置' }), 'utf8');
    writeFileSync(join(mockRepo, 'zh_patterns.json'), JSON.stringify([]), 'utf8');

    const ins1 = installPlugin({ containerDir: mockRepo, stateDir: mockState, home: mockHome });
    assert.equal(ins1.registered, true);
    assert.equal(ins1.dictCount, 1);
    const ins2 = installPlugin({ containerDir: mockRepo, stateDir: mockState, home: mockHome });
    assert.equal(ins2.registered, false);
    assert.equal(ins2.alreadyRegistered, true);

    const unins = uninstallPlugin({ containerDir: mockRepo, stateDir: mockState, home: mockHome });
    assert.equal(unins.removed, true);
    assert.equal(existsSync(mockState), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
