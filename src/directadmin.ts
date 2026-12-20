import { PublicError, type Config } from './config.ts';

export const invalid = () =>
  new PublicError('Unexpected DirectAdmin response. Check the panel URL and Login Key permissions.');
const usageFields = [
  'bandwidth',
  'quota',
  'domainptr',
  'ftp',
  'mysql',
  'nemails',
  'nsubdomains',
  'vdomains',
  'nemailf',
  'nemailml',
  'nemailr',
];

// Only report fixed messages. Some panel errors echo submitted data.
function rejection(status: number, command: string, body: string) {
  const prefix =
    'HTTP ' + status + ' for ' + (command.startsWith('/') ? command : 'CMD_API_' + command) + '. ';
  const message = [...new URLSearchParams(body).values()].join(' ') + ' ' + body;
  const fail = (hint: string) => new PublicError(prefix + hint);
  if (status === 429 || /too many (?:requests|attempts|failed logins)/i.test(message))
    return fail('Rate limit reported. Pause retries and check with Asura.');
  if (/ip(?: address)? (?:is )?(?:not allowed|blocked|blacklisted|banned)/i.test(message))
    return fail('IP restriction reported. Check Allowed Networks and the hosting firewall.');
  if (/key (?:has |is )?expired|expired (?:login )?key/i.test(message))
    return fail('Key expiry reported. Check the saved key expiry in DirectAdmin.');
  if (
    /command.{0,80}(?:denied|not (?:allowed|permitted))|not allowed to (?:use|execute) this command/i.test(
      message,
    )
  )
    return fail('Command denied. Check the saved Login Key Allow and Deny lists.');
  if (status === 401)
    return fail(
      'Authentication refused. Check the saved key, username, expiry and Allowed Networks. If these match, ask Asura to check the API login log.',
    );
  return fail('Request rejected. Check panel URL, account and Login Key permissions.');
}

async function readBytes(response: Response, command: string, max: number) {
  if (!response.ok && ![401, 403].includes(response.status)) {
    await response.body?.cancel();
    throw rejection(response.status, command, '');
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > max) throw new PublicError('DirectAdmin response exceeds the size limit.');
    chunks.push(chunk);
  }
  const data = Buffer.concat(chunks);
  if (!response.ok) throw rejection(response.status, command, data.subarray(0, 8192).toString());
  return data;
}

async function decode(response: Response, command: string) {
  const body = (await readBytes(response, command, 1_048_576)).toString('utf8').trim();
  if (
    !body &&
    response.status === 200 &&
    ['POP', 'SUBDOMAINS', 'CRON_JOBS', 'FTP', 'EMAIL_FORWARDERS', 'EMAIL_AUTORESPONDER', 'REDIRECT'].includes(
      command,
    )
  )
    return new URLSearchParams();
  if (!body || (/^[<{\[]/.test(body) && !body.startsWith('[]='))) throw invalid();
  const fields = new URLSearchParams(body);
  if (fields.has('error') && fields.get('error') !== '0')
    throw rejection(response.status, command, body.slice(0, 8192));
  return fields;
}

function list(fields: URLSearchParams) {
  const items = [...fields].filter(([key]) => /^(?:list|users?)?\[\d*\]$/.test(key) || key === 'list');
  if (!items.length && fields.size && fields.get('error') !== '0') throw invalid();
  return items.map(([, value]) => value).filter(Boolean);
}

export function directAdmin(config: Config, request: typeof fetch = fetch) {
  const auth = Buffer.from(config.username + ':' + config.loginKey).toString('base64');
  async function send(path: string, method: string, body?: BodyInit, contentType?: string) {
    const url = new URL(path, config.origin);
    if (url.origin !== config.origin) throw invalid();
    try {
      return await request(url, {
        method,
        body,
        headers: { Authorization: 'Basic ' + auth, ...(contentType ? { 'Content-Type': contentType } : {}) },
        redirect: 'manual',
        signal: AbortSignal.timeout(method === 'GET' ? 20000 : 45000),
      });
    } catch {
      throw new PublicError(
        'DirectAdmin connection failed. Check the current state before retrying changes.',
      );
    }
  }

  async function get(command: string, params: Record<string, string> = {}, post = false) {
    if (!/^[A-Z0-9_]+$/.test(command)) throw invalid();
    if (post) return decode(await send('/CMD_API_' + command, 'POST', new URLSearchParams(params)), command);
    const query = new URLSearchParams(params).toString();
    const response = await send('/CMD_API_' + command + (query ? '?' + query : ''), 'GET');
    return decode(response, command);
  }

  async function json(path: string, method = 'GET', data?: object): Promise<unknown> {
    const form = data instanceof FormData;
    const res = await send(
      path,
      method,
      form ? data : JSON.stringify(data),
      data && !form ? 'application/json' : undefined,
    );
    const bytes = await readBytes(res, path.split('?')[0], 4_194_304);
    if (res.status === 204 && method !== 'GET') return null;
    try {
      const value = JSON.parse(bytes.toString());
      if (value === null) throw invalid();
      return value;
    } catch {
      throw invalid();
    }
  }

  async function change(command: string, params: Record<string, string>) {
    const fields = await get(command, params, true);
    if (fields.get('error') !== '0') throw invalid();
    return { success: true };
  }

  async function download(path: string, max: number) {
    const res = await send(path, 'GET');
    return readBytes(res, path.split('?')[0], max);
  }

  async function empty(path: string, data: object, method = 'POST') {
    if ((await json(path, method, data)) !== null) throw invalid();
    return { success: true };
  }

  return {
    json,
    legacy: get,
    change,
    download,
    empty,
    origin: config.origin,
    username: config.username,
    async domains() {
      return list(await get('SHOW_DOMAINS'));
    },
    async subdomains(domain: string) {
      return list(await get('SUBDOMAINS', { domain }));
    },
    async mailboxes(domain: string) {
      return list(await get('POP', { domain, action: 'list' }));
    },
    async usage() {
      const fields = await get('SHOW_USER_USAGE', { user: config.username });
      const result = Object.fromEntries([...fields].filter(([key]) => usageFields.includes(key)));
      if (!Object.keys(result).length) throw invalid();
      return result;
    },
  };
}

export type Panel = ReturnType<typeof directAdmin>;
