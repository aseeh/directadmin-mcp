import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { environmentConfig, saveConfig, configPath, credentials, PublicError } from './config.ts';
import { directAdmin } from './directadmin.ts';

async function setup() {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new PublicError('Run setup in an interactive terminal.');
  if (environmentConfig())
    throw new PublicError('Unset DirectAdmin credential environment variables before local setup.');
  const secure = process.argv.slice(2).includes('--keyring');
  const [flag, domain, extra] = process.argv.slice(2).filter((v) => v !== '--keyring');
  if (
    flag !== undefined &&
    (flag !== '--subdomains' || !domain || !/^[a-z0-9.-]+$/i.test(domain) || extra !== undefined)
  )
    throw new PublicError('Usage: npm run setup -- [--keyring] [--subdomains example.com]');
  let muted = false;
  const output = new Writable({
    write(chunk, _, done) {
      if (!muted) process.stdout.write(chunk);
      done();
    },
  });
  const rl = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 });
  const controller = new AbortController();
  rl.once('close', () => controller.abort());
  rl.on('SIGINT', () => rl.close());
  async function ask(prompt: string) {
    try {
      return await rl.question(prompt, { signal: controller.signal });
    } catch (error) {
      if (controller.signal.aborted) throw new PublicError('Setup cancelled.');
      throw error;
    }
  }
  try {
    const origin = (await ask('DirectAdmin URL (https://hostname:2222): ')).trim();
    const username = (await ask('DirectAdmin login username (check your hosting account details): ')).trim();
    const panel = credentials.omit({ loginKey: true }).safeParse({ origin, username });
    if (!panel.success)
      throw new PublicError('Enter an HTTPS panel URL without a path and a valid username.');
    process.stdout.write('Dedicated Login Key for ' + panel.data.origin + ' (hidden): ');
    muted = true;
    const loginKey = await ask('');
    muted = false;
    console.log();
    const parsed = credentials.safeParse({ origin, username, loginKey });
    if (!parsed.success) throw new PublicError('Invalid Login Key.');
    const api = directAdmin(parsed.data);
    const entries = domain ? await api.subdomains(domain) : await api.domains();
    await saveConfig(parsed.data, secure);
    console.log(
      'Connected. Found ' +
        entries.length +
        (domain ? ' subdomain(s). Saved ' : ' domain(s). Saved ') +
        configPath,
    );
  } finally {
    rl.close();
  }
}

try {
  await setup();
} catch (error) {
  console.error(error instanceof PublicError ? error.message : 'Setup failed. Check file permissions.');
  process.exitCode = 1;
}
