import { createHash, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { lstat, readdir, open, constants, realpath, mkdir, writeFile, rename } from 'node:fs/promises';
import { z } from 'zod';
import { PublicError, configPath } from './config.ts';
import type { Panel } from './directadmin.ts';

export const sitePath = z
  .string()
  .max(512)
  .refine(
    (path) =>
      !path ||
      path
        .split('/')
        .every(
          (part) =>
            /^[a-zA-Z0-9_.@ +~-]{1,200}$/.test(part) &&
            !['.', '..'].includes(part) &&
            !/^\.(env|git|svn|hg|ssh)(\.|$)/i.test(part),
        ),
    'Use a relative website path without traversal or secrets.',
  );
export const filePath = sitePath.refine(Boolean, 'A filename is required.');
export const bundle = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
export const staging = join(homedir(), '.local/share/asura-mcp/staging');
const info = z.object({
  name: z.string(),
  type: z.string(),
  symlink: z.boolean(),
  sizeBytes: z.number(),
  modifyTime: z.string(),
  mode: z.string(),
});
const listing = z.object({ canonicalPath: z.string(), files: z.array(info), filesTotal: z.number() });
const stat = z.object({ canonicalPath: z.string(), info });
export function website(api: Panel, domain: string) {
  if (!/^(?:[a-z0-9-]+\.)+[a-z0-9-]+$/i.test(domain)) throw new PublicError('Invalid domain.');
  const root = 'domains/' + domain + '/public_html';
  function full(path: string) {
    sitePath.parse(path);
    return path ? root + '/' + path : root;
  }
  function canonical(actual: string, expected: string) {
    if (actual.replace(/^\//, '') !== expected)
      throw new PublicError('Refusing an unexpected or linked website path.');
  }
  async function check(path: string, type = 'dir') {
    const expected = full(path);
    const found = stat.parse(
      await api.json('/api/filemanager/stat?' + new URLSearchParams({ path: expected })),
    );
    canonical(found.canonicalPath, expected);
    if (found.info.symlink || found.info.type !== type)
      throw new PublicError('Path is a link or has the wrong file type.');
    return found.info;
  }
  async function list(path: string, limit = 100, offset = 0) {
    const expected = full(path);
    const data = listing.parse(
      await api.json(
        '/api/filemanager/list?' +
          new URLSearchParams({
            path: expected,
            limit: String(limit),
            offset: String(offset),
          }),
      ),
    );
    canonical(data.canonicalPath, expected);
    return data;
  }
  async function upload(path: string, bytes: Uint8Array, overwrite: boolean) {
    filePath.parse(path);
    const dir = parent(path);
    await check(dir);
    const name = posix.basename(path);
    if (overwrite) {
      const { files, filesTotal } = await list(dir, 1000);
      if (files.length < filesTotal)
        throw new PublicError('Too many files to safely verify the destination.');
      const existing = files.find((f) => f.name === name);
      if (existing && (existing.symlink || existing.type !== 'file'))
        throw new PublicError('Cannot replace a linked or non-regular file.');
    }
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(bytes)]), name);
    const args = new URLSearchParams({ dir: full(dir), name, overwrite: String(overwrite) });
    return api.empty('/api/filemanager-actions/upload?' + args, form);
  }
  async function fetchBytes(path: string, limit: number) {
    const item = await check(path, 'file');
    if (item.sizeBytes > limit) throw new PublicError('Remote file exceeds the size limit.');
    const bytes = await api.download(
      '/api/filemanager/download?' + new URLSearchParams({ path: full(path) }),
      limit,
    );
    if (bytes.length !== item.sizeBytes)
      throw new PublicError('Downloaded size differs from remote metadata.');
    return bytes;
  }
  async function children(dir: string) {
    await check(dir);
    const { files, filesTotal } = await list(dir, 1000);
    if (files.length !== filesTotal)
      throw new PublicError('Too many files to inspect this directory safely.');
    return new Map(files.map((f) => [f.name, f]));
  }
  return {
    account: accountId(api),
    domain,
    fetchBytes,
    children,
    check,
    list,
    upload,
    async read(path: string) {
      const item = await check(path, 'file');
      if (item.sizeBytes > 128 * 1024) throw new PublicError('Text file exceeds 128 KiB.');
      const data = await api.download(
        '/api/filemanager/download?' + new URLSearchParams({ path: full(path) }),
        128 * 1024,
      );
      if (data.includes(0)) throw new PublicError('Binary file. Choose a UTF-8 text file.');
      return { path, text: new TextDecoder('utf8', { fatal: true }).decode(data) };
    },
    async mkdir(path: string) {
      await check(parent(path));
      return api.empty('/api/filemanager-actions/mkdir', { path: full(path) });
    },
    async move(path: string, to: string) {
      await check(path, 'file');
      await check(parent(to));
      return api.empty('/api/filemanager-actions/move', {
        source: full(path),
        destination: full(to),
        overwrite: false,
      });
    },
    async trash(path: string) {
      await check(path, 'file');
      return api.empty('/api/filemanager-actions/remove', { paths: [full(path)], trash: true });
    },
  };
}
function parent(path: string) {
  return path.includes('/') ? posix.dirname(path) : '';
}

export async function manifest(name: string) {
  const root = join(staging, bundle.parse(name));
  const entries: { path: string; hash: string; size: number }[] = [];
  const dirs: string[] = [];
  let total = 0;
  const fail = () =>
    new PublicError(
      'Use a staged build without links, hidden or secret files. Limit 500 entries, 10 MiB/file and 50 MiB total.',
    );
  async function walk(relative: string) {
    const folder = join(root, relative);
    if ((await realpath(folder)) !== folder) throw fail();
    for (const child of (await readdir(folder)).sort()) {
      const path = relative ? relative + '/' + child : child;
      if (
        !filePath.safeParse(path).success ||
        child.startsWith('.') ||
        /\.(?:pem|key|sql|pfx|p12)$/i.test(child) ||
        entries.length + dirs.length >= 500
      )
        throw fail();
      const item = await lstat(join(root, path));
      if (item.isDirectory()) {
        dirs.push(path);
        await walk(path);
        continue;
      }
      if (
        !item.isFile() ||
        item.nlink !== 1 ||
        item.size > 10 * 1024 * 1024 ||
        (total += item.size) > 50 * 1024 * 1024
      )
        throw fail();
      const bytes = await read(path);
      entries.push({ path, hash: digest(bytes), size: bytes.length });
    }
  }
  async function read(path: string) {
    filePath.parse(path);
    const file = join(root, path);
    if ((await realpath(file)) !== file) throw fail();
    const handle = await open(
      file,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    try {
      const s = await handle.stat();
      if (!s.isFile() || s.nlink !== 1 || s.size > 10 * 1024 * 1024) throw fail();
      return await handle.readFile();
    } finally {
      await handle.close();
    }
  }
  try {
    await walk('');
  } catch (e) {
    if (e instanceof PublicError) throw e;
    throw new PublicError('Cannot read staged build at ' + root);
  }
  if (!entries.length) throw fail();
  entries.sort((a, b) => Number(a.path.endsWith('.html')) - Number(b.path.endsWith('.html')));
  return { total, dirs, entries, read };
}
function digest(bytes: Buffer) {
  return createHash('sha256').update(bytes).digest('hex');
}

type Site = ReturnType<typeof website>;
const mib = 1024 * 1024;
const maxFile = 10 * mib;
const maxTotal = 50 * mib;
const uuid = z.string().uuid();
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const history = join(dirname(configPath), 'deployments');
const fileEntry = z.object({ path: filePath, previous: hash.nullable(), deployed: hash });
const snapshot = z
  .object({
    id: uuid,
    account: hash,
    domain: z.string(),
    created: z.string(),
    files: z.array(fileEntry).max(500),
    completed: z.number().int().nonnegative(),
    state: z.enum(['deploying', 'deployed', 'rolling-back', 'rolled-back']),
  })
  .refine((s) => s.completed <= s.files.length);
type Snapshot = z.infer<typeof snapshot>;
const accountId = (api: Panel) => digest(Buffer.from(JSON.stringify([api.origin, api.username])));

export async function readPrivate(file: string, max: number) {
  try {
    if ((await realpath(file)) !== file) throw Error();
    const fh = await open(
      file,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    try {
      const s = await fh.stat();
      if (
        !s.isFile() ||
        s.nlink !== 1 ||
        s.size > max ||
        (process.getuid && (s.uid !== process.getuid() || s.mode & 0o077))
      )
        throw Error();
      const data = await fh.readFile();
      if (data.length !== s.size) throw Error();
      return data;
    } finally {
      await fh.close();
    }
  } catch {
    throw new PublicError('Expected an owner-only regular backup file within the size limit.');
  }
}

function folder(id: string) {
  return join(history, uuid.parse(id));
}
async function save(s: Snapshot) {
  const dir = folder(s.id);
  if ((await realpath(dir)) !== dir) throw new PublicError('Linked deployment history is not supported.');
  const temp = join(dir, randomUUID() + '.tmp');
  await writeFile(temp, JSON.stringify(s), { mode: 0o600, flag: 'wx' });
  await rename(temp, join(dir, 'manifest.json'));
}
async function load(api: Panel, id: string) {
  const data = await readPrivate(join(folder(id), 'manifest.json'), 1024 * 1024);
  const s = snapshot.parse(JSON.parse(data.toString()));
  if (s.id !== id || s.account !== accountId(api))
    throw new PublicError('Deployment does not belong to this account.');
  return s;
}
export async function deployments(api: Panel, domain: string) {
  const found = [];
  let ids: string[];
  try {
    ids = await readdir(history);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
  for (const id of ids) {
    if (!uuid.safeParse(id).success) continue;
    try {
      const s = await load(api, id);
      if (s.domain === domain)
        found.push({ deploymentId: id, created: s.created, state: s.state, confirmedUploads: s.completed });
    } catch {
      /* Ignore unreadable, incomplete or different-account snapshots. */
    }
  }
  return found.sort((a, b) => b.created.localeCompare(a.created));
}

export async function deploy(
  site: Site,
  plan: Awaited<ReturnType<typeof manifest>>,
  target: string,
  overwrite: boolean,
) {
  const dest = (p: string) => filePath.parse(target ? target + '/' + p : p);
  const staged = new Map<string, Buffer>();
  const missing = new Set<string>();
  const original = new Map<string, Buffer>();
  const journal: Snapshot = {
    id: randomUUID(),
    account: site.account,
    domain: site.domain,
    created: new Date().toISOString(),
    files: [],
    completed: 0,
    state: 'deploying',
  };
  let total = 0;
  for (const entry of plan.entries) {
    const path = dest(entry.path);
    const bytes = await plan.read(entry.path);
    if (digest(bytes) !== entry.hash || (total += bytes.length) > maxTotal)
      throw new PublicError('Staged file changed. Preview again.');
    staged.set(path, bytes);
  }
  // Inspect every remote parent and collect original bytes before the first mutation.
  total = 0;
  for (const relative of ['', ...plan.dirs]) {
    const here = relative ? dest(relative) : target;
    if (missing.has(here)) {
      for (const dir of plan.dirs.filter((d) => parent(d) === relative)) missing.add(dest(dir));
      continue;
    }
    const children = await site.children(here);
    for (const dir of plan.dirs.filter((d) => parent(d) === relative)) {
      const item = children.get(posix.basename(dir));
      if (!item) missing.add(dest(dir));
      else if (item.symlink || item.type !== 'dir')
        throw new PublicError('Conflicting directory: ' + dest(dir));
    }
    for (const entry of plan.entries.filter((e) => parent(e.path) === relative)) {
      const item = children.get(posix.basename(entry.path));
      if (!item) continue;
      const path = dest(entry.path);
      if (!overwrite || item.symlink || item.type !== 'file')
        throw new PublicError('Conflicting destination: ' + path);
      const bytes = await site.fetchBytes(path, maxFile);
      if ((total += bytes.length) > maxTotal) throw new PublicError('Rollback snapshot exceeds 50 MiB.');
      original.set(path, bytes);
    }
  }
  await mkdir(history, { recursive: true, mode: 0o700 });
  if ((await realpath(history)) !== history)
    throw new PublicError('Linked deployment history is not supported.');
  const dir = folder(journal.id);
  await mkdir(dir, { mode: 0o700 });
  const stored = new Set<string>();
  for (const [path, bytes] of staged) {
    const old = original.get(path);
    const previous = old ? digest(old) : null;
    if (old && previous && !stored.has(previous)) {
      await writeFile(join(dir, previous), old, { flag: 'wx', mode: 0o600 });
      stored.add(previous);
    }
    journal.files.push({ path, previous, deployed: digest(bytes) });
  }
  await save(journal);
  const done: string[] = [];
  let current = target;
  try {
    for (const path of missing) {
      current = path;
      await site.mkdir(path);
    }
    for (const [path, bytes] of staged) {
      current = path;
      const old = original.get(path);
      if (old && digest(await site.fetchBytes(path, maxFile)) !== digest(old))
        throw new PublicError('Remote file changed during deployment.');
      await site.upload(path, bytes, !!old);
      done.push(path);
      journal.completed++;
      await save(journal);
    }
    journal.state = 'deployed';
    await save(journal);
    return { uploaded: done, deploymentId: journal.id };
  } catch (e) {
    throw new PublicError(
      'Deployment ' +
        journal.id +
        ' stopped at ' +
        current +
        ' after ' +
        done.length +
        ' confirmed uploads. Inspect that path before rollback. ' +
        (e instanceof PublicError ? e.message : ''),
    );
  }
}

export async function rollbackPlan(api: Panel, domain: string, id: string) {
  const s = await load(api, id);
  if (s.domain !== domain || !s.completed || s.state === 'rolled-back')
    throw new PublicError('No recoverable deployment for this domain and ID.');
  const changes = s.files.slice(0, s.completed).filter((e) => e.previous !== e.deployed);
  return {
    summary: {
      domain,
      deploymentId: id,
      restore: changes.filter((c) => c.previous).map((c) => c.path),
      trash: changes.filter((c) => !c.previous).map((c) => c.path),
      state: s.state,
    },
    execute: async (api: Panel) => {
      const current = await load(api, id);
      if (JSON.stringify(current) !== JSON.stringify(s))
        throw new PublicError('Deployment changed. Preview again.');
      const site = website(api, domain);
      async function needsRestore(c: z.infer<typeof fileEntry>) {
        const exists = (await site.children(parent(c.path))).has(posix.basename(c.path));
        const actual = exists ? digest(await site.fetchBytes(c.path, maxFile)) : null;
        if (actual === c.previous) return false;
        if (actual !== c.deployed)
          throw new PublicError('Changed since deployment. Refusing to overwrite ' + c.path);
        return true;
      }
      const prior = new Map<string, Buffer>();
      let total = 0;
      for (const c of changes) {
        await needsRestore(c);
        if (!c.previous || prior.has(c.previous)) continue;
        const bytes = await readPrivate(join(folder(id), c.previous), maxFile);
        if (digest(bytes) !== c.previous || (total += bytes.length) > maxTotal)
          throw new PublicError('Invalid original file in snapshot.');
        prior.set(c.previous, bytes);
      }
      const restored: string[] = [];
      const trashed: string[] = [];
      current.state = 'rolling-back';
      await save(current);
      for (const c of changes) {
        if (!(await needsRestore(c))) continue;
        if (c.previous) {
          await site.upload(c.path, prior.get(c.previous)!, true);
          restored.push(c.path);
        } else {
          await site.trash(c.path);
          trashed.push(c.path);
        }
      }
      current.state = 'rolled-back';
      await save(current);
      return { deploymentId: id, restored, trashed };
    },
  };
}
