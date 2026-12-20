import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { configPath, PublicError } from './config.ts';
import type { Panel } from './directadmin.ts';
import { website } from './files.ts';

const db = z.object({
  database: z.string(),
  sizeBytes: z.number(),
  tableCount: z.number(),
  userCount: z.number(),
  definerIssues: z.number(),
});
export async function databases(api: Panel) {
  return z.array(db).parse(await api.json('/api/db-show/databases'));
}
export const database = z
  .string()
  .regex(/^[a-zA-Z0-9_]{1,64}$/)
  .describe('Full database name including account prefix.');
export function ownDatabase(api: Panel, name: string) {
  if (!name.startsWith(api.username + '_'))
    throw new PublicError('Use the full database name starting with ' + api.username + '_');
  return name;
}

const record = z.object({
  name: z.string(),
  value: z.string(),
  type: z.string(),
  ttl: z.union([z.string(), z.number()]).optional(),
  combined: z.string().optional(),
});
export async function records(api: Panel, domain: string) {
  const result = await api.json('/CMD_API_DNS_CONTROL?' + new URLSearchParams({ domain, json: 'yes' }));
  return z.object({ records: z.array(record) }).parse(result).records;
}
export const dnsType = z.enum(['A', 'AAAA', 'TXT', 'CNAME', 'MX']);
export const dnsText = z
  .string()
  .min(1)
  .max(4096)
  .regex(/^[^\x00-\x1f\x7f]+$/);
export const dnsName = z
  .string()
  .min(1)
  .max(254)
  .regex(/^[a-zA-Z0-9_*.-]+$/)
  .describe('Exact DirectAdmin record name. For a new apex record use the full domain with a trailing dot.');
export function validateRecord(domain: string, name: string, type: string, value: string) {
  const owner = name.toLowerCase();
  if (
    type !== 'MX' &&
    owner.endsWith('.') &&
    owner !== domain.toLowerCase() + '.' &&
    !owner.endsWith('.' + domain.toLowerCase() + '.')
  )
    throw new PublicError('Record must belong to the selected zone.');
  if (type === 'A') z.ipv4().parse(value);
  if (type === 'AAAA') z.ipv6().parse(value);
  if (type === 'CNAME' && !/^[\w.-]+\.$/.test(value))
    throw new PublicError('Provide a fully qualified CNAME target ending in a dot.');
  if (type === 'MX' && (!/^\d{1,5}$/.test(value) || Number(value) > 65535))
    throw new PublicError('DirectAdmin MX uses the exchanger as name and numeric priority as value.');
}

export async function modifyRecord(
  api: Panel,
  domain: string,
  name: string,
  type: string,
  value: string,
  replacement?: string,
) {
  const matches = (await records(api, domain)).filter(
    (r) => r.name === name && r.value === value && r.type === type,
  );
  if (matches.length !== 1 || !matches[0].combined)
    throw new PublicError(
      'Expected exactly one matching DNS record with a selection identifier. Refresh the zone.',
    );
  const selector = { [type.toLowerCase() + 'recs0']: matches[0].combined };
  if (replacement !== undefined) {
    validateRecord(domain, name, type, replacement);
    return api.change('DNS_CONTROL', { domain, action: 'edit', type, name, value: replacement, ...selector });
  }
  return api.change('DNS_CONTROL', { domain, action: 'select', ...selector });
}

export async function certificates(api: Panel, domain: string) {
  const cert = z.object({
    dnsNames: z.array(z.string()).nullish(),
    issuer: z.string(),
    notBefore: z.string(),
    notAfter: z.string(),
  });
  return z
    .object({
      missingDNSNames: z.array(z.string()).nullish(),
      certs: z
        .array(
          z.object({
            id: z.string(),
            autorenewEnabled: z.boolean(),
            certificate: cert.nullish(),
            error: z.string().nullish(),
          }),
        )
        .nullish(),
    })
    .parse(await api.json('/api/domain-tls/domains/' + domain + '/certs'));
}

async function storePrivate(kind: string, data: Buffer | string, ext: string) {
  const directory = join(dirname(configPath), kind);
  const path = join(directory, randomUUID() + ext);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFile(path, data, { mode: 0o600, flag: 'wx' });
  return path;
}

export async function provision(
  kind: 'database' | 'mailbox' | 'ftp',
  name: string,
  run: (password: string) => Promise<unknown>,
) {
  const password = 'Aa9!' + randomBytes(24).toString('base64url');
  const credentialFile = await storePrivate('generated', JSON.stringify({ kind, name, password }), '.json');
  try {
    await run(password);
    return { created: name, credentialFile };
  } catch (e) {
    throw new PublicError(
      'Creation unconfirmed. Check the account before retrying. Candidate credentials saved in ' +
        credentialFile +
        (e instanceof PublicError ? ' ' + e.message : ''),
    );
  }
}

export async function backup(api: Panel, item: { database: string } | { domain: string }) {
  let url: string;
  const sql = 'database' in item;
  if (sql) {
    url = '/api/db-manage/databases/' + ownDatabase(api, item.database) + '/export?gzip=true';
  } else {
    await website(api, item.domain).check('');
    url =
      '/api/filemanager/download-archive?' +
      new URLSearchParams({ path: 'domains/' + item.domain + '/public_html', type: 'zip' });
  }
  const bytes = await api.download(url, 100 * 1024 * 1024);
  const signature = sql ? [31, 139] : [80, 75];
  if (bytes[0] !== signature[0] || bytes[1] !== signature[1])
    throw new PublicError('Unexpected backup format. Nothing saved.');
  return { bytes: bytes.length, path: await storePrivate('backups', bytes, sql ? '.sql.gz' : '.zip') };
}
