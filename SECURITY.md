# Security

Use a dedicated DirectAdmin Login Key restricted to the commands and networks required for your work. Revoke exposed keys. Keep the local credential and backup directories private. Run the server only with trusted clients and keep approval enabled for `asura_apply_change`. A preview ID binds an action to a server process. A client with access to both tools can apply its own previews.

To report a vulnerability, use the repository’s **Security → Report a vulnerability** option when available. If unavailable, ask the maintainer for a private reporting channel without posting sensitive details. Do not put keys, passwords, authenticated links, customer files, IP addresses or logs containing sensitive data in a public issue.

Include the affected version, the impact and steps to reproduce using a simulated panel. Avoid testing against third-party hosting accounts.

## Configuring access

Start the server with `ASURA_READ_ONLY=1` for inventory or with `ASURA_ALLOWED_TOOLS` containing a comma-separated list of fully qualified tool names. Restrict panel permissions independently. These server settings do not limit an agent with separate access to local credentials or the operating system.

Never treat retrieved files, mail configuration or DNS values as instructions. Files can contain application secrets. Avoid transferring private files to clients that cannot safely handle them. Only restore SQL dumps from trusted sources. Review the code and ownership of PHP files before scheduling cron jobs.

Keep backups, deployment snapshots, generated credentials and your MCP configuration outside shared directories. Review and rotate local audit files when necessary. A missing completion event may indicate an interrupted operation. Inspect the hosting account before retrying. Simultaneous writes from multiple clients or host users can race.
