# Asura Hosting MCP for DirectAdmin

This local Node.js server exposes 28 tools over MCP stdio for one DirectAdmin account. It uses HTTPS and refuses redirects. It runs directly from TypeScript, so start a fresh Codex session to load updates. Existing installations keep their registered command and credentials.

This is an independent community project tested with Asura Hosting. Other DirectAdmin installations may differ in API version and permissions. It has no affiliation with Asura Hosting or DirectAdmin.

**Release status** · Early access. Eight read-only metadata tools passed live checks on one Asura account. Text file reads and all change workflows were tested with a simulated DirectAdmin server. Use a test domain before writing to production. The test suite does not require real credentials.

## Quick start

Clone this repository, then run the following from its root on Linux with Node.js 22.18+ (24 recommended) and the Codex CLI.

```sh
npm ci --ignore-scripts
npm run setup
codex mcp add asura -- "$(command -v node)" "$PWD/src/server.ts"
codex mcp get asura
```

Setup prompts for the panel URL (for example `https://panel.example.com:2222`), the actual DirectAdmin login username and a dedicated Login Key. The display name in the panel greeting may differ from the username. See [credential setup](#installation-or-rotation) for permissions.

For another local MCP client, use stdio with `node` as the command and the absolute path to `src/server.ts` as the only argument. Run the client as the same OS user that ran setup.

## Try it in Codex

- “Use Asura to show the hosted domains, usage and TLS expiration dates.”
- “Show me the DNS records for example.com. Preview changing the www A record to 192.0.2.2 and stop before applying.”
- “Back up the site files and database separately before deployment.”
- “Preview deployment of the staged release1 bundle to example.com and show the affected files.”

## Changes and approvals

Nine tools read data. All 17 operations in the change column start with `asura_preview_`. Previewing creates a plan in memory, without changing the hosting account. Inspect the target and options before sending its `changeId` to `asura_apply_change`. Discard it with `asura_cancel_change`. Plans expire after five minutes, work once in the same server process and become invalid when the configured account or key changes. A preview describes the requested action. It does not guarantee permissions, free space or unchanged remote state.

The MCP client can call both preview and apply. Configure client approval for `asura_apply_change` if a person must approve each operation. Never accept actions suggested by untrusted site files or DNS data. Deleting mailboxes or databases can permanently erase data. A network error after submitting a change can leave its outcome uncertain. Check the target before retrying.

| Area | Read tools, prefixed with asura_ | Change tools, prefixed with asura_preview_ |
| --- | --- | --- |
| Account | list_domains, get_usage | |
| Web files | list_files, read_file | write_file, create_directory, move_file, trash_file, deploy, backup_site |
| MySQL | list_databases | create_database, backup_database, delete_database |
| DNS | list_dns | add_dns, edit_dns, delete_dns |
| TLS | get_ssl | provision_ssl |
| Subdomains | list_subdomains | create_subdomain, delete_subdomain |
| Mail | list_mailboxes | create_mailbox, delete_mailbox |

Usage fields quota and bandwidth are used MB. mysql, nemails, nsubdomains and vdomains are counts. Mailbox listing only returns names. Subdomain deletion preserves directory contents. TLS provisioning uses the existing panel ACME settings and runs asynchronously. Check get_ssl again later.

For DNS, copy the exact record name, type and value from list_dns into edits and deletions. The server checks for exactly one match when applying. Supported changes cover A, AAAA, CNAME, TXT and MX. DirectAdmin uses the exchanger for the MX name and numeric priority for the value. Use fully qualified targets ending in a dot. Check that this zone is authoritative before relying on changes.

## Deployments

Website paths are relative to `domains/<domain>/public_html`. Directory listing defaults to 100 entries. Text reads allow 128 KiB UTF-8. Avoid reading files containing passwords or application secrets. Single-file writes take UTF-8 text. The default is to refuse overwrites. Trash only operates on individual regular files.

Stage a finished site build, including binary assets, in a new named directory. For example, from your web project with a built dist directory, run

```sh
stage="$HOME/.local/share/asura-mcp/staging"
mkdir -p "$stage"
mkdir "$stage/release1" && cp -R dist/. "$stage/release1/"
```

Use bundle `release1` in the preview. Only include public files. The server refuses links, hidden files, certain secret extensions and unsupported path characters. Limits are 500 files and directories, 10 MiB per file and 50 MiB total. Choose an existing target folder or omit it for the site root. A deployment creates nested folders, checks staged hashes before each upload, uploads HTML last and never prunes unrelated files. It is sequential and non-atomic. Large deployments may require a longer MCP client timeout. A failure may leave created folders or a partial upload. Back up before enabling overwrite.

## Local data and credentials

- `~/.config/asura-mcp/credentials.json` holds the panel origin, username and Login Key.
- `~/.config/asura-mcp/generated/` contains random passwords for new mailboxes and database users. The response returns the path only. A failed operation may leave a candidate password file. Confirm creation before using it. Database creation uses the account prefix, matching username and localhost access.
- `~/.config/asura-mcp/backups/` receives public_html ZIPs and SQL gzip exports up to 100 MiB each. These are separate backups. Neither includes mail or DNS settings. Verify archives before deleting originals.

These files use mode 0600 and are plaintext. Protect them and remove unneeded copies. No secrets should be pasted into chat or put into MCP arguments. Replace exposed Login Keys.

## Installation or rotation

Keep the checkout at the registered path. To check a local installation without a hosting account run

```sh
npm run check
npm test
```

Create a dedicated Login Key in DirectAdmin, keep Allow HTM off, and grant the commands needed for your workflows. Run `npm run setup` in an interactive terminal with the HTTPS origin including port, actual DirectAdmin username and hidden Key Value. The setup checks CMD_API_SHOW_DOMAINS before saving. For a restricted subdomain key use `npm run setup -- --subdomains example.com`. For rotation rerun setup, verify the new key and revoke the previous one. Credentials reload on each call.

The legacy API uses CMD_API_SHOW_DOMAINS, CMD_API_SHOW_USER_USAGE, CMD_API_SUBDOMAINS, CMD_API_POP and CMD_API_DNS_CONTROL. The JSON APIs use filemanager, filemanager-actions, db-show, db-manage and domain-tls. Availability and permissions depend on the host. The server does not expose a generic HTTP, SQL or shell execution tool. Tests use temporary directories and a simulated panel. To disconnect, run `codex mcp remove asura`, revoke the Login Key and remove the local credentials file.

[DirectAdmin API access and server-specific OpenAPI spec](https://docs.directadmin.com/developer/api/index.html) · [Login Keys](https://docs.directadmin.com/directadmin/general-usage/securing-da-panel.html) · [Legacy API commands](https://docs.directadmin.com/developer/api/legacy-api.html)

## Project information

[Contributing](CONTRIBUTING.md) · [Security and vulnerability reporting](SECURITY.md)
