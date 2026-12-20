import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join, posix } from 'node:path';
import { lstat, readdir, open, constants, realpath } from 'node:fs/promises';
import { z } from 'zod';
import { PublicError } from './config.ts';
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
  return {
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
    const file = join(root, path);
    if ((await realpath(file)) !== file) throw fail();
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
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

export async function deploy(
  site: ReturnType<typeof website>,
  plan: Awaited<ReturnType<typeof manifest>>,
  target: string,
  overwrite: boolean,
) {
  const dest = (p: string) => (target ? target + '/' + p : p);
  const existing = new Map<string, Set<string>>();
  const done: string[] = [];
  let current = target;
  try {
    for (const dir of ['', ...plan.dirs]) {
      const here = dir ? dest(dir) : target;
      current = here;
      if (dir && !existing.get(parent(dir))?.has(posix.basename(dir))) await site.mkdir(here);
      const { files, filesTotal } = await site.list(here, 1000);
      if (files.length < filesTotal) throw new PublicError('Directory too large for deployment preflight.');
      existing.set(dir, new Set(files.filter((f) => f.type === 'dir' && !f.symlink).map((f) => f.name)));
      const children = new Map(files.map((f) => [f.name, f]));
      for (const item of plan.entries.filter((x) => parent(x.path) === dir)) {
        const match = children.get(posix.basename(item.path));
        if (match && (!overwrite || match.symlink || match.type !== 'file')) {
          current = dest(item.path);
          throw new PublicError('Conflicting destination.');
        }
      }
    }
    for (const item of plan.entries) {
      current = dest(item.path);
      const bytes = await plan.read(item.path);
      if (digest(bytes) !== item.hash) throw new PublicError('Staged file changed. Preview again.');
      await site.upload(current, bytes, overwrite);
      done.push(current);
    }
    return { uploaded: done };
  } catch (e) {
    throw new PublicError(
      'Deployment stopped at ' +
        current +
        ' after ' +
        done.length +
        ' uploads. Changes may be partial. ' +
        (e instanceof PublicError ? e.message : 'Check the staged build.'),
    );
  }
}
