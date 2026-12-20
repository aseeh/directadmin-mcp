// Install a packed archive into a clean directory, with no dependency on TypeScript or the checkout at runtime.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const npm = process.env.npm_execpath;
assert.ok(npm, 'Run with npm run test:package');
const root = await mkdtemp(join(tmpdir(), 'directadmin dist-'));
const pkg = JSON.parse(await readFile('package.json', 'utf8'));
const client = new Client({ name: 'package-smoke-test', version: '1' });
const env = { HOME: root, USERPROFILE: root, PATH: process.env.PATH, SystemRoot: process.env.SystemRoot };
try {
  const [archive] = JSON.parse(
    execFileSync(process.execPath, [npm, 'pack', '--ignore-scripts', '--json', '--pack-destination', root], {
      encoding: 'utf8',
    }),
  );
  const files = archive.files.map((entry) => entry.path);
  for (const file of files) {
    assert.match(file, /^(package\.json|LICENSE|[A-Z]+\.md|bin\/directadmin-mcp\.js|dist\/[a-z0-9_-]+\.js)$/);
  }
  for (const file of [
    'bin/directadmin-mcp.js',
    'dist/server.js',
    'dist/setup.js',
    'dist/doctor.js',
    'LICENSE',
    'INSTALL.md',
  ]) {
    assert.ok(files.includes(file), 'Missing ' + file);
  }
  await writeFile(join(root, 'package.json'), '{"private":true}');
  execFileSync(
    process.execPath,
    [
      npm,
      'install',
      '--omit=dev',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--prefer-offline',
      './' + archive.filename,
    ],
    { cwd: root, timeout: 120000 },
  );
  const windows = process.platform === 'win32';
  const bin = windows
    ? join(root, 'node_modules', pkg.name, pkg.bin['directadmin-mcp'])
    : join(root, 'node_modules', '.bin', 'directadmin-mcp');
  const command = windows ? process.execPath : bin;
  const prefix = windows ? [bin] : [];
  const run = (...args) =>
    spawnSync(command, [...prefix, ...args], {
      env,
      encoding: 'utf8',
      cwd: root,
      timeout: 10000,
      input: '',
    });
  assert.equal(run('--version').stdout.trim(), pkg.version);
  assert.match(run('--help').stdout, /--profile/);
  assert.equal(run('--profile', '../escape').status, 2);
  assert.equal(run('unsupported').status, 2);
  const setup = run('--profile', 'ci', 'setup', '--keyring', '--subdomains', 'example.com');
  assert.equal(setup.status, 1);
  assert.match(setup.stderr, /interactive terminal/i);
  const doctor = run('--profile', 'ci', 'doctor', '--domain', 'example.com');
  assert.equal(doctor.status, 1);
  assert.match(doctor.stdout, /Profile ci/);
  assert.match(doctor.stderr, /credential/i);

  const profile = join(root, '.config', 'asura-mcp', 'profiles', 'ci');
  await mkdir(profile, { recursive: true });
  await writeFile(
    join(profile, 'credentials.json'),
    JSON.stringify({
      origin: 'https://panel.example:2222',
      username: 'demo',
      loginKey: 'fake-key',
    }),
    { mode: 0o600 },
  );
  env.NODE_OPTIONS = '--import=' + pathToFileURL(join(process.cwd(), 'test', 'fake-panel.ts')).href;
  env.ASURA_READ_ONLY = '1';
  env.ASURA_ALLOWED_TOOLS = 'asura_list_domains,asura_apply_change';
  const verified = run('--profile', 'ci', 'doctor', '--domain', 'example.com');
  assert.equal(verified.status, 0, verified.stderr);
  assert.match(verified.stdout, /PASS authentication and domain listing/);
  assert.doesNotMatch(verified.stdout + verified.stderr, /fake-key/);
  assert.equal(run('doctor').status, 1, 'Default account must be isolated from the ci profile');

  await client.connect(
    new StdioClientTransport({
      command,
      args: [...prefix, '--profile', 'ci'],
      cwd: root,
      env,
    }),
  );
  const { tools } = await client.listTools();
  assert.deepEqual(
    tools.map((tool) => tool.name),
    ['asura_list_domains'],
  );
  const result = await client.callTool({ name: 'asura_list_domains', arguments: {} });
  assert.ok(!result.isError);
  assert.deepEqual(JSON.parse(result.content[0].text).domains, ['example.com', 'other.example']);
  console.log(
    'PASS packed production-only installation, CLI, profile isolation, MCP handshake and tool filter',
  );
} finally {
  await client.close();
  await rm(root, { recursive: true, force: true });
}
