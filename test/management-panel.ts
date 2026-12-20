import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const json = (value: unknown) => Response.json(value);
const empty = () => new Response(null, { status: 204 });
globalThis.fetch = async (url, options) => {
  const target = new URL(String(url));
  const path = target.pathname;
  const method = options?.method;
  const body = options?.body;
  const params = target.searchParams;
  if (
    target.origin !== 'https://panel.example:2222' ||
    options?.redirect !== 'manual' ||
    new Headers(options.headers).get('authorization') !==
      'Basic ' + Buffer.from('demo:fake-key').toString('base64')
  )
    throw new Error('Unexpected request');
  appendFileSync(join(homedir(), 'requests'), method + ' ' + path + '\n');
  const root = 'domains/example.com/public_html';
  const file = params.get('path') || '';
  const info = {
    name: 'index.html',
    type: 'file',
    symlink: false,
    sizeBytes: 5,
    mode: '-rw-r--r--',
    modifyTime: 'today',
  };
  if (method === 'GET') {
    switch (path) {
      case '/CMD_API_SHOW_USER_CONFIG':
        return new Response('domain=example.com&quota=10&private=fake-key');
      case '/CMD_API_SHOW_DOMAINS':
        return new Response('list[]=example.com&list[]=second.example');
      case '/api/filemanager/list':
        return json({ canonicalPath: file, files: [], filesTotal: 0 });
      case '/api/filemanager/stat':
        return json({
          canonicalPath: file,
          info: {
            ...info,
            symlink: file.endsWith('link'),
            type: file === root || file.endsWith('assets') ? 'dir' : 'file',
          },
        });
      case '/api/filemanager/download':
        return new Response('hello');
      case '/api/filemanager/download-archive':
        return new Response(new Uint8Array([80, 75, 3, 4]));
      case '/api/db-manage/databases/demo_db/export':
        return new Response(new Uint8Array([31, 139, 8]));
      case '/api/db-show/databases':
        return json([{ database: 'demo_db', tableCount: 0, sizeBytes: 0, userCount: 1, definerIssues: 0 }]);
      case '/api/domain-tls/domains/example.com/certs':
        return json({ missingDNSNames: [], certs: [] });
      case '/CMD_API_DNS_CONTROL':
        return json({
          records: [
            { name: 'www', type: 'A', value: '192.0.2.1', ttl: '600', combined: 'name=www&value=192.0.2.1' },
          ],
        });
      case '/CMD_API_POP':
        return new Response('');
    }
  }
  if (
    method === 'DELETE' &&
    path === '/api/db-manage/databases/demo_db' &&
    params.get('drop-orphan-users') === 'false'
  )
    return empty();
  if (method === 'POST') {
    if (body instanceof URLSearchParams) {
      const action = body.get('action');
      if (
        path === '/CMD_API_DOMAIN' &&
        body.get('confirmed') === 'yes' &&
        body.get('select0') === 'second.example' &&
        body.get('delete') === 'yes'
      )
        return new Response('error=0');
      if (body.get('domain') !== 'example.com') throw Error();
      if (
        path === '/CMD_API_POP' &&
        body.get('user') === 'demo2' &&
        (action === 'delete' ||
          (action === 'create' && body.get('passwd') && body.get('passwd') === body.get('passwd2')))
      )
        return new Response('error=0');
      if (
        path === '/CMD_API_SUBDOMAINS' &&
        ((action === 'create' && body.get('subdomain') === 'app') ||
          (action === 'delete' && body.get('select0') === 'app' && body.get('contents') === 'no'))
      )
        return new Response('error=0');
      if (
        path === '/CMD_API_DNS_CONTROL' &&
        ((action === 'add' && body.get('type') === 'A') ||
          ((action === 'select' || (action === 'edit' && body.get('value') === '192.0.2.2')) &&
            body.get('arecs0') === 'name=www&value=192.0.2.1'))
      )
        return new Response('error=0');
    }
    if (
      path === '/api/filemanager-actions/upload' &&
      body instanceof FormData &&
      params.get('dir')?.startsWith(root) &&
      params.get('overwrite') === 'false' &&
      body.get('file') instanceof Blob
    )
      return empty();
    const data = typeof body === 'string' ? JSON.parse(body) : {};
    if (path === '/api/filemanager-actions/remove' && data.trash && data.paths[0] === root + '/index.html')
      return empty();
    if (path === '/api/filemanager-actions/mkdir' && data.path === root + '/assets') return empty();
    if (
      path === '/api/filemanager-actions/move' &&
      data.source === root + '/index.html' &&
      data.destination === root + '/new.html' &&
      data.overwrite === false
    )
      return empty();
    if (
      path === '/api/db-manage/create-db-with-user' &&
      data.password &&
      data.dbuser === 'demo_app' &&
      data.hostPatterns[0] === 'localhost'
    )
      return json(data);
    if (path === '/api/domain-tls/domains/example.com/provision-certs' && params.get('nonblock') === 'true')
      return json({ logIDs: [1] });
  }
  return new Response('fake-key', { status: 403 });
};
