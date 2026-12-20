// Loaded only in test subprocesses. All fetch calls stay local.
const replies = new Map([
  ['/CMD_API_SHOW_DOMAINS', 'list[]=example.com&list%5B%5D=other.example'],
  ['/CMD_API_SHOW_USER_USAGE?user=demo', 'bandwidth=10&quota=42&mysql=2&private=secret'],
  ['/CMD_API_SUBDOMAINS?domain=example.com', 'list[]=www'],
  ['/CMD_API_POP?domain=example.com&action=list', '[]=info&[]=orders'],
]);
globalThis.fetch = async (url, options) => {
  const target = new URL(String(url));
  if (
    target.origin !== 'https://panel.example:2222' ||
    options?.redirect !== 'manual' ||
    (options.method ?? 'GET') !== 'GET' ||
    new Headers(options.headers).get('authorization') !==
      'Basic ' + Buffer.from('demo:fake-key').toString('base64')
  )
    throw new Error('unexpected request');
  const body = replies.get(target.pathname + target.search);
  return body ? new Response(body) : new Response('error=1&text=fake-key');
};
