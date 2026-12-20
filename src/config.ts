import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { open, constants, mkdir, rename, writeFile, rm } from 'node:fs/promises';
import { z } from 'zod';

export const configPath = join(homedir(), '.config', 'asura-mcp', 'credentials.json');
export const credentials = z.object({
  origin: z.string().url().refine(value => {
    const u = URL.parse(value);
    return u?.protocol === 'https:' && u.pathname === '/' && !u.username &&
      !u.password && !u.search && !u.hash;
  }).transform(value => new URL(value).origin),
  username: z.string().regex(/^[a-zA-Z0-9_-]+$/),
  loginKey: z.string().min(1).regex(/^[^\r\n]+$/)
}).strict();

export type Config = z.infer<typeof credentials>;
export class PublicError extends Error {}

export async function loadConfig(): Promise<Config> {
  try {
    const file = await open(configPath, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o077))
        throw new PublicError('Credentials must be an owner-only file (chmod 600).');
      return credentials.parse(JSON.parse(await file.readFile('utf8')));
    } finally {
      await file.close();
    }
  } catch (error) {
    if (error instanceof PublicError) throw error;
    throw new PublicError('Missing or invalid DirectAdmin credentials. Run npm run setup in asura-hosting-mcp.');
  }
}

export async function saveConfig(config: Config) {
  const temp = configPath + '.' + randomUUID();
  await mkdir(dirname(configPath), { recursive: true, mode: 0o700 });
  try {
    await writeFile(temp, JSON.stringify(config), { mode: 0o600, flag: 'wx' });
    await rename(temp, configPath);
  } finally {
    await rm(temp, { force: true });
  }
}
