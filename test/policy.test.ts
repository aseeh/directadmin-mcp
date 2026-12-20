import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, stat, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const env = {
  ASURA_ORIGIN: 'https://panel.example:2222',
  ASURA_USERNAME: 'demo',
  ASURA_LOGIN_KEY: 'fake-key',
};
async function fixture(t: TestContext, overrides: Record<string, string> = {}) {
  const home = await mkdtemp(join(tmpdir(), 'asura-profile-'));
  const client = new Client({ name: 'policy', version: '1' });
  t.after(async () => {
    await client.close();
    await rm(home, { force: true, recursive: true });
  });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['--import', './test/fake-panel.ts', 'src/server.ts'],
      env: { HOME: home, USERPROFILE: home, ...overrides },
    }),
  );
  const call = (name: string, args: Record<string, unknown> = {}) =>
    client.callTool({ name: 'asura_' + name, arguments: args });
  return { home, client, call };
}
test('read only mode removes apply and all previews, even with a broad allowlist', async (t) => {
  const { client, call } = await fixture(t, {
    ...env,
    ASURA_READ_ONLY: '1',
    ASURA_ALLOWED_TOOLS: 'asura_list_domains,asura_apply_change,asura_preview_trash_file',
  });
  const { tools } = await client.listTools();
  assert.deepEqual(
    tools.map((x) => x.name),
    ['asura_list_domains'],
  );
  const result = await call('list_domains');
  assert.match(JSON.stringify(result), /example.com/);
  assert.doesNotMatch(JSON.stringify(result), /fake-key/);
});
test('named profile is isolated and refuses a partial environment override', async (t) => {
  const { home, call } = await fixture(t, { ASURA_PROFILE: 'lab' });
  const config = join(home, '.config', 'asura-mcp', 'profiles', 'lab', 'credentials.json');
  const result = spawnSync(
    process.execPath,
    ['--import', './test/fake-panel.ts', 'src/connect.ts', env.ASURA_ORIGIN, env.ASURA_USERNAME],
    {
      input: env.ASURA_LOGIN_KEY,
      env: { HOME: home, USERPROFILE: home, ASURA_PROFILE: 'lab' },
      encoding: 'utf8',
    },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.ok((await stat(config)).isFile());
  assert.match(JSON.stringify(await call('list_domains')), /example.com/);
  for (const [vars, success] of [
    [{ ASURA_PROFILE: 'lab' }, true],
    [{ ASURA_PROFILE: 'other' }, false],
    [{ ASURA_PROFILE: 'lab', ASURA_USERNAME: 'other' }, false],
    [{ ASURA_PROFILE: '../bad' }, false],
  ] as const) {
    const check = spawnSync(process.execPath, ['--import', './test/fake-panel.ts', 'src/doctor.ts'], {
      env: { HOME: home, USERPROFILE: home, ...vars },
      encoding: 'utf8',
    });
    assert.equal(check.status === 0, success);
    assert.doesNotMatch(check.stdout + check.stderr, /fake-key/);
  }
});
test('an unsafe audit destination prevents writes', async (t) => {
  const { home, call } = await fixture(t, env);
  const dir = join(home, '.config', 'asura-mcp');
  await mkdir(dir, { recursive: true });
  const log = join(dir, 'audit.jsonl');
  const target = join(home, 'sensitive.txt');
  await writeFile(target, 'unchanged');
  if (process.platform !== 'win32') await symlink(target, log);
  else await mkdir(log);
  const result = await call('preview_create_mailbox', { domain: 'example.com', user: 'mailtest' });
  const changeId = JSON.parse((result.content as { text: string }[])[0].text).changeId;
  assert.match(JSON.stringify(await call('apply_change', { changeId })), /audit.jsonl/);
  assert.equal(await readFile(target, 'utf8'), 'unchanged');
  await assert.rejects(stat(join(dir, 'generated')));
});

test('keyring references round-trip without storing the key and fail closed when locked', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'asura-test-secret-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  // Run in a child to isolate the simulated keyring and the profile.
  const run = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import assert from 'node:assert/strict';
    import cp from 'node:child_process';
    import {syncBuiltinESMExports} from 'node:module';
    import {readFile} from 'node:fs/promises';
    const secrets=new Map();
    let locked=false;
    cp.execFile=(path,args,opts,cb)=>{
      assert.equal(path,'/usr/bin/secret-tool');
      assert.ok(!JSON.stringify([args,opts]).includes('dummy-secret'));
      const ref=args.at(-1);
      return {stdin:{on(){},end(value){
        if(locked)return cb(Error('locked'));
        if(args[0]==='store')secrets.set(ref,value);
        if(args[0]==='clear')secrets.delete(ref);
        cb(null,secrets.get(ref)||'');
      }}};
    };
    syncBuiltinESMExports();
    const {saveConfig,loadConfig,configPath}=await import('./src/config.ts');
    const fixture={origin:'https://panel.example:2222',username:'demo',loginKey:'dummy-secret'};
    await saveConfig(fixture,true);
    const before=await readFile(configPath,'utf8');
    assert.equal(before.includes(fixture.loginKey),false);
    assert.deepEqual(await loadConfig(),fixture);
    locked=true;
    await assert.rejects(loadConfig(),/unlock/);
    await assert.rejects(saveConfig({...fixture,loginKey:'other'},true),/No plaintext fallback/);
    assert.equal(await readFile(configPath,'utf8'),before);
    locked=false;
    await saveConfig({...fixture,loginKey:'other'},true);
    assert.equal(secrets.size,1);
    assert.equal((await loadConfig()).loginKey,'other');
  `,
    ],
    { env: { HOME: home, USERPROFILE: home }, encoding: 'utf8' },
  );
  assert.equal(run.status, 0, run.stderr);
});
