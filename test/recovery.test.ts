import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, realpath, mkdir, readFile, writeFile, symlink, rm, stat, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';

// Resolve module-level profile paths inside a disposable home before loading any server modules.
test('deployment journals and SQL recovery use a disposable account', async (t) => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'asura-restore-')));
  const before = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    ASURA_PROFILE: process.env.ASURA_PROFILE,
  };
  Object.assign(process.env, { HOME: home, USERPROFILE: home, ASURA_PROFILE: 'default' });
  t.after(async () => {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(home, { recursive: true, force: true });
  });
  const { manifest, website, deploy, deployments, rollbackPlan } = await import('../src/files.ts');
  const { restoreDatabasePlan } = await import('../src/recovery.ts');
  const { directAdmin } = await import('../src/directadmin.ts');
  const { configPath } = await import('../src/config.ts');
  const profile = join(home, '.config/asura-mcp');
  assert.equal(configPath, join(profile, 'credentials.json'));
  const staged = join(home, '.local/share/asura-mcp/staging/example');
  await mkdir(join(staged, 'assets'), { recursive: true });
  await writeFile(join(staged, 'index.html'), 'updated');
  await writeFile(join(staged, 'assets/new.js'), 'code');
  const build = await manifest('example');
  const domain = 'example.com';
  const root = 'domains/example.com/public_html';
  const remote = new Map<string, string>([[root + '/index.html', 'original']]);
  const dirs = new Set([root]);
  const events: string[] = [];
  let failUpload = false;
  let tableCount = 1;
  let failExport = false;
  let clean = '';
  const cfg = { origin: 'https://example.com:2222', username: 'demo', loginKey: 'fake-key' };
  function info(path: string) {
    return {
      name: path.split('/').at(-1),
      type: dirs.has(path) ? 'dir' : 'file',
      symlink: false,
      mode: 'mock',
      sizeBytes: remote.get(path)?.length || 0,
      modifyTime: 'today',
    };
  }
  const fake: typeof fetch = async (url, options) => {
    const { pathname, searchParams: q } = new URL(String(url));
    const body = options?.body;
    const path = q.get('path')!;
    if (pathname === '/api/filemanager/list' && dirs.has(path)) {
      const files = [...remote.keys(), ...dirs]
        .filter((x) => x.startsWith(path + '/') && !x.slice(path.length + 1).includes('/'))
        .map(info);
      return Response.json({ canonicalPath: path, files, filesTotal: files.length });
    }
    if (pathname === '/api/filemanager/stat' && (dirs.has(path) || remote.has(path)))
      return Response.json({ canonicalPath: path, info: info(path) });
    if (pathname === '/api/filemanager/download' && remote.has(path)) return new Response(remote.get(path));
    if (pathname === '/api/db-show/databases')
      return Response.json([
        { database: 'demo_db', sizeBytes: 30, userCount: 1, definerIssues: 0, tableCount },
      ]);
    if (pathname === '/api/db-manage/databases/demo_db/export') {
      events.push('export');
      return new Response(failExport ? new Uint8Array([31, 139]) : gzipSync('SELECT 1;'));
    }
    if (options?.method !== 'POST') return new Response(null, { status: 404 });
    const data = typeof body === 'string' ? JSON.parse(body) : {};
    if (pathname.endsWith('/mkdir')) {
      events.push('mkdir');
      dirs.add(data.path);
    } else if (pathname.endsWith('/upload') && body instanceof FormData) {
      const file = q.get('dir') + '/' + q.get('name');
      if (failUpload && file.endsWith('index.html')) return new Response(null, { status: 409 });
      events.push('upload');
      assert.equal(String(remote.has(file)), q.get('overwrite'));
      remote.set(file, await (body.get('file') as Blob).text());
    } else if (pathname.endsWith('/remove') && data.trash) {
      events.push('trash');
      remote.delete(data.paths[0]);
    } else if (pathname === '/api/db-manage/databases/demo_db/import' && body instanceof FormData) {
      events.push('import');
      clean = q.get('clean')!;
      assert.ok(body.get('sqlfile') instanceof Blob);
    } else return new Response(null, { status: 400 });
    return new Response(null, { status: 204 });
  };
  const api = directAdmin(cfg, fake);
  const site = website(api, domain);
  await t.test('preflight and rollback reject conflicts before the first mutation', async () => {
    await assert.rejects(deploy(site, build, '', false), /Conflicting/);
    assert.deepEqual(events, []);
    const { deploymentId } = await deploy(site, build, '', true);
    assert.deepEqual(events, ['mkdir', 'upload', 'upload']);
    const dir = join(profile, 'deployments', deploymentId);
    const original = join(dir, createHash('sha256').update('original').digest('hex'));
    assert.equal(await readFile(original, 'utf8'), 'original');
    if (process.getuid) assert.equal((await stat(original)).mode & 0o777, 0o600);
    assert.equal((await deployments(api, domain))[0].deploymentId, deploymentId);
    await assert.rejects(
      rollbackPlan(directAdmin({ ...cfg, origin: 'https://other.example' }, fake), domain, deploymentId),
    );
    await assert.rejects(rollbackPlan(api, 'other.example', deploymentId));
    const action = await rollbackPlan(api, domain, deploymentId);
    remote.set(root + '/index.html', 'later');
    await assert.rejects(action.execute(api), /Changed since/);
    assert.deepEqual(events, ['mkdir', 'upload', 'upload']);
    remote.set(root + '/index.html', 'updated');
    await writeFile(original, 'modified');
    await assert.rejects(action.execute(api), /Invalid original/);
    assert.deepEqual(events, ['mkdir', 'upload', 'upload']);
    await writeFile(original, 'original');
    await action.execute(api);
    assert.equal(remote.get(root + '/index.html'), 'original');
    assert.equal(remote.has(root + '/assets/new.js'), false);
    await assert.rejects(action.execute(api), /changed/);
    await assert.rejects(rollbackPlan(api, domain, deploymentId), /No recoverable/);
  });
  await t.test('partial deployment recovery touches only acknowledged uploads', async () => {
    failUpload = true;
    await assert.rejects(deploy(site, build, '', true), /after 1 confirmed/);
    const partial = (await deployments(api, domain)).find((s) => s.state === 'deploying')!;
    assert.equal(partial.confirmedUploads, 1);
    const action = await rollbackPlan(api, domain, partial.deploymentId);
    await action.execute(api);
    assert.equal(remote.has(root + '/assets/new.js'), false);
    assert.equal(remote.get(root + '/index.html'), 'original');
  });
  await t.test('guarded SQL restore, stale source detection and safety export', async () => {
    events.length = 0;
    const backups = join(profile, 'backups');
    await mkdir(backups);
    const input = { database: 'demo_db', source: 'demo.sql.gz', replace: true };
    const dump = join(backups, input.source);
    await writeFile(dump, gzipSync('SELECT 2;'), { mode: 0o600 });
    await assert.rejects(restoreDatabasePlan(api, { ...input, source: '../demo.sql.gz' }));
    await assert.rejects(restoreDatabasePlan(api, { ...input, database: 'other_db' }));
    await assert.rejects(restoreDatabasePlan(api, { ...input, replace: false }), /Nonempty/);
    if (process.getuid) {
      await symlink(dump, join(backups, 'link.sql.gz'));
      await assert.rejects(restoreDatabasePlan(api, { ...input, source: 'link.sql.gz' }));
      await chmod(dump, 0o644);
      await assert.rejects(restoreDatabasePlan(api, input));
      await chmod(dump, 0o600);
    }
    const plan = await restoreDatabasePlan(api, input);
    await writeFile(dump, gzipSync('SELECT 3;'));
    await assert.rejects(plan.execute(api), /Backup changed/);
    assert.deepEqual(events, []);
    failExport = true;
    await assert.rejects((await restoreDatabasePlan(api, input)).execute(api), /Cannot verify/);
    assert.deepEqual(events, ['export']);
    failExport = false;
    const result = await (await restoreDatabasePlan(api, input)).execute(api);
    assert.ok(result.previous);
    assert.deepEqual(events, ['export', 'export', 'import']);
    assert.equal(clean, 'true');
    tableCount = 0;
    await writeFile(join(backups, 'demo.sql'), 'SELECT 4;', { mode: 0o600 });
    await (await restoreDatabasePlan(api, { ...input, source: 'demo.sql', replace: false })).execute(api);
    assert.equal(clean, 'false');
  });
});
