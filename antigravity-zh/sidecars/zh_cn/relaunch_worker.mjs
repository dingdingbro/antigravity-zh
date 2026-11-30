import { execFile, spawn } from 'node:child_process';
import { readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { writeFileAtomicSync } from './atomic_fs.mjs';

export const DEBUG_ARGS = ['--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1'];
export const DEFAULT_QUIT_TIMEOUT_MS = 10_000;
export const DEFAULT_POLL_INTERVAL_MS = 25;
export const DEFAULT_LOCK_DRAIN_MAX_MS = 250;
export const DEFAULT_POST_EXIT_SETTLE_MS = 60;
export const DEFAULT_EARLY_EXIT_WINDOW_MS = 4_000;
const MAX_LOG_LINES = 50;

export function resolveSafeCwd(platform = process.platform, env = process.env, home = homedir()) {
  if (platform === 'win32') {
    return env.SystemRoot || env.WINDIR || home || 'C:\\';
  }
  return '/';
}

export function stripHostEnv(env = process.env) {
  const clean = {};
  for (const [key, value] of Object.entries(env || {})) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (
      upper === 'ELECTRON_RUN_AS_NODE' ||
      upper === 'NODE_OPTIONS' ||
      upper.startsWith('ANTIGRAVITY_') ||
      upper.startsWith('AGY_')
    ) {
      continue;
    }
    clean[key] = value;
  }
  return clean;
}

export function normalizeWorkerPayload(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const targetPath = typeof raw.targetPath === 'string' ? raw.targetPath.trim() : '';
  if (!targetPath || /[\0\r\n]/.test(targetPath)) return null;
  const platform = ['darwin', 'linux', 'win32'].includes(raw.platform) ? raw.platform : process.platform;
  const pids = [
    ...new Set(
      (Array.isArray(raw.pids) ? raw.pids : [])
        .map(Number)
        .filter(pid => Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid),
    ),
  ];
  const debugArgs =
    Array.isArray(raw.debugArgs) && raw.debugArgs.length
      ? raw.debugArgs.map(arg => String(arg))
      : [...DEBUG_ARGS];
  const extraArgs = Array.isArray(raw.extraArgs)
    ? raw.extraArgs.map(arg => String(arg)).filter(arg => arg && !/[\0\r\n]/.test(arg) && !arg.startsWith('-psn_'))
    : [];
  const logFile =
    typeof raw.logFile === 'string' && raw.logFile.trim() && !/[\0\r\n]/.test(raw.logFile)
      ? raw.logFile.trim()
      : null;
  const reason = raw.reason === 'auto' ? 'auto' : 'manual';
  return { platform, targetPath, pids, debugArgs, extraArgs, logFile, reason };
}

export function parseWorkerPayload(argv = process.argv.slice(2)) {
  const rawText = typeof argv[0] === 'string' && argv[0].trim().startsWith('{') ? argv[0] : null;
  if (!rawText) return null;
  try {
    return normalizeWorkerPayload(JSON.parse(rawText));
  } catch {
    return null;
  }
}

function createPidChecker(killImpl, isPidAliveImpl) {
  if (typeof isPidAliveImpl === 'function') return isPidAliveImpl;
  return pid => {
    if (!Number.isSafeInteger(pid) || pid < 1) return false;
    try {
      killImpl(pid, 0);
      return true;
    } catch (error) {
      return error?.code === 'EPERM';
    }
  };
}

function defaultGracefulWinQuit(pid) {
  return new Promise(resolvePromise => {
    // `taskkill /PID <pid>` (without /F) sends a graceful WM_CLOSE to the Electron window
    execFile('taskkill.exe', ['/PID', String(pid)], { timeout: 3_000, windowsHide: true }, () => {
      resolvePromise();
    });
  });
}

function getSingletonLockPath(platform, env, home) {
  if (platform === 'darwin') {
    return join(home, 'Library', 'Application Support', 'Antigravity', 'SingletonLock');
  }
  if (platform === 'linux') {
    return join(env.XDG_CONFIG_HOME || join(home, '.config'), 'Antigravity', 'SingletonLock');
  }
  return null;
}

async function waitSingletonLockClear({ lockPath, deadPids, checkAlive, sleepImpl, maxWaitMs, pollMs }) {
  const deadSet = new Set(deadPids);
  const maxSteps = Math.max(1, Math.ceil(maxWaitMs / Math.max(1, pollMs)));
  for (let i = 0; i < maxSteps; i++) {
    let target = '';
    try {
      target = readlinkSync(lockPath, 'utf8');
    } catch {
      return;
    }
    const dash = target.lastIndexOf('-');
    if (dash >= 0) {
      const lockPid = Number(target.slice(dash + 1));
      if (Number.isSafeInteger(lockPid) && lockPid > 0 && !deadSet.has(lockPid) && checkAlive(lockPid)) {
        return;
      }
    }
    await sleepImpl(pollMs);
  }
}

function watchLaunchOutcome(child, windowMs, sleepImpl) {
  if (typeof child?.on !== 'function') return Promise.resolve({ state: 'running' });
  return new Promise(resolvePromise => {
    let settled = false;
    const done = val => {
      if (settled) return;
      settled = true;
      resolvePromise(val);
    };
    child.on('error', error =>
      done({ state: 'spawn-error', error: String(error?.code || error?.message || error) }),
    );
    child.on('exit', (code, signal) => done({ state: 'exited', code, signal }));
    sleepImpl(windowMs).then(() => done({ state: 'running' }));
  });
}

function writeRingLogAtomic(logFile, line) {
  let lines = [];
  try {
    lines = readFileSync(logFile, 'utf8').split(/\r?\n/).filter(Boolean);
  } catch {}
  lines.push(line);
  if (lines.length > MAX_LOG_LINES) {
    lines = lines.slice(-MAX_LOG_LINES);
  }
  writeFileAtomicSync(logFile, `${lines.join('\n')}\n`);
}

export async function runRelaunchWorker(rawPayload, deps = {}) {
  const payload = normalizeWorkerPayload(rawPayload);
  if (!payload) return { launched: false, reason: 'invalid-payload', remainingPids: [] };

  const {
    spawnImpl = spawn,
    killImpl = (pid, signal) => process.kill(pid, signal),
    gracefulWinQuitImpl = defaultGracefulWinQuit,
    isPidAliveImpl = null,
    sleepImpl = ms => delay(ms),
    now = Date.now,
    env = process.env,
    home = homedir(),
    quitTimeoutMs = DEFAULT_QUIT_TIMEOUT_MS,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    lockDrainMaxMs = DEFAULT_LOCK_DRAIN_MAX_MS,
    postExitSettleMs = DEFAULT_POST_EXIT_SETTLE_MS,
    earlyExitWindowMs = DEFAULT_EARLY_EXIT_WINDOW_MS,
    recordLogImpl = writeRingLogAtomic,
  } = deps;

  const checkAlive = createPidChecker(killImpl, isPidAliveImpl);
  const { platform, pids, targetPath, debugArgs, extraArgs, logFile, reason } = payload;

  const record = entry => {
    if (!logFile) return;
    try {
      recordLogImpl(logFile, JSON.stringify({ at: now(), reason, platform, targetPath, pids, ...entry }));
    } catch {}
  };

  if (pids.length > 0) {
    if (platform === 'win32') {
      await Promise.all(
        pids.map(async pid => {
          try {
            await gracefulWinQuitImpl(pid);
          } catch {}
        }),
      );
    } else {
      for (const pid of pids) {
        try {
          killImpl(pid, 'SIGTERM');
        } catch {}
      }
    }

    const started = now();
    const maxTicks = Math.max(1, Math.ceil(quitTimeoutMs / Math.max(1, pollIntervalMs)));
    let ticks = 0;
    let remaining = pids.filter(pid => checkAlive(pid));

    while (remaining.length > 0) {
      const elapsed = Math.max(0, now() - started);
      if (elapsed >= quitTimeoutMs || ticks >= maxTicks) {
        record({ outcome: 'quit-timeout', remainingPids: remaining });
        return { launched: false, reason: 'quit-timeout', remainingPids: remaining };
      }
      await sleepImpl(pollIntervalMs);
      ticks += 1;
      remaining = pids.filter(pid => checkAlive(pid));
    }

    const lockPath = getSingletonLockPath(platform, env, home);
    if (lockPath && lockDrainMaxMs > 0) {
      await waitSingletonLockClear({
        lockPath,
        deadPids: pids,
        checkAlive,
        sleepImpl,
        maxWaitMs: lockDrainMaxMs,
        pollMs: pollIntervalMs,
      });
    }

    if (postExitSettleMs > 0) {
      await sleepImpl(postExitSettleMs);
    }
  }

  const cleanEnv = stripHostEnv(env);
  const safeCwd = resolveSafeCwd(platform, cleanEnv, home);
  const mergedArgs = [...debugArgs, ...extraArgs];
  const launchCommand = platform === 'darwin' ? '/usr/bin/open' : targetPath;
  const launchArgs = platform === 'darwin' ? ['-a', targetPath, '--args', ...mergedArgs] : mergedArgs;

  const child = spawnImpl(launchCommand, launchArgs, {
    cwd: safeCwd,
    detached: true,
    stdio: 'ignore',
    env: cleanEnv,
    ...(platform === 'win32' ? { windowsHide: false } : {}),
  });
  child?.on?.('error', () => {});
  child?.unref?.();

  const startup = await watchLaunchOutcome(child, earlyExitWindowMs, sleepImpl);
  let outcome = startup.state;
  if (platform === 'darwin' && startup.state === 'exited' && startup.code === 0 && startup.signal == null) {
    outcome = 'launched';
  } else if (startup.state === 'running') {
    outcome = 'launched';
  } else if (startup.state === 'exited') {
    outcome = 'exited-early';
  }

  record({
    outcome,
    code: startup.code ?? null,
    signal: startup.signal ?? null,
    error: startup.error ?? null,
  });

  return {
    launched: outcome === 'launched',
    outcome,
    command: launchCommand,
    args: launchArgs,
    pidsCleared: pids,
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
    process.chdir(resolveSafeCwd());
  } catch {}
  const payload = parseWorkerPayload(process.argv.slice(2));
  if (payload) {
    runRelaunchWorker(payload).catch(() => {
      process.exitCode = 1;
    });
  }
}
