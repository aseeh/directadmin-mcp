import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, stat, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

test('management over stdio, every plan and apply, and rejected operations', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'asura-management-'));
  const client = new Client({ name: 'test', version: '1' });
  t.after(async () => {
    await client.close();
    await rm(home, { recursive: true, force: true });
  });
  const config = join(home, '.config/asura-mcp');
  const staged = join(home, '.local/share/asura-mcp/staging/test');
  await mkdir(config, { recursive: true });
  await mkdir(join(staged, 'assets'), { recursive: true });
  const configFile = join(config, 'credentials.json');
  const save = (loginKey: string) =>
    writeFile(
      configFile,
      JSON.stringify({ origin: 'https://panel.example:2222', username: 'demo', loginKey }),
      { mode: 0o600 },
    );
  await save('fake-key');
  await writeFile(join(staged, 'index.html'), 'hi');
  await writeFile(join(staged, 'assets/logo.png'), new Uint8Array([0, 255]));
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['--import', './test/management-panel.ts', 'src/server.ts'],
      env: { HOME: home },
    }),
  );
  async function call(name: string, args: Record<string, unknown>, reject = false) {
    const result = await client.callTool({ name: 'asura_' + name, arguments: args });
    const text = (result.content as { text: string }[])[0].text;
    assert.equal(!!result.isError, reject, name + ' ' + text);
    assert.doesNotMatch(text, /fake-key|"password":/);
    return reject ? null : JSON.parse(text);
  }
  const site = { domain: 'example.com' };
  const file = { ...site, path: 'index.html' };
  const sub = { ...site, subdomain: 'app' };
  const dns = { ...site, name: 'www', type: 'A', value: '192.0.2.1' };
  const mail = { ...site, user: 'demo2' };
  const db = { database: 'demo_db' };
  const build = { ...site, bundle: 'test' };
  const first = await call('preview_write_file', { ...file, text: 'hello' });
  await assert.rejects(stat(join(home, 'requests')));
  const token = { changeId: first.changeId };
  await call('cancel_change', token);
  await call('apply_change', token, true);
  const previous = await call('preview_delete_database', db);
  await save('different');
  await call('apply_change', { changeId: previous.changeId }, true);
  await save('fake-key');
  await assert.rejects(stat(join(home, 'requests')));
  assert.deepEqual(await call('get_account_limits', {}), {
    mainDomain: 'example.com',
    limits: { quota: '10' },
  });
  await call('preview_delete_domain', site, true);
  await call('preview_delete_domain', { domain: 'missing.example' }, true);
  assert.deepEqual((await call('list_mailboxes', site)).mailboxes, []);
  assert.equal((await call('list_databases', {})).databases.length, 1);
  assert.equal((await call('list_dns', site)).records.length, 1);
  assert.equal((await call('get_ssl', site)).certs.length, 0);
  assert.equal((await call('list_files', site)).files.length, 0);
  assert.equal((await call('read_file', file)).text, 'hello');
  for (const path of ['../secret', '/etc/passwd', 'a/../b', '.env', '.git/key', 'link'])
    await call('read_file', { ...site, path }, true);
  await call('preview_delete_database', { database: 'other_db' }, true);
  await call('preview_add_dns', { ...dns, value: 'bad-ip' }, true);
  for (const [name, args] of Object.entries({
    write_file: { ...file, text: 'hello' },
    create_directory: { ...site, path: 'assets' },
    move_file: { ...file, to: 'new.html' },
    trash_file: file,
    deploy: build,
    backup_site: site,
    backup_database: db,
    create_database: { suffix: 'app' },
    delete_domain: { domain: 'second.example' },
    delete_database: db,
    create_mailbox: mail,
    delete_mailbox: mail,
    create_subdomain: sub,
    delete_subdomain: sub,
    add_dns: dns,
    edit_dns: { ...dns, newValue: '192.0.2.2' },
    delete_dns: dns,
    provision_ssl: site,
  })) {
    const plan = await call('preview_' + name, args);
    assert.equal(plan.previewOnly, true);
    const apply = { changeId: plan.changeId };
    const result = await call('apply_change', apply);
    await call('apply_change', apply, true);
    if (name === 'deploy') assert.deepEqual(result.uploaded, ['assets/logo.png', 'index.html']);
    if (result.credentialFile || result.path)
      assert.equal((await stat(result.credentialFile || result.path)).mode & 0o777, 0o600);
  }
  const changed = await call('preview_deploy', build);
  await writeFile(join(staged, 'assets/logo.png'), 'different');
  await call('apply_change', { changeId: changed.changeId }, true);
  await symlink(configFile, join(staged, 'secret'));
  await call('preview_deploy', build, true);
  const audit = await readFile(join(config, 'audit.jsonl'), 'utf8');
  assert.match(audit, /preview_create_mailbox/);
  assert.match(audit, /"phase":"success"/);
  assert.match(audit, /"phase":"failure"/);
  assert.doesNotMatch(audit, /fake-key|demo2|example.com|changeId|password|index.html/);
  assert.doesNotMatch(await readFile(join(home, 'requests'), 'utf8'), /fake-key/);
});
