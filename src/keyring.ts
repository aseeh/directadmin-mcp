import { execFile } from 'node:child_process';

// Never put a Login Key in argv, errors, logs or an environment inherited by a subprocess.
export function keyring(mode: 'store' | 'lookup' | 'clear', ref: string, secret?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const args: string[] = [mode];
    if (mode === 'store') args.push('--label=DirectAdmin MCP Login Key');
    args.push('application', 'directadmin-mcp', 'credential', ref);
    const { HOME, DBUS_SESSION_BUS_ADDRESS, XDG_RUNTIME_DIR, DISPLAY, WAYLAND_DISPLAY } = process.env;
    const fail = () => reject(new Error('Secret Service unavailable'));
    const child = execFile(
      '/usr/bin/secret-tool',
      args,
      {
        env: { HOME, DBUS_SESSION_BUS_ADDRESS, XDG_RUNTIME_DIR, DISPLAY, WAYLAND_DISPLAY },
        timeout: 30000,
        maxBuffer: 16384,
      },
      (err, out) => (err ? fail() : resolve(out.replace(/\r?\n$/, ''))),
    );
    child.stdin?.on('error', fail);
    child.stdin?.end(secret);
  });
}
