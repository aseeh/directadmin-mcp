import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { open, constants, mkdir, rename, writeFile, rm } from 'node:fs/promises';
import { z } from 'zod';
import { keyring } from './keyring.ts';

export class PublicError extends Error {}
export const profile = process.env.ASURA_PROFILE ?? 'default';
if (!/^[a-z0-9][a-z0-9_-]{0,47}$/.test(profile))
  throw new PublicError('Invalid ASURA_PROFILE. Use lowercase letters, numbers, underscores or hyphens.');
const base = join(homedir(), '.config', 'asura-mcp');
export const profileDir = profile === 'default' ? base : join(base, 'profiles', profile);
export const configPath = join(profileDir, 'credentials.json');
export const credentials = z
  .object({
    origin: z
      .string()
      .url()
      .refine((value) => {
        const u = URL.parse(value);
        return (
          u?.protocol === 'https:' && u.pathname === '/' && !u.username && !u.password && !u.search && !u.hash
        );
      })
      .transform((value) => new URL(value).origin),
    username: z.string().regex(/^[a-zA-Z0-9_-]+$/),
    loginKey: z
      .string()
      .min(1)
      .max(4096)
      .regex(/^[^\r\n]+$/),
  })
  .strict();
const reference = credentials.omit({ loginKey: true }).extend({ keyringId: z.string().uuid() }).strict();
export type Config = z.infer<typeof credentials>;
export function environmentConfig() {
  const { ASURA_ORIGIN: origin, ASURA_USERNAME: username, ASURA_LOGIN_KEY: loginKey } = process.env;
  if ([origin, username, loginKey].every((value) => value === undefined)) return;
  const config = credentials.safeParse({ origin, username, loginKey });
  if (!config.success)
    throw new PublicError(
      'Set ASURA_ORIGIN, ASURA_USERNAME and ASURA_LOGIN_KEY together, or unset all three.',
    );
  return config.data;
}
async function readDisk() {
  const file = await open(
    configPath,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const stat = await file.stat();
    if (
      !stat.isFile() ||
      stat.size > 32768 ||
      stat.nlink !== 1 ||
      (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077))
    )
      throw new PublicError('Credentials must be an owner-only regular file (chmod 600).');
    return JSON.parse(await file.readFile('utf8')) as unknown;
  } finally {
    await file.close();
  }
}
function keyRef(input: z.infer<typeof reference>) {
  return JSON.stringify([profile, input.origin, input.username, input.keyringId]);
}
export async function loadConfig(): Promise<Config> {
  const env = environmentConfig();
  if (env) return env;
  try {
    const data = await readDisk();
    const ref = reference.safeParse(data);
    if (!ref.success) return credentials.parse(data);
    const { origin, username } = ref.data;
    try {
      return credentials.parse({ origin, username, loginKey: await keyring('lookup', keyRef(ref.data)) });
    } catch {
      throw new PublicError('Unable to unlock Login Key. Check Linux Secret Service and secret-tool.');
    }
  } catch (error) {
    if (error instanceof PublicError) throw error;
    throw new PublicError(
      'Missing or invalid DirectAdmin credentials. Run directadmin-mcp setup or npm run setup.',
    );
  }
}

export async function saveConfig(config: Config, secure = false) {
  const temp = configPath + '.' + randomUUID();
  const { origin, username, loginKey } = credentials.parse(config);
  const ref = { origin, username, keyringId: randomUUID() };
  const previous = reference.safeParse(await readDisk().catch(() => null));
  await mkdir(dirname(configPath), { recursive: true, mode: 0o700 });
  try {
    if (secure) {
      try {
        await keyring('store', keyRef(ref), loginKey);
        if ((await keyring('lookup', keyRef(ref))) !== loginKey) throw new Error();
      } catch {
        throw new PublicError(
          'Keyring setup failed. Install secret-tool and unlock Linux Secret Service. No plaintext fallback.',
        );
      }
    }
    await writeFile(temp, JSON.stringify(secure ? ref : config), { mode: 0o600, flag: 'wx' });
    await rename(temp, configPath);
  } catch (err) {
    if (secure) await keyring('clear', keyRef(ref)).catch(() => {});
    throw err;
  } finally {
    await rm(temp, { force: true });
  }
  if (previous.success)
    await keyring('clear', keyRef(previous.data)).catch(() =>
      console.error('Previous keyring entry could not be removed. Revoke the old key in DirectAdmin.'),
    );
}
