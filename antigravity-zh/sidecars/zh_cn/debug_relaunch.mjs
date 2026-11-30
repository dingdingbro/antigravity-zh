import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJsonSafeSync, writeJsonAtomicSync } from './atomic_fs.mjs';
import { DEBUG_ARGS, resolveSafeCwd } from './relaunch_worker.mjs';
import { getPortFilePath } from './zh_injector.mjs';

export const DEFAULT_COLD_START_HOST_MAX_SEC = 35;
export const DEFAULT_AUTO_COOLDOWN_MS = 60_000;
export const DEFAULT_AUTO_MIN_INTERVAL_MS = 5_000;
export const DEFAULT_MAX_AUTO_ATTEMPTS = 2;
export const DEFAULT_FAILURE_BACKOFF_MS = 600_000;
export const DEFAULT_PEER_GRACE_MS = 20_000;
export const GUARD_FILE_NAME = 'debug-relaunch-guard.json';
export const WORKER_LOG_NAME = 'debug-relaunch-worker.log';

const FAILED_OUTCOMES = new Set(['quit-timeout', 'spawn-error', 'exited-early']);
const HELPER_OR_NON_MAIN =
  /(?:--type=|--import=|--headless(?:\s|=|$)|language_server|chrome_crashpad_handler|Antigravity Helper|relaunch_worker\.mjs|server\.mjs)/i;
const REMOTE_DEBUG_PORT_FLAG = /(?:^|\s)--remote-debugging-port(?:=|\s+)\d+(?:\s|$)/;
const WORKER_PATH = join(dirname(fileURLToPath(import.meta.url)), 'relaunch_worker.mjs');
const WIN_CIM_CMD =
  "Get-CimInstance Win32_Process -Filter \"Name='Antigravity.exe'\" | Select-Object ProcessId,CreationDate,ExecutablePath,CommandLine | ConvertTo-Json -Compress";

const scheduleQueues = new Map();

export function hasRemoteDebugFlag(commandLine) {
  return REMOTE_DEBUG_PORT_FLAG.test(String(commandLine || ''));
}

export function parseEtimeSeconds(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  let days = 0;
  let timePart = s;
  const dashIdx = s.indexOf('-');
  if (dashIdx >= 0) {
    days = Number(s.slice(0, dashIdx));
    timePart = s.slice(dashIdx + 1);
    if (!Number.isFinite(days) || days < 0) return null;
  }
  const parts = timePart.split(':').map(Number);
  if (parts.some(n => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 2) return days * 86400 + parts[0] * 60 + parts[1];
  if (parts.length === 3) return days * 86400 + parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

export function parseWindowsCreationMs(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  const s = String(raw || '').trim();
  if (!s) return null;
  const dotNetMatch = s.match(/\/Date\((\d+)(?:[+-]\d+)?\)\//);
  if (dotNetMatch) return Number(dotNetMatch[1]);
  const parsed = Date.parse(s);
  return Number.isFinite(parsed) ? parsed : null;
}

export function parseWindowsProcesses(jsonOutput, nowMs = Date.now()) {
  const trimmed = String(jsonOutput || '').trim();
  if (!trimmed) return [];
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return [];
  }
  const list = Array.isArray(parsed) ? parsed : parsed && typeof parsed === 'object' ? [parsed] : [];
  const rows = [];
  for (const item of list) {
    const pid = Number(item?.ProcessId);
    const commandLine = String(item?.CommandLine || '').trim();
    const executable = String(item?.ExecutablePath || '').trim();
    if (!Number.isSafeInteger(pid) || pid < 1 || pid === process.pid) continue;
    if (HELPER_OR_NON_MAIN.test(commandLine)) continue;
    if (!executable || !/antigravity\.exe$/i.test(executable)) continue;
    const createdMs = parseWindowsCreationMs(item?.CreationDate);
    const uptimeSec =
      createdMs != null && nowMs >= createdMs ? Math.floor((nowMs - createdMs) / 1000) : null;
    rows.push({
      pid,
      uptimeSec,
      commandLine: commandLine || executable,
      executable,
      rawTailArgs: '',
    });
  }
  return rows;
}

export function parseDesktopProcesses(output, platform = process.platform) {
  const rows = [];
  for (const line of String(output || '').split(/\r?\n/)) {
    const match = line.match(/^\s*(\d+)\s+([0-9:-]+)\s+(.+)$/);
    if (!match) continue;
    const pid = Number(match[1]);
    const uptimeSec = parseEtimeSeconds(match[2]);
    const commandLine = match[3].trim();
    if (!Number.isSafeInteger(pid) || pid < 1 || pid === process.pid) continue;
    if (HELPER_OR_NON_MAIN.test(commandLine)) continue;

    if (platform === 'darwin') {
      const appMatch = commandLine.match(/^["']?(\/[^\n"']*?\.app)\/Contents\/MacOS\/Antigravity(?:\s+(.*))?$/);
      if (!appMatch || appMatch[1].includes(' /')) continue;
      rows.push({
        pid,
        uptimeSec,
        commandLine,
        bundle: appMatch[1],
        executable: `${appMatch[1]}/Contents/MacOS/Antigravity`,
        rawTailArgs: (appMatch[2] || '').trim(),
      });
    } else if (platform === 'linux') {
      const exeMatch = commandLine.match(
        /^["']?((?:\/[^\n"']*\/)?[Aa]ntigravity(?:\.AppImage|-bin)?)["']?(?:\s+(.*))?$/,
      );
      if (!exeMatch || exeMatch[1].includes(' /')) continue;
      rows.push({
        pid,
        uptimeSec,
        commandLine,
        executable: exeMatch[1],
        rawTailArgs: (exeMatch[2] || '').trim(),
      });
    }
  }
  return rows;
}

function invokeExecFile(execFileImpl, file, args, options = {}) {
  if (execFileImpl !== execFile && execFileImpl.length < 4) {
    return Promise.resolve(execFileImpl(file, args, options)).then(result => ({
      stdout: String(result?.stdout ?? ''),
      stderr: String(result?.stderr ?? ''),
    }));
  }
  return new Promise((resolvePromise, rejectPromise) => {
    execFileImpl(file, args, options, (error, stdout, stderr) => {
      if (error) rejectPromise(error);
      else resolvePromise({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
    });
  });
}

async function runPs(execFileImpl, args) {
  try {
    return await invokeExecFile(execFileImpl, '/bin/ps', args, { timeout: 5_000, maxBuffer: 4 * 1024 * 1024 });
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return await invokeExecFile(execFileImpl, 'ps', args, { timeout: 5_000, maxBuffer: 4 * 1024 * 1024 });
    }
    throw error;
  }
}

function resolveTargetApp({ processes, platform, home, env = process.env, existsSyncImpl }) {
  if (platform === 'darwin') {
    for (const proc of processes) {
      if (proc.bundle && proc.bundle.endsWith('.app') && existsSyncImpl(proc.executable)) {
        return { targetPath: proc.bundle, executablePath: proc.executable };
      }
    }
    for (const candidate of ['/Applications/Antigravity.app', join(home, 'Applications', 'Antigravity.app')]) {
      const exe = join(candidate, 'Contents', 'MacOS', 'Antigravity');
      if (existsSyncImpl(exe)) {
        return { targetPath: candidate, executablePath: exe };
      }
    }
  } else if (platform === 'linux') {
    for (const proc of processes) {
      if (proc.executable && existsSyncImpl(proc.executable)) {
        return { targetPath: proc.executable, executablePath: proc.executable };
      }
    }
  } else if (platform === 'win32') {
    for (const proc of processes) {
      if (proc.executable && existsSyncImpl(proc.executable)) {
        return { targetPath: proc.executable, executablePath: proc.executable };
      }
    }
    const localAppData = env.LOCALAPPDATA || join(home, 'AppData', 'Local');
    const fallbackExe = join(localAppData, 'Programs', 'Antigravity', 'Antigravity.exe');
    if (existsSyncImpl(fallbackExe)) {
      return { targetPath: fallbackExe, executablePath: fallbackExe };
    }
  }
  return null;
}

export function isPortFileReady(portFile) {
  try {
    const raw = readFileSync(portFile, 'utf8').split(/\r?\n/)[0].trim();
    const port = Number(raw);
    return /^\d{1,5}$/.test(raw) && Number.isInteger(port) && port >= 1 && port <= 65535;
  } catch {
    return false;
  }
}

function samePidSet(currentPids, guardPids) {
  if (!currentPids.length || !Array.isArray(guardPids) || !guardPids.length) return false;
  const seen = new Set(guardPids);
  return currentPids.every(pid => seen.has(pid));
}

export function discoverPeerStateDirs({ ownStateDir, home = homedir() }) {
  const dirs = [];
  const resolvedOwn = resolve(ownStateDir);
  const pluginsJsonPath = join(home, '.gemini', 'config', 'plugins.json');
  const cfg = readJsonSafeSync(pluginsJsonPath);
  const entries = Array.isArray(cfg?.entries) ? cfg.entries : [];
  for (const item of entries) {
    const rawPath = typeof item?.path === 'string' ? item.path.trim() : '';
    if (!rawPath) continue;
    const expanded = rawPath.startsWith('~/') ? join(home, rawPath.slice(2)) : rawPath;
    if (!isAbsolute(expanded) && !/^[A-Za-z]:[\\/]/.test(expanded)) continue;
    const candidate = resolve(expanded, 'state');
    if (candidate !== resolvedOwn && !dirs.includes(candidate)) {
      dirs.push(candidate);
    }
  }
  return dirs;
}

function detectPeerRelaunchActivity({ psOutput, currentPids, ownStateDir, home, currentNow, peerGraceMs, peerStateDirs }) {
  // 1) Active relaunch_worker.mjs process in process table -> yield immediately
  for (const line of String(psOutput || '').split(/\r?\n/)) {
    if (/\brelaunch_worker\.mjs\b/.test(line)) {
      return true;
    }
  }

  // 2) Read-only check on peer plugins' state/debug-relaunch-guard.json to prevent relaunch races
  const dirs = Array.isArray(peerStateDirs) ? peerStateDirs : discoverPeerStateDirs({ ownStateDir, home });
  for (const peerDir of dirs) {
    const peerGuard = readJsonSafeSync(join(peerDir, GUARD_FILE_NAME));
    if (!peerGuard) continue;
    if (samePidSet(currentPids, peerGuard.pids)) {
      return true;
    }
    if (
      typeof peerGuard.lastAt === 'number' &&
      Number.isFinite(peerGuard.lastAt) &&
      currentNow >= peerGuard.lastAt &&
      currentNow - peerGuard.lastAt < peerGraceMs
    ) {
      return true;
    }
  }
  return false;
}

export async function inspectHostDebugState({
  platform = process.platform,
  home = homedir(),
  env = process.env,
  now = Date.now,
  execFileImpl = execFile,
  existsSyncImpl = existsSync,
} = {}) {
  let processes = [];
  let psOutput = '';
  let inspectionFailed = false;
  try {
    if (platform === 'darwin' || platform === 'linux') {
      const { stdout } = await runPs(execFileImpl, ['-axo', 'pid=,etime=,command=']);
      psOutput = stdout;
      processes = parseDesktopProcesses(stdout, platform);
    } else if (platform === 'win32') {
      const { stdout } = await invokeExecFile(
        execFileImpl,
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', WIN_CIM_CMD],
        { timeout: 6_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
      );
      psOutput = stdout;
      processes = parseWindowsProcesses(stdout, now());
    } else {
      inspectionFailed = true;
    }
  } catch {
    inspectionFailed = true;
  }

  const resolved = resolveTargetApp({ processes, platform, home, env, existsSyncImpl });
  const pids = [...new Set(processes.map(proc => proc.pid))].sort((a, b) => a - b);
  const uptimes = processes.map(proc => proc.uptimeSec).filter(n => typeof n === 'number' && Number.isFinite(n));
  const minHostUptimeSec = uptimes.length > 0 ? Math.min(...uptimes) : null;

  return {
    platform,
    hostRunning: pids.length > 0,
    pids,
    minHostUptimeSec,
    hasDebugFlag: processes.some(proc => hasRemoteDebugFlag(proc.commandLine)),
    targetPath: resolved?.targetPath || null,
    executablePath: resolved?.executablePath || null,
    psOutput,
    ...(inspectionFailed ? { inspectionFailed: true } : {}),
  };
}

function readLastWorkerEntrySync(logFile) {
  try {
    const lines = readFileSync(logFile, 'utf8').split(/\r?\n/).filter(Boolean);
    if (!lines.length) return null;
    const parsed = JSON.parse(lines.at(-1));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

async function runSerialized(stateDir, fn) {
  const key = resolve(stateDir);
  const prev = scheduleQueues.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  scheduleQueues.set(key, next);
  try {
    return await next;
  } finally {
    if (scheduleQueues.get(key) === next) scheduleQueues.delete(key);
  }
}

export async function coordinateColdStartDebugChannel({
  stateDir,
  platform = process.platform,
  home = homedir(),
  env = process.env,
  portFile = getPortFilePath(env, platform, home),
  peerStateDirs = null,
  coldStartMaxHostSec = DEFAULT_COLD_START_HOST_MAX_SEC,
  cooldownMs = DEFAULT_AUTO_COOLDOWN_MS,
  minAutoIntervalMs = DEFAULT_AUTO_MIN_INTERVAL_MS,
  maxAutoAttempts = DEFAULT_MAX_AUTO_ATTEMPTS,
  failureBackoffMs = DEFAULT_FAILURE_BACKOFF_MS,
  peerGraceMs = DEFAULT_PEER_GRACE_MS,
  spawnImpl = spawn,
  execFileImpl = execFile,
  existsSyncImpl = existsSync,
  now = Date.now,
} = {}) {
  if (!stateDir) throw new Error('stateDir is required');

  return runSerialized(stateDir, async () => {
    // 1. Always reuse existing DevToolsActivePort first -> zero duplicate relaunch
    if (isPortFileReady(portFile)) {
      return { scheduled: false, reason: 'port-file-ready' };
    }

    const state = await inspectHostDebugState({
      platform,
      home,
      env,
      now,
      execFileImpl,
      existsSyncImpl,
    });

    if (state.inspectionFailed) {
      return { scheduled: false, reason: 'inspection-failed', state };
    }
    if (!state.hostRunning) {
      return { scheduled: false, reason: 'host-not-running', state };
    }
    if (state.hasDebugFlag) {
      return { scheduled: false, reason: 'debug-flag-present', state };
    }
    if (!state.targetPath) {
      return { scheduled: false, reason: 'target-not-found', state };
    }
    if (state.minHostUptimeSec == null || state.minHostUptimeSec > coldStartMaxHostSec) {
      return { scheduled: false, reason: 'host-not-cold-start', state };
    }

    const currentNow = now();

    // 2. Yield cleanly if another peer plugin already scheduled or is executing relaunch
    if (
      detectPeerRelaunchActivity({
        psOutput: state.psOutput,
        currentPids: state.pids,
        ownStateDir: stateDir,
        home,
        currentNow,
        peerGraceMs,
        peerStateDirs,
      })
    ) {
      return { scheduled: false, reason: 'peer-relaunch-active', state };
    }

    const guardFile = join(stateDir, GUARD_FILE_NAME);
    const workerLogFile = join(stateDir, WORKER_LOG_NAME);
    const guard = readJsonSafeSync(guardFile, {}) || {};
    const hasLastAt = typeof guard.lastAt === 'number' && Number.isFinite(guard.lastAt);
    const elapsed = hasLastAt && currentNow >= guard.lastAt ? currentNow - guard.lastAt : Infinity;
    const rawHistory = Array.isArray(guard.history) ? guard.history : [];
    const recentHistory = rawHistory.filter(
      ts => typeof ts === 'number' && Number.isFinite(ts) && currentNow >= ts && currentNow - ts < cooldownMs,
    );

    const lastRun = readLastWorkerEntrySync(workerLogFile);
    if (
      lastRun &&
      FAILED_OUTCOMES.has(lastRun.outcome) &&
      currentNow >= lastRun.at &&
      currentNow - lastRun.at < failureBackoffMs
    ) {
      return { scheduled: false, reason: 'recent-failure-backoff', state };
    }
    if (samePidSet(state.pids, guard.pids)) {
      return {
        scheduled: false,
        reason: elapsed < cooldownMs ? 'cooldown' : 'already-scheduled-for-pids',
        state,
      };
    }
    if (elapsed < minAutoIntervalMs || recentHistory.length >= maxAutoAttempts) {
      return { scheduled: false, reason: 'cooldown', state };
    }

    writeJsonAtomicSync(
      guardFile,
      {
        lastAt: currentNow,
        lastReason: 'auto',
        pids: state.pids,
        history: [...recentHistory, currentNow],
      },
      true,
    );

    const payload = {
      platform,
      pids: state.pids,
      targetPath: state.targetPath,
      debugArgs: [...DEBUG_ARGS],
      logFile: workerLogFile,
      reason: 'auto',
    };

    const workerEnv = {};
    for (const [k, v] of Object.entries(env || {})) {
      if (v === undefined || k.toUpperCase() === 'NODE_OPTIONS') continue;
      workerEnv[k] = v;
    }
    workerEnv.ELECTRON_RUN_AS_NODE = '1';

    const child = spawnImpl(process.execPath, [WORKER_PATH, JSON.stringify(payload)], {
      cwd: resolveSafeCwd(platform, workerEnv, home),
      detached: true,
      stdio: 'ignore',
      env: workerEnv,
      ...(platform === 'win32' ? { windowsHide: true } : {}),
    });
    child?.on?.('error', () => {});
    child?.unref?.();

    return {
      scheduled: true,
      reason: 'auto',
      pids: state.pids,
      targetPath: state.targetPath,
      state,
    };
  });
}
