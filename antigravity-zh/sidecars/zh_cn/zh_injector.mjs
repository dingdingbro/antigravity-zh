import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

const INTERVAL_MS = 1_200;
const LIST_CACHE_MS = 3_000;
const INSTANCE_TS = Date.now();

export function getPortFilePath(env = process.env, platform = process.platform, home = homedir()) {
  if (platform === 'darwin') {
    return join(home, 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort');
  }
  if (platform === 'win32') {
    return join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'Antigravity', 'DevToolsActivePort');
  }
  return join(env.XDG_CONFIG_HOME || join(home, '.config'), 'Antigravity', 'DevToolsActivePort');
}

export function resolveProductRoots(env = process.env, home = homedir()) {
  const roots = [];
  const dataDir = env.ANTIGRAVITY_EXECUTABLE_DATA_DIR;
  if (dataDir) {
    const resolved = resolve(dataDir);
    for (let dir = resolved; dir !== dirname(dir); dir = dirname(dir)) {
      if (basename(dir) === 'sidecar_data') {
        roots.push(dirname(dir));
        break;
      }
    }
  }
  for (const product of ['antigravity', 'antigravity-ide', 'antigravity-cli']) {
    const candidate = join(home, '.gemini', product);
    if (!roots.includes(candidate)) roots.push(candidate);
  }
  return roots;
}

export function resolveVerifiedOrigin(productRoots = resolveProductRoots(), env = process.env) {
  const address = env.ANTIGRAVITY_LS_ADDRESS;
  const match = /^(127\.0\.0\.1|localhost):([1-9]\d{0,4})$/.exec(address || '');
  if (!match) return null;
  const httpPort = Number(match[2]);
  for (const root of productRoots) {
    try {
      const hubPath = join(root, 'daemon', `hub_${httpPort}.json`);
      if (!statSync(hubPath, { throwIfNoEntry: false })?.isFile()) continue;
      const hub = JSON.parse(readFileSync(hubPath, 'utf8'));
      if (
        hub?.httpPort === httpPort &&
        Number.isInteger(hub.httpsPort) &&
        hub.httpsPort > 0 &&
        hub.httpsPort <= 65535
      ) {
        return new URL(`https://127.0.0.1:${hub.httpsPort}`).origin;
      }
    } catch {}
  }
  return null;
}

export function filterMainWindowTargets(targets, { port, verifiedOrigin }) {
  if (!Array.isArray(targets) || !verifiedOrigin) return [];
  const wsOrigin = new URL(`ws://127.0.0.1:${Number(port)}`).origin;
  return targets.filter(t => {
    if (
      t?.type !== 'page' ||
      typeof t.id !== 'string' ||
      !t.id ||
      !URL.canParse(t.url) ||
      !URL.canParse(t.webSocketDebuggerUrl)
    ) {
      return false;
    }
    const pageUrl = new URL(t.url);
    if (pageUrl.origin !== verifiedOrigin) return false;
    const wsUrl = new URL(t.webSocketDebuggerUrl);
    return wsUrl.origin === wsOrigin && wsUrl.pathname === `/devtools/page/${t.id}`;
  });
}

/**
 * Start loopback CDP injector strictly scoped to the verified Antigravity main window(s).
 */
export function startZhInjector(bundleCompiler, options = {}) {
  const owner = options.instanceTs ?? INSTANCE_TS;
  const productRoots = options.productRoots ?? resolveProductRoots(options.env);
  const versionSync = options.versionSync ?? null;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const WebSocketImpl = options.WebSocketImpl ?? globalThis.WebSocket;
  const sockets = new Map();

  let cachedPages = [];
  let lastListAt = 0;
  let stopped = false;
  let busy = false;
  let status = 'starting';
  let lastError = '';
  let verifiedOrigin = null;

  const retire = (entry, id) => {
    if (entry.closed) return;
    entry.closed = true;
    for (const cb of entry.pending.values()) cb(undefined);
    entry.pending.clear();
    try { entry.ws.close(); } catch {}
    if (sockets.get(id) === entry) sockets.delete(id);
  };

  const command = (entry, method, params = {}) =>
    new Promise(resolvePromise => {
      if (entry.ws.readyState !== 1) return resolvePromise(undefined);
      const id = entry.nextId++;
      const timer = setTimeout(() => {
        entry.pending.delete(id);
        resolvePromise(undefined);
      }, 3_000);
      entry.pending.set(id, msg => {
        clearTimeout(timer);
        resolvePromise(msg?.result);
      });
      try {
        entry.ws.send(JSON.stringify({ id, method, params }));
      } catch {
        clearTimeout(timer);
        entry.pending.delete(id);
        resolvePromise(undefined);
      }
    });

  const evaluate = async (entry, context, expression) => {
    if (!context || context !== entry.context) return undefined;
    const res = await command(entry, 'Runtime.evaluate', {
      uniqueContextId: context,
      expression,
      returnByValue: true,
    });
    return res?.result?.value;
  };

  const connect = async target => {
    const ws = new WebSocketImpl(target.webSocketDebuggerUrl);
    const entry = {
      ws,
      pending: new Map(),
      nextId: 1,
      origin: new URL(target.url).origin,
      frameId: null,
      context: null,
      preloadId: null,
      preloadHash: '',
      lastVersionSyncJson: '',
      stats: { textCount: 0, attrCount: 0 },
      closed: false,
    };

    await new Promise((resolvePromise, rejectPromise) => {
      const fail = msg => {
        clearTimeout(t);
        retire(entry, target.id);
        rejectPromise(new Error(msg));
      };
      const t = setTimeout(() => fail('ws timeout'), 3_000);
      ws.onopen = () => {
        clearTimeout(t);
        resolvePromise();
      };
      ws.onerror = () => fail('ws error');
    });

    if (stopped) {
      retire(entry, target.id);
      throw new Error('stopped');
    }

    ws.onmessage = ev => {
      try {
        const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data));
        if (msg.method === 'Runtime.executionContextCreated') {
          const ctx = msg.params?.context;
          if (ctx?.auxData?.isDefault && ctx.auxData.frameId === entry.frameId) {
            entry.context = ctx.origin === entry.origin ? ctx.uniqueId : null;
            entry.lastVersionSyncJson = '';
          }
        } else if (
          msg.method === 'Runtime.executionContextsCleared' ||
          (msg.method === 'Runtime.executionContextDestroyed' &&
            msg.params?.executionContextUniqueId === entry.context)
        ) {
          entry.context = null;
          entry.lastVersionSyncJson = '';
        }
        const cb = entry.pending.get(msg.id);
        if (cb) {
          entry.pending.delete(msg.id);
          cb(msg);
        }
      } catch {}
    };
    ws.onerror = ws.onclose = () => retire(entry, target.id);
    sockets.set(target.id, entry);

    await command(entry, 'Page.enable', {});
    const tree = await command(entry, 'Page.getFrameTree', {});
    entry.frameId = tree?.frameTree?.frame?.id;
    if (!entry.frameId || !(await command(entry, 'Runtime.enable', {}))) {
      retire(entry, target.id);
      throw new Error('Runtime.enable failed');
    }
    return entry;
  };

  const listPages = async () => {
    const now = Date.now();
    if (lastListAt && now - lastListAt < LIST_CACHE_MS && status === 'ok') {
      return cachedPages;
    }

    const portPath = options.portFile || getPortFilePath(options.env);
    let port;
    try {
      if (!existsSync(portPath)) {
        status = 'port-missing';
        return [];
      }
      port = readFileSync(portPath, 'utf8').split(/\r?\n/)[0].trim();
    } catch {
      status = 'port-missing';
      return [];
    }

    if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
      status = 'port-invalid';
      return [];
    }

    verifiedOrigin = options.verifiedOrigin || resolveVerifiedOrigin(productRoots, options.env);
    if (!verifiedOrigin) {
      status = 'origin-unverified';
      return [];
    }

    try {
      const res = await fetchImpl(`http://127.0.0.1:${port}/json/list`, {
        signal: AbortSignal.timeout(3_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const targets = await res.json();
      cachedPages = filterMainWindowTargets(targets, { port, verifiedOrigin });

      lastListAt = now;
      status = cachedPages.length ? 'ok' : 'no-page';
      lastError = '';

      const validIds = new Set(cachedPages.map(t => t.id));
      for (const [id, entry] of sockets) {
        if (!validIds.has(id)) retire(entry, id);
      }
      return cachedPages;
    } catch (err) {
      status = 'cdp-unreachable';
      lastError = String(err?.message || err);
      return [];
    }
  };

  const tick = async () => {
    if (busy || stopped) return;
    busy = true;
    try {
      const bundle = bundleCompiler.getBundle(owner);
      if (!bundle) {
        status = 'bundle-unavailable';
        return;
      }

      versionSync?.observeBundleHash?.(bundle.hash);

      const pages = await listPages();
      for (const target of pages) {
        if (stopped) break;
        try {
          const entry = sockets.get(target.id) || (await connect(target));

          if (entry.preloadHash !== bundle.hash) {
            if (entry.preloadId) {
              await command(entry, 'Page.removeScriptToEvaluateOnNewDocument', {
                identifier: entry.preloadId,
              });
              entry.preloadId = null;
            }
            const added = await command(entry, 'Page.addScriptToEvaluateOnNewDocument', {
              source: bundle.code,
            });
            entry.preloadId = added?.identifier || null;
            entry.preloadHash = bundle.hash;
          }

          if (!entry.context) continue;

          let pageState = await evaluate(
            entry,
            entry.context,
            `globalThis.__agyZhCN?.readState(${owner})??null`,
          );
          if (pageState === 'superseded') {
            await stop();
            options.onSuperseded?.();
            return;
          }

          if (!pageState || pageState.owner !== owner || pageState.hash !== bundle.hash) {
            const mounted = await evaluate(entry, entry.context, bundle.code);
            if (mounted === 'superseded') {
              await stop();
              options.onSuperseded?.();
              return;
            }
            if (!mounted) continue;
            entry.lastVersionSyncJson = '';
            pageState = await evaluate(
              entry,
              entry.context,
              `globalThis.__agyZhCN?.readState(${owner})??null`,
            );
          }

          if (pageState && typeof pageState === 'object') {
            entry.stats = {
              textCount: Number(pageState.textCount || 0),
              attrCount: Number(pageState.attrCount || 0),
            };

            if (versionSync) {
              await versionSync.pollUpdateStatus?.();
              let syncPayload = versionSync.reportRendererSnapshot({
                appVersion: pageState.appVersion,
                untranslated: pageState.newUntranslated,
              });
              if (pageState.pendingAction) {
                syncPayload = await versionSync.handleRendererAction(pageState.pendingAction);
              }
              const syncJson = JSON.stringify(syncPayload);
              if (syncJson !== entry.lastVersionSyncJson) {
                const ok = await evaluate(
                  entry,
                  entry.context,
                  `globalThis.__agyZhCN?.syncVersionState(${syncJson},${owner})??false`,
                );
                if (ok === true) {
                  entry.lastVersionSyncJson = syncJson;
                }
              }
            }
          }
        } catch (err) {
          const entry = sockets.get(target.id);
          if (entry) retire(entry, target.id);
          lastError = String(err?.message || err);
        }
      }
    } finally {
      busy = false;
    }
  };

  const stop = async () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    await Promise.all(
      [...sockets].map(async ([id, entry]) => {
        try {
          if (entry.preloadId) {
            await command(entry, 'Page.removeScriptToEvaluateOnNewDocument', {
              identifier: entry.preloadId,
            });
          }
          await evaluate(
            entry,
            entry.context,
            `globalThis.__agyZhCN?.owner===${owner}&&globalThis.__agyZhCN.dispose()`,
          );
        } finally {
          retire(entry, id);
        }
      }),
    );
  };

  const intervalMs = options.intervalMs ?? INTERVAL_MS;
  const timer = setInterval(() => {
    void tick();
  }, intervalMs);
  void tick();

  return {
    tick,
    stop,
    getStatus() {
      const bundle = bundleCompiler.getBundle(owner);
      let textCount = 0;
      let attrCount = 0;
      for (const entry of sockets.values()) {
        textCount += entry.stats?.textCount || 0;
        attrCount += entry.stats?.attrCount || 0;
      }
      return {
        status,
        error: lastError,
        pages: cachedPages.length,
        verifiedOrigin,
        hash: bundle?.hash || '',
        dictCount: bundle?.dictCount || 0,
        patternCount: bundle?.patternCount || 0,
        localDictCount: bundle?.localDictCount || 0,
        localPatternCount: bundle?.localPatternCount || 0,
        textCount,
        attrCount,
        versionSync: versionSync?.getRendererSyncPayload?.() || null,
      };
    },
  };
}
