import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBundleCompiler } from './bundle_compiler.mjs';
import { coordinateColdStartDebugChannel, discoverPeerStateDirs } from './debug_relaunch.mjs';
import { resolveSafeCwd } from './relaunch_worker.mjs';
import { createVersionSyncManager } from './version_sync.mjs';
import { resolveProductRoots, startZhInjector } from './zh_injector.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CONTAINER_DIR = resolve(__dirname, '..', '..', '..');
const STATE_DIR = join(CONTAINER_DIR, 'state');

try {
  process.chdir(resolveSafeCwd());
} catch {}

console.log = () => {};
console.info = () => {};
console.warn = () => {};
console.error = () => {};

const SIDECAR_BOOT_MS = Date.now();
const COLD_START_SIDECAR_WINDOW_MS = 20_000;
const STANDALONE_COLD_START_DELAY_MS = 100;
const PEER_STAGGERED_FALLBACK_DELAY_MS = 800;

function installProcessGuards(onStop) {
  const isEpipe = err => err?.code === 'EPIPE';
  for (const stream of [process.stdout, process.stderr]) {
    stream?.on?.('error', err => {
      if (!isEpipe(err)) process.exit(1);
    });
  }
  const handleFatal = err => {
    if (isEpipe(err)) return;
    process.exit(1);
  };
  process.on('uncaughtException', handleFatal);
  process.on('unhandledRejection', handleFatal);
  for (const sig of ['SIGTERM', 'SIGINT']) {
    process.once(sig, () => void onStop(sig));
  }
}

const STATUS_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>简体中文汉化</title>
  <script src="/preload.js"></script>
  <style>
    :root { color-scheme: light dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0; padding: 14px;
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Segoe UI", system-ui, sans-serif;
      font-size: 12.5px; line-height: 1.55;
      color: var(--foreground, #27272a);
      background: var(--background, transparent);
      font-variant-numeric: tabular-nums;
    }
    .card {
      border: 1px solid color-mix(in srgb, var(--foreground, #71717a) 14%, transparent);
      border-radius: 12px; padding: 12px 14px; margin-bottom: 10px;
      background: color-mix(in srgb, var(--card, #ffffff) 75%, transparent);
    }
    .head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; gap: 8px; }
    h1 { font-size: 14px; margin: 0; font-weight: 600; }
    h2 { font-size: 12.5px; margin: 0 0 6px; font-weight: 600; }
    .row { display: flex; justify-content: space-between; align-items: center; padding: 3px 0; gap: 8px; }
    .k { opacity: 0.72; }
    .v { font-weight: 500; text-align: right; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; }
    .muted { opacity: 0.68; font-size: 11.5px; }
    .pill {
      font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 999px;
      background: color-mix(in srgb, var(--foreground, #71717a) 12%, transparent);
    }
    .pill.ok { color: #10b981; background: color-mix(in srgb, #10b981 15%, transparent); }
    .pill.info { color: var(--primary, #2F75C3); background: color-mix(in srgb, var(--primary, #2F75C3) 14%, transparent); }
  </style>
</head>
<body>
  <div class="card">
    <div class="head">
      <h1>简体中文汉化（v2.2.0）</h1>
      <span id="statusPill" class="pill">检测中...</span>
    </div>
    <div class="row"><span class="k">客户端 / 词库基准版本</span><span id="verPair" class="v mono">--</span></div>
    <div class="row"><span class="k">静态词条 / 动态句式</span><span id="dictScale" class="v">--</span></div>
    <div class="row"><span class="k">词库编译指纹</span><span id="bundleHash" class="v mono">--</span></div>
    <div class="row"><span class="k">当前页面实时汉化</span><span id="nodeStats" class="v">--</span></div>
  </div>

  <div class="card">
    <h2>运行环境与自包含状态</h2>
    <div class="row"><span class="k">主窗口 Origin 校验</span><span id="originNote" class="v">--</span></div>
    <div class="row"><span class="k">渲染层隔离空间</span><span class="v mono">globalThis.__agyZhCN</span></div>
    <div class="row"><span class="k">冷启动调试通道</span><span id="coordNote" class="v">--</span></div>
    <div class="row"><span class="k">工作目录句柄占用</span><span id="cwdNote" class="v">--</span></div>
  </div>

  <div class="card muted">
    <div>• 客户端升级且出现未译新词时，左下角「设置」上方会自动显示静默微标，可一键后台同步词库（默认写入本地增量层，零 git 冲突）。</div>
    <div>• 如需停用恢复英文，直接在官方「自定义 -&gt; 插件」页面关闭本插件即可免重启实时还原。</div>
  </div>

  <script>
    const params = new URLSearchParams(window.location.search);
    const TOKEN = params.get('token') || '';

    const COORD_ZH = {
      'port-file-ready': '复用已有调试端口（零重复重启）',
      'debug-flag-present': '调试端口已就绪（零重复重启）',
      'peer-relaunch-active': '已礼让同行插件执行冷启动重拉',
      'auto': '已触发冷启动温和重拉',
      'host-not-cold-start': '会话中途加载（不自动重启）',
      'cooldown': '冷却保护中',
      'pending': '检测中...',
    };

    const CDP_ZH = {
      'starting': '启动中',
      'port-missing': '等待调试端口文件',
      'port-invalid': '端口格式无效',
      'origin-unverified': '等待主界面 Origin 校验',
      'cdp-unreachable': '调试通道连接中',
      'no-page': '等待主窗口就绪',
      'bundle-unavailable': '词库加载中',
    };

    async function poll() {
      try {
        const headers = { 'Content-Type': 'application/json' };
        if (TOKEN) headers['x-sidecar-token'] = TOKEN;
        const res = await fetch('/api/status', { method: 'POST', headers, body: '{}' });
        if (!res.ok) return;
        const d = await res.json();
        const c = d.cdp || {};
        const vs = c.versionSync || {};
        const pill = document.getElementById('statusPill');
        if (c.status === 'ok') {
          pill.textContent = vs.shouldShow
            ? '待同步新词 (' + (vs.untranslatedCount || 0) + ' 处)'
            : '汉化已挂载 · ' + (c.pages || 1) + ' 窗口';
          pill.className = vs.shouldShow ? 'pill info' : 'pill ok';
        } else {
          pill.textContent = CDP_ZH[c.status] || c.status || '等待中';
          pill.className = 'pill info';
        }
        document.getElementById('verPair').textContent =
          'v' + (vs.appVersion || '--') + ' / 词库 v' + (vs.adaptedVersion || '--');
        const localExtra = (c.localDictCount || 0) + (c.localPatternCount || 0);
        document.getElementById('dictScale').textContent =
          (c.dictCount || 0).toLocaleString() + ' 条 · ' + (c.patternCount || 0).toLocaleString() + ' 条' +
          (localExtra > 0 ? ' (+' + localExtra + ' 本地)' : '');
        document.getElementById('bundleHash').textContent = c.hash ? 'sha256:' + c.hash : '--';
        document.getElementById('nodeStats').textContent =
          '文本节点 ' + (c.textCount || 0) + ' 处 · 属性 ' + (c.attrCount || 0) + ' 处';
        document.getElementById('originNote').textContent = c.verifiedOrigin
          ? '已校验 (' + c.verifiedOrigin + ')'
          : '校验中...';
        document.getElementById('coordNote').textContent =
          COORD_ZH[d.coordReason] || d.coordReason || '--';
        document.getElementById('cwdNote').textContent =
          'cwd = ' + (d.cwd || '/') + ' · 常驻 FD = 0';
      } catch {}
    }

    poll();
    setInterval(poll, 2500);
  </script>
</body>
</html>`;

const productRoots = resolveProductRoots();
const bundleCompiler = createBundleCompiler({
  containerDir: CONTAINER_DIR,
  stateDir: STATE_DIR,
});
const versionSync = createVersionSyncManager({
  containerDir: CONTAINER_DIR,
  stateDir: STATE_DIR,
  productRoots,
});

let coordReason = 'pending';
let stopping = false;
const bootTimers = [];

const injector = startZhInjector(bundleCompiler, {
  productRoots,
  versionSync,
  onSuperseded: () => void shutdown(),
});

async function runColdStartBootstrap() {
  if (stopping) return;
  if (injector.getStatus().status === 'ok') {
    coordReason = 'debug-flag-present';
    return;
  }
  if (Date.now() - SIDECAR_BOOT_MS > COLD_START_SIDECAR_WINDOW_MS) {
    coordReason = 'host-not-cold-start';
    return;
  }
  try {
    const res = await coordinateColdStartDebugChannel({
      stateDir: STATE_DIR,
    });
    coordReason = res.reason || 'pending';
  } catch {
    coordReason = 'inspection-failed';
  }
}

async function shutdown() {
  if (stopping) return;
  stopping = true;
  for (const t of bootTimers) clearTimeout(t);
  try {
    await injector.stop();
  } finally {
    process.exit(0);
  }
}

installProcessGuards(shutdown);

// Yield 800ms when peer plugins exist in plugins.json; otherwise launch promptly (100ms) for snappier standalone cold start
const hasPeers = discoverPeerStateDirs({ ownStateDir: STATE_DIR, home: homedir() }).length > 0;
const coldStartDelayMs = hasPeers ? PEER_STAGGERED_FALLBACK_DELAY_MS : STANDALONE_COLD_START_DELAY_MS;

bootTimers.push(
  setTimeout(() => {
    void runColdStartBootstrap();
  }, coldStartDelayMs),
);

if (process.env.ANTIGRAVITY_SIDECAR_WEB_PORT && process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN?.trim()) {
  const { SidecarApp } = await import('sidecar_sdk');
  const app = new SidecarApp();
  app.page('/', () => STATUS_HTML);
  app.api(
    '/api/status',
    async () => ({
      cdp: injector.getStatus(),
      coordReason,
      cwd: process.cwd(),
    }),
    'POST',
  );
  await app.run();
}
