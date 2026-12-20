import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { credentials } from '../src/config.ts';
import { directAdmin } from '../src/directadmin.ts';

const config = { origin: 'https://panel.example:2222', username: 'demo', loginKey: 'fake-key' };

test('stdio discovery, credential reload and four read-only panel commands', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'asura-test-'));
  const client = new Client({ name: 'test', version: '1' });
  t.after(async () => {
    await client.close();
    await rm(home, { recursive: true, force: true });
  });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['--import', './test/fake-panel.ts', 'src/server.ts'],
      env: { HOME: home },
    }),
  );
  const { tools } = await client.listTools();
  assert.equal(tools.length, 56);
  assert.equal(new Set(tools.map((t) => t.name)).size, tools.length);
  assert.equal(tools.filter((tool) => tool.annotations?.readOnlyHint).length, 18);
  const call = (name: string, args = {}) => client.callTool({ name: 'asura_' + name, arguments: args });
  assert.match(JSON.stringify(await call('list_domains')), /npm run setup/);
  const path = join(home, '.config/asura-mcp/credentials.json');
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(config));
  await chmod(path, 0o644);
  assert.match(JSON.stringify(await call('list_domains')), /chmod 600/);
  await chmod(path, 0o600);
  const domain = { domain: 'example.com' };
  for (const [name, args, expected] of [
    ['list_domains', {}, { domains: ['example.com', 'other.example'] }],
    ['get_usage', {}, { bandwidth: '10', quota: '42', mysql: '2' }],
    ['list_subdomains', domain, { ...domain, subdomains: ['www'] }],
    ['list_mailboxes', domain, { ...domain, mailboxes: ['info', 'orders'] }],
  ] as const) {
    const result = await call(name, args);
    assert.deepEqual(result.content, [{ type: 'text', text: JSON.stringify(expected) }]);
  }
  const denied = await call('list_mailboxes', { domain: 'unknown.example' });
  assert.ok(denied.isError);
  assert.doesNotMatch(JSON.stringify(denied), /fake-key/);
  assert.match(JSON.stringify(await call('list_subdomains', { domain: 'a.com&action=create' })), /invalid/i);
});

test('reject unsafe origins', () => {
  for (const origin of ['http://panel.example', 'https://x:y@panel.example', 'https://panel.example/login'])
    assert.equal(credentials.safeParse({ ...config, origin }).success, false);
});

test('reject redirects, HTML login pages, malformed data, oversized results and network errors', async () => {
  for (const response of [
    new Response('fake-key', { status: 302 }),
    new Response('fake-key', { status: 401 }),
    new Response('<html>fake-key</html>'),
    new Response('error=1&details=fake-key'),
    new Response('bad input'),
    new Response(''),
    new Response('x'.repeat(1048577)),
    null,
  ]) {
    const panel = directAdmin(config, async () => {
      if (!response) throw new Error('fake-key');
      return response;
    });
    await assert.rejects(panel.domains(), (err) => err instanceof Error && !err.message.includes('fake-key'));
  }
});

test('diagnose panel refusals without printing response text or retrying', async () => {
  for (const [status, body, hint] of [
    [401, '', 'Authentication refused'],
    [401, 'details=Login+Key+has+expired', 'Key expiry'],
    [403, 'IP address is blocked', 'IP restriction'],
    [200, 'error=1&text=Command%20not%20allowed', 'Command denied'],
    [429, '', 'Rate limit'],
  ] as const) {
    let calls = 0;
    const api = directAdmin(config, async () => {
      calls++;
      return new Response(body ? body + '&details=fake-key' : null, { status });
    });
    await assert.rejects(
      api.domains(),
      (err) =>
        err instanceof Error &&
        err.message.includes('HTTP ' + status + ' for CMD_API_SHOW_DOMAINS') &&
        err.message.includes(hint) &&
        !err.message.includes('fake-key'),
    );
    assert.equal(calls, 1);
  }
});

test('subdomain-only setup verifies before saving and preserves previous credentials on failure', async (t) => {
  const { spawnSync } = await import('node:child_process');
  const { stat, readFile } = await import('node:fs/promises');
  const home = await mkdtemp(join(tmpdir(), 'asura-setup-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const path = join(home, '.config/asura-mcp/credentials.json');
  const run = (...domains: string[]) =>
    spawnSync(
      process.execPath,
      ['--import', './test/fake-panel.ts', 'src/connect.ts', config.origin, config.username, ...domains],
      { input: config.loginKey, env: { HOME: home }, encoding: 'utf8' },
    );
  assert.equal(run().status, 0);
  const success = run('example.com');
  assert.equal(success.status, 0);
  assert.doesNotMatch(success.stdout + success.stderr, /fake-key/);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  const before = await readFile(path, 'utf8');
  assert.deepEqual(JSON.parse(before), config);
  const denied = run('unknown.example');
  assert.equal(denied.status, 1);
  assert.doesNotMatch(denied.stdout + denied.stderr, /fake-key/);
  assert.equal(await readFile(path, 'utf8'), before);
});
