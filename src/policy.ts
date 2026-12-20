import { profileDir, PublicError } from './config.ts';
import { constants, mkdir, open } from 'node:fs/promises';
import { join } from 'node:path';

function parseFlag(name: string) {
  const value = (process.env[name] ?? 'false').toLowerCase();
  if (!['true', 'false', '1', '0'].includes(value))
    throw new PublicError('Invalid ' + name + '. Expected true, false, 1 or 0.');
  return value === 'true' || value === '1';
}
export const readOnly = parseFlag('ASURA_READ_ONLY');
const raw = process.env.ASURA_ALLOWED_TOOLS;
export const allowed = raw === undefined ? null : new Set(raw.split(',').map((x) => x.trim()));
if (allowed && [...allowed].some((name) => !/^asura_[a-z_0-9]+$/.test(name)))
  throw new PublicError('Invalid ASURA_ALLOWED_TOOLS. Use full tool names separated by commas.');
export function permit(name: string, mutation: boolean) {
  return (!mutation || !readOnly) && (!allowed || allowed.has('asura_' + name));
}

// Only server-controlled tool names and statuses go into the log.
export async function audit(action: string, phase: 'start' | 'success' | 'failure', id: string) {
  try {
    await mkdir(profileDir, { recursive: true, mode: 0o700 });
    const file = await open(
      join(profileDir, 'audit.jsonl'),
      constants.O_WRONLY |
        constants.O_APPEND |
        constants.O_CREAT |
        (constants.O_NOFOLLOW ?? 0) |
        (constants.O_NONBLOCK ?? 0),
      0o600,
    );
    try {
      const stat = await file.stat();
      if (
        !stat.isFile() ||
        stat.nlink !== 1 ||
        (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077))
      )
        throw new Error();
      await file.writeFile(JSON.stringify({ at: new Date().toISOString(), action, phase, id }) + '\n');
    } finally {
      await file.close();
    }
  } catch {
    if (phase === 'start')
      throw new PublicError(
        'Cannot safely append to audit.jsonl. Check profile directory and owner-only file permissions. No change attempted.',
      );
    console.error('Audit event could not be saved. Check local permissions and disk space.');
  }
}
