// Accept the key from a local password prompt over a pipe, never from argv.
import { text } from 'node:stream/consumers';
import { credentials, PublicError, saveConfig } from './config.ts';
import { directAdmin } from './directadmin.ts';

async function connect() {
  const [origin, username, domain] = process.argv.slice(2);
  if (process.stdin.isTTY || (domain !== undefined && !/^[a-z0-9.-]+$/i.test(domain)))
    throw new PublicError('Requires a password pipe and a valid optional domain.');
  const result = credentials.safeParse({ origin, username, loginKey: await text(process.stdin) });
  if (!result.success) throw new PublicError('Cancelled or invalid input. No request sent.');
  const api = directAdmin(result.data);
  const entries = domain ? await api.subdomains(domain) : await api.domains();
  console.log(domain ? 'Subdomains:' : 'Domains:', entries.length);
  await saveConfig(result.data);
  console.log('Saved verified credentials.');
}
try {
  await connect();
} catch (err) {
  console.error(err instanceof PublicError ? err.message : 'Could not finish setup.');
  process.exitCode = 1;
}
