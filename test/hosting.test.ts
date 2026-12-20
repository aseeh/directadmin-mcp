import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { z } from 'zod';
import type { Plan, Register, Planned } from '../src/server.ts';

test('hosting tools exercise seven reads and sixteen guarded changes with a simulated DirectAdmin account', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'da-hosting-'));
  const prior = process.env.HOME;
  const profile = process.env.USERPROFILE;
  process.env.HOME = process.env.USERPROFILE = home;
  t.after(async () => {
    if (prior === undefined) delete process.env.HOME;
    else process.env.HOME = prior;
    if (profile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = profile;
    await rm(home, { recursive: true, force: true });
  });
  const { registerHosting } = await import('../src/hosting.ts');
  const { directAdmin } = await import('../src/directadmin.ts');
  const { configPath } = await import('../src/config.ts');
  assert.ok(configPath.startsWith(home));
  const mutations: { path: string; body: URLSearchParams }[] = [];
  const api = directAdmin(
    { username: 'demo', origin: 'https://panel.example', loginKey: 'test-key' },
    async (url, options) => {
      const u = new URL(String(url));
      const path = u.pathname;
      if (options?.method === 'GET') {
        if (path === '/api/filemanager/stat')
          return Response.json({
            canonicalPath: u.searchParams.get('path'),
            info: {
              name: 'task.php',
              type: 'file',
              sizeBytes: 12,
              mode: 'rw',
              modifyTime: 'today',
              symlink: false,
            },
          });
        if (path === '/api/emailvacation/example.com')
          return Response.json({ sales: { startTime: 'a', endTime: 'b', message: 'secret' } });
        const data: Record<string, string> = {
          SHOW_DOMAINS: 'list[]=example.com',
          ADDITIONAL_DOMAINS:
            u.searchParams.get('domain') === 'example.com'
              ? 'has_php_selector=yes&php1_select=1&php1_ver=8.3'
              : 'has_php_selector=no',
          FTP: 'sales@demo.com=/secret',
          FTP_SHOW: 'type=user&user=sales',
          REDIRECT: '/a=' + encodeURIComponent('type=302&to=https://example.com/b?secret'),
          CRON_JOBS: '0001=0 * * * * secret&MAILTO=secret',
          EMAIL_AUTORESPONDER: 'sales=secret',
          EMAIL_FORWARDERS: 'sales=demo@example.com,|secret',
        };
        return new Response(data[path.slice('/CMD_API_'.length)] || '', { status: 200 });
      }
      const body = options?.body;
      mutations.push({ path, body: body instanceof URLSearchParams ? body : new URLSearchParams() });
      if (path === '/api/emailvacation/example.com/sales') {
        if (options?.method === 'PUT') assert.equal(JSON.parse(String(body)).plainContent, true);
        else assert.equal(options?.method, 'DELETE');
        return new Response(null, { status: 204 });
      }
      assert.equal(options?.method, 'POST');
      assert.ok(body instanceof URLSearchParams);
      if (path === '/CMD_API_FTP' && body.get('action') === 'create') {
        assert.ok(body.get('passwd'));
        assert.equal(body.get('passwd'), body.get('passwd2'));
        assert.equal(body.get('type'), 'user');
      }
      return new Response('error=0');
    },
  );
  type Args = Record<string, unknown>;
  const reads = new Map<string, (args: Args) => Promise<unknown>>();
  const plans = new Map<string, (args: Args) => Promise<Planned>>();
  const register: Register = (name, _description, shape, handler) => {
    reads.set(name, async (args) => handler(api, z.object(shape).parse(args)));
  };
  const plan: Plan = (name, _description, shape, handler) => {
    plans.set(name, async (args) => handler(api, z.object(shape).parse(args)));
  };
  registerHosting(register, plan);
  assert.equal(reads.size, 7);
  const domain = 'example.com';
  const address = { domain, user: 'sales' };
  const site = { domain };
  let fingerprint = '';
  for (const [name, read] of reads) {
    const data = await read(site);
    assert.doesNotMatch(JSON.stringify(data), /secret/);
    if (name === 'list_cron_jobs')
      fingerprint = (data as { jobs: { fingerprint: string }[] }).jobs[0].fingerprint;
  }
  const job = {
    domain,
    script: 'task.php',
    minute: '*/5',
    hour: '*',
    dayofmonth: '*',
    month: '1-12',
    dayofweek: '1,5',
  };
  const forward = { ...address, email: 'target@example.com' };
  const operations: Record<string, [Args, string]> = {
    create_domain: [site, 'DOMAIN'],
    set_default_domain: [site, 'DOMAIN'],
    set_php_version: [{ domain, primarySlot: 2 }, 'DOMAIN'],
    create_redirect: [{ domain, from: '/a', to: 'https://example.com/b' }, 'REDIRECT'],
    delete_redirect: [{ domain, from: '/a' }, 'REDIRECT'],
    create_ftp_account: [address, 'FTP'],
    delete_ftp_account: [address, 'FTP'],
    create_cron_job: [job, 'CRON_JOBS'],
    delete_cron_job: [{ id: '0001', fingerprint }, 'CRON_JOBS'],
    create_forwarder: [forward, 'EMAIL_FORWARDERS'],
    edit_forwarder: [forward, 'EMAIL_FORWARDERS'],
    delete_forwarder: [address, 'EMAIL_FORWARDERS'],
    create_autoresponder: [{ ...address, message: 'Away' }, 'EMAIL_AUTORESPONDER'],
    delete_autoresponder: [address, 'EMAIL_AUTORESPONDER'],
    set_vacation_reply: [
      { ...address, message: 'away', startTime: '2030-01-01T00:00:00Z', endTime: '2030-01-02T00:00:00Z' },
      '/api/emailvacation/example.com/sales',
    ],
    delete_vacation_reply: [address, '/api/emailvacation/example.com/sales'],
  };
  assert.equal(plans.size, Object.keys(operations).length);
  for (const [name, [args, endpoint]] of Object.entries(operations)) {
    const before = mutations.length;
    const preview = await plans.get(name)!(args);
    assert.equal(before, mutations.length);
    const value = await preview.execute(api);
    assert.equal(mutations.length, before + 1);
    const { path, body } = mutations.at(-1)!;
    assert.equal(path, endpoint.startsWith('/') ? endpoint : '/CMD_API_' + endpoint);
    if (name === 'create_ftp_account') {
      const file = (value as { credentialFile: string }).credentialFile;
      assert.ok(file.startsWith(home));
      if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
    }
    if (name === 'create_cron_job')
      assert.equal(
        body.get('command'),
        '/usr/local/bin/php /home/demo/domains/example.com/public_html/task.php',
      );
    if (name === 'create_redirect') assert.equal(body.get('type'), '302');
    if (name === 'set_php_version') assert.equal(body.get('php1_select'), '2');
  }
  for (const args of [
    { script: 'task;id.php' },
    { script: '../task.php' },
    { hour: '25' },
    { minute: '*/0' },
    { minute: '5\n*' },
  ])
    await assert.rejects(plans.get('create_cron_job')!({ ...job, ...args }));
  for (const to of ['file:///tmp/x', 'https://example.com/\nx', 'https://pass@host.example/'])
    await assert.rejects(plans.get('create_redirect')!({ domain, from: '/x', to }));
  await assert.rejects(plans.get('set_php_version')!({ domain: 'missing.example', primarySlot: 1 }));
  const stale = await plans.get('delete_cron_job')!({ id: '0001', fingerprint: '0'.repeat(64) });
  await assert.rejects(stale.execute(api), /changed/);
  const system = await plans.get('delete_ftp_account')!({ domain, user: 'demo' });
  await assert.rejects(system.execute(api), /cannot/);
  assert.equal(mutations.length, 16);
});
