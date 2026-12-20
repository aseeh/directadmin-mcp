import { profile, environmentConfig, loadConfig, PublicError } from './config.ts';
import { directAdmin } from './directadmin.ts';
import { readOnly, allowed, permit } from './policy.ts';
import { databases, records, certificates } from './account.ts';
import { website } from './files.ts';

async function doctor() {
  const [flag, domain, extra] = process.argv.slice(2);
  if (
    flag !== undefined &&
    (flag !== '--domain' || !domain || extra !== undefined || !/^[A-Za-z0-9.-]+$/.test(domain))
  )
    throw new PublicError('Usage: directadmin-mcp doctor [--domain example.com]');
  console.log(
    'Profile',
    profile,
    '·',
    readOnly ? 'read only' : 'preview and apply',
    '·',
    allowed ? allowed.size + ' tool names allowed' : 'no tool filter',
  );
  const c = await loadConfig();
  console.log('Credentials loaded from', environmentConfig() ? 'environment' : 'profile');
  const api = directAdmin(c);
  if (!permit('list_domains', false))
    throw new PublicError('Domain listing is disabled by the tool allowlist.');
  const domains = await api.domains();
  console.log('PASS authentication and domain listing (' + domains.length + ')');
  if (!domain) return;
  if (!domains.includes(domain)) throw new PublicError('Domain not found in this account.');
  const checks: [string, () => Promise<unknown>][] = [
    ['get_usage', () => api.usage()],
    ['list_databases', () => databases(api)],
    ['list_files', () => website(api, domain).list('', 1)],
    ['list_subdomains', () => api.subdomains(domain)],
    ['list_mailboxes', () => api.mailboxes(domain)],
    ['list_dns', () => records(api, domain)],
    ['get_ssl', () => certificates(api, domain)],
  ];
  for (const [name, call] of checks) {
    if (!permit(name, false)) {
      console.log('SKIP', name);
      continue;
    }
    try {
      await call();
      console.log('PASS', name);
    } catch (e) {
      const reason = e instanceof PublicError ? e.message : 'Unsupported response';
      console.error('FAIL', name, reason);
      process.exitCode = 1;
      if (/HTTP (401|429)/.test(reason)) break;
    }
  }
}
try {
  await doctor();
} catch (error) {
  console.error(
    error instanceof PublicError
      ? error.message
      : 'Diagnostic failed. Check the panel URL and profile settings.',
  );
  process.exitCode = 1;
}
