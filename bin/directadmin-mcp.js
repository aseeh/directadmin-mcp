#!/usr/bin/env node
import { readFileSync } from 'node:fs';

const help = `Usage: directadmin-mcp [--profile NAME] [command]

  serve                                    Start the MCP stdio server (default)
  setup [--keyring] [--subdomains DOMAIN]  Verify and store a DirectAdmin Login Key
  doctor [--domain DOMAIN]                 Check credentials and read-only access
  --version                                Print the installed version
  --help                                   Show this help

Use ASURA_READ_ONLY=1 to disable changes. See INSTALL.md for tool filters and client settings.`;

function invalid() {
  console.error(help);
  process.exit(2);
}

const args = process.argv.slice(2);
if (args[0] === '--profile') {
  args.shift();
  const name = args.shift();
  if (!name || !/^[a-z0-9][a-z0-9_-]{0,47}$/.test(name)) invalid();
  process.env.ASURA_PROFILE = name;
}

const command = args.shift() ?? 'serve';
if (args.length && !['doctor', 'setup'].includes(command)) invalid();
process.argv.splice(2, Infinity, ...args);

try {
  switch (command) {
    case 'serve':
      await import('../dist/server.js');
      break;
    case 'setup':
      await import('../dist/setup.js');
      break;
    case 'doctor':
      await import('../dist/doctor.js');
      break;
    case '--help':
    case '-h':
      console.log(help);
      break;
    case '--version':
    case '-v':
      console.log(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
      break;
    default:
      invalid();
  }
} catch (error) {
  // Do not print arbitrary exceptions, which may include user input.
  if (error?.code === 'ERR_MODULE_NOT_FOUND') {
    console.error(
      'Missing build or dependency. Reinstall the package or run npm ci and npm run build in the source directory.',
    );
  } else {
    console.error('Startup failed. Check your profile name, ASURA_READ_ONLY and ASURA_ALLOWED_TOOLS.');
  }
  process.exitCode = 1;
}
