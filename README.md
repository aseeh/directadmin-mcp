# DirectAdmin MCP

[![CI](https://github.com/aseeh/directadmin-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/aseeh/directadmin-mcp/actions/workflows/ci.yml) · [MIT license](LICENSE) · [Installation](INSTALL.md) · [Hosting operations](HOSTING.md) · [Recovery](RECOVERY.md)

Manage DirectAdmin hosting from Codex, Claude Desktop, Cursor or VS Code. This local MCP server connects to your panel over HTTPS. It supports separate accounts, read-only access, change previews, deployment rollback and database backups.

**v0.5.0 · Early access.** The default tool set includes 18 reads, 36 previews and two controls for applying or cancelling changes. Live checks on Asura Hosting covered 16 read-only panel operations. All hosting changes were tested against simulated responses. Test changes on a disposable site first. This independent project has no affiliation with DirectAdmin or Asura Hosting.

## Start with read-only access

Use Node.js 22.18+ (24 recommended), npm and Git. The following commands run the server directly from a checkout. They do not require a published npm package.

```sh
git clone https://github.com/aseeh/directadmin-mcp.git
cd directadmin-mcp
npm ci --ignore-scripts
npm run setup
npm run doctor
```

Setup prompts for your HTTPS panel origin (e.g. `https://panel.example.com:2222`), DirectAdmin **login username** and a dedicated **Login Key value**. The display name in the greeting can differ from your login. Enable `CMD_API_SHOW_DOMAINS` for setup. Use a restricted key with web login disabled. On Linux with Secret Service, replace the setup command with `npm run setup -- --keyring` to keep the key in your keyring.

For Codex on Linux or macOS, run the following in the checkout, then start a new session.

```sh
codex mcp add directadmin --env ASURA_READ_ONLY=1 -- "$(command -v node)" "$PWD/src/server.ts"
codex mcp get directadmin
```

Ask “List my hosted domains, then check certificate expiry and disk usage.” For a fuller connection test, run `npm run doctor -- --domain example.com` with your domain. See [installation and client settings](INSTALL.md) for the compiled CLI, Windows, profiles and other clients. Existing Asura registrations can keep their current command and profile. Restart the client to load the new tools.

## Tools

The server keeps the original `asura_` prefix for compatibility. Add it to read names below, e.g. `asura_list_files`. For operations use `asura_preview_`, e.g. `asura_preview_deploy`.

| Area | Reads | Operations |
| --- | --- | --- |
| Account and domains | list_domains, get_account_limits, get_usage | create_domain, set_default_domain, delete_domain |
| Subdomains | list_subdomains | create_subdomain, delete_subdomain |
| Website files | list_files, read_file | write_file, create_directory, move_file, trash_file, backup_site |
| Deployment | list_deployments | deploy, rollback_deployment |
| MySQL | list_databases | create_database, backup_database, restore_database, delete_database |
| DNS | list_dns | add_dns, edit_dns, delete_dns |
| Certificates | get_ssl | provision_ssl |
| Web settings | get_php_version, list_redirects | set_php_version, create_redirect, delete_redirect |
| FTP and schedules | list_ftp_accounts, list_cron_jobs | create_ftp_account, delete_ftp_account, create_cron_job, delete_cron_job |
| Mailboxes | list_mailboxes | create_mailbox, delete_mailbox |
| Forwarding | list_forwarders | create_forwarder, edit_forwarder, delete_forwarder |
| Automatic replies | list_autoresponders, list_vacation_replies | create_autoresponder, delete_autoresponder, set_vacation_reply, delete_vacation_reply |

Feature availability depends on panel version, permissions and hosting plan. The native PHP selector was disabled on the tested domain. For cron jobs, select an existing PHP script under public_html. The server accepts no raw shell commands.

## How changes work

1. Keep `ASURA_READ_ONLY=1` until you want to enable changes. In a trusted client remove that flag, optionally restrict tools with `ASURA_ALLOWED_TOOLS`, and require approval for `asura_apply_change`. Include the desired preview and the apply tool in any write allowlist.
2. Ask for a preview. For example, “Preview changing the www A record on example.com to 192.0.2.2. Stop before applying.” Inspect the target, existing value and proposed replacement.
3. Apply the returned `changeId` with `asura_apply_change`, or discard it with `asura_cancel_change`. Plans expire after five minutes and are bound to the account and server process. They cannot be reused. One change can run at a time in each process.

A client can call both preview and apply. A preview by itself does not enforce human approval. The application writes a local audit entry before executing changes. A failed or interrupted request may have partially succeeded. Inspect the target before retrying. Back up before replacing data. Removing a secondary domain, database or mailbox can permanently erase data.

## Deploy and recover

Website paths are relative to `domains/<domain>/public_html`. Read UTF-8 files up to 128 KiB. Stage a finished public build locally. For example, run the following from a project with a dist directory.

```sh
stage="$HOME/.local/share/asura-mcp/staging"
mkdir -p "$stage"
mkdir "$stage/release1" && cp -R dist/. "$stage/release1/"
```

Ask for “a deployment preview for bundle release1 on example.com.” Deployments refuse overwrites by default, check file hashes and leave unrelated files alone. Changes are sequential and can partially complete. [Recovery instructions](RECOVERY.md) cover snapshots, rollback, local archives, limits and SQL imports. Keep separate backups of mail, DNS and other configuration.

## Credentials and permissions

- The default directory is `~/.config/asura-mcp/`. A named account uses `profiles/NAME/` under it. Keep this directory private. Default file-based credentials, generated passwords and backups are plaintext. On POSIX, these files use mode 0600. Keyring storage applies to the panel Login Key only.
- Generated database, FTP and mailbox passwords are written to `generated/`. A failed request can leave a candidate credential file. Confirm creation before using it. Local backups are stored in `backups/`. Audit events in `audit.jsonl` record the operation, time, independent event ID and status. They omit arguments and secrets.
- Legacy commands include CMD_API_SHOW_DOMAINS, CMD_API_SHOW_USER_USAGE, CMD_API_SHOW_USER_CONFIG, CMD_API_SUBDOMAINS, CMD_API_POP, CMD_API_DOMAIN and CMD_API_DNS_CONTROL. JSON endpoints include filemanager, filemanager-actions, db-show, db-manage and domain-tls. See [additional command mappings](HOSTING.md) and [DirectAdmin API documentation](https://docs.directadmin.com/developer/api/index.html).
- Use exact record names and values from list_dns when editing or removing DNS entries. DirectAdmin MX uses the exchanger as the name and priority as the value. Confirm the zone is authoritative. Certificate provisioning uses the existing ACME configuration and runs asynchronously.

## Development

```sh
npm run check
npm test
npm run test:package
```

Tests use temporary profiles and simulated hosting responses. The package check installs a tarball with production dependencies in a temporary directory. See [Contributing](CONTRIBUTING.md) and [Security](SECURITY.md).
