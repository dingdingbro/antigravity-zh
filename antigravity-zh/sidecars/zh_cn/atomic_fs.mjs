import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * Instantaneous atomic file replacement (`writeFileSync(tmp) + renameSync(tmp, target)`).
 * Holds zero persistent file descriptors in the plugin workspace (portable / external-drive safe).
 */
export function writeFileAtomicSync(targetPath, content) {
  const dir = dirname(targetPath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = `${targetPath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
    renameSync(tmpPath, targetPath);
  } finally {
    try {
      rmSync(tmpPath, { force: true });
    } catch {}
  }
}

export function writeJsonAtomicSync(targetPath, value, pretty = false) {
  const serialized = pretty ? `${JSON.stringify(value, null, 2)}\n` : JSON.stringify(value);
  writeFileAtomicSync(targetPath, serialized);
}

export function readJsonSafeSync(targetPath, fallback = null) {
  try {
    const raw = readFileSync(targetPath, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}
