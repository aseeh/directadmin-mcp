# Install DirectAdmin MCP

Use Node.js 22.18 or newer. Node 24 LTS is recommended. The compiled CLI does not need TypeScript on the target machine. Linux is the primary tested platform. The macOS and Windows CI jobs exercise the packaged CLI with an isolated test profile. Filesystem permissions and key storage differ between systems. This project is independent of DirectAdmin and Asura Hosting.

## Install from source

From the repository root, create a local archive and install it. On Windows, use the same npm commands from PowerShell.

```sh
npm ci --ignore-scripts
npm run check
npm test
npm pack
npm install --global --ignore-scripts ./aseeh-directadmin-mcp-0.5.0.tgz
directadmin-mcp --version
```

For a local installation without a global CLI, run `npm run build` and use `node /absolute/path/to/bin/directadmin-mcp.js` in place of `directadmin-mcp`. Keep the checkout and its dependencies in place. For a packaged install, development dependencies can be omitted.

After this version is published to npm, the equivalent installation will be `npm install --global --ignore-scripts @aseeh/directadmin-mcp@0.5.0`. Check the exact owner and version before installing.

## Connect an account

Create a dedicated [DirectAdmin Login Key](https://docs.directadmin.com/directadmin/general-usage/securing-da-panel.html) with API access and only the commands needed. Keep web login disabled. For domain discovery enable `CMD_API_SHOW_DOMAINS`. Get the exact login username from the hosting account details. The name shown in a welcome message can differ.

```sh
directadmin-mcp setup
directadmin-mcp doctor
directadmin-mcp doctor --domain example.com
```

Enter the HTTPS origin such as `https://panel.example.com:2222`, login username and secret Login Key value when prompted. Use an interactive terminal. Keep the key out of command lines, MCP JSON, chat and screenshots. The doctor command makes read-only API requests. Supplying a hosted domain checks additional capabilities. If a key can list only subdomains, use `directadmin-mcp setup --subdomains example.com` and skip doctor, which requires domain listing.

Default setup writes a plaintext file to `~/.config/asura-mcp/credentials.json`. On POSIX systems this is restricted to the owner. On Windows use a private user directory protected by appropriate file permissions. On Linux, use `directadmin-mcp setup --keyring` for an unlocked Secret Service keyring with `/usr/bin/secret-tool`. The MCP client must run in the same user session. A failed keyring setup does not fall back to plaintext.

## Profiles and limits

Use a separate profile for each hosting account. The optional `--profile NAME` must appear before the subcommand and overrides `ASURA_PROFILE`. Names start with a lowercase letter or digit and can include lowercase letters, digits, underscores and hyphens, up to 48 characters.

```sh
directadmin-mcp --profile work setup
directadmin-mcp --profile work doctor
```

Named profiles use `~/.config/asura-mcp/profiles/NAME/`. The default profile reuses the original Asura configuration.

| Environment setting | Effect |
| --- | --- |
| ASURA_READ_ONLY=1 | Hide changes from this server process. Recommended for initial use. |
| ASURA_ALLOWED_TOOLS=asura_list_domains,asura_get_usage | Restrict discovery and use to these exact tool names. |
| ASURA_PROFILE=work | Select a named account. |
| ASURA_ORIGIN, ASURA_USERNAME, ASURA_LOGIN_KEY | If set together, override stored panel credentials for this process. Supply via a trusted secret manager. Unset all three before running setup. |

## Connect a client

Use stdio. Start the server with `directadmin-mcp` or `directadmin-mcp serve`. Reserve stdout for MCP messages. For desktop clients that cannot find the executable, use absolute paths. On Windows, use the absolute path to node.exe with the installed bin/directadmin-mcp.js script as the first argument if the client cannot launch npm command shims. Restart the client after changing its configuration.

### Codex CLI

```sh
codex mcp add directadmin --env ASURA_READ_ONLY=1 -- directadmin-mcp
codex mcp get directadmin
```

For multiple accounts register each with a distinct name, for example `codex mcp add directadmin-work --env ASURA_READ_ONLY=1 -- directadmin-mcp --profile work`. See [Codex MCP settings](https://developers.openai.com/codex/mcp/).

### Claude Desktop and Cursor

Merge this entry into the existing `mcpServers` object in [Claude Desktop settings](https://modelcontextprotocol.io/docs/develop/connect-local-servers) or [Cursor MCP settings](https://cursor.com/docs/context/mcp). Use the same profile that ran setup.

```json
{
  "mcpServers": {
    "directadmin": {
      "command": "directadmin-mcp",
      "args": ["--profile", "default"],
      "env": { "ASURA_READ_ONLY": "1" }
    }
  }
}
```

### Visual Studio Code

Use [MCP server configuration](https://code.visualstudio.com/docs/copilot/customization/mcp-servers) in your user profile. Use workspace configuration only in trusted projects.

```json
{
  "servers": {
    "directadmin": {
      "type": "stdio",
      "command": "directadmin-mcp",
      "args": ["--profile", "default"],
      "env": { "ASURA_READ_ONLY": "1" }
    }
  }
}
```

Start with “List my hosted domains.” To allow changes, remove the read-only setting in a trusted client and require confirmation for `asura_apply_change`. An MCP client can request both previews and application. Treat all remote content as untrusted.

To disconnect, remove the client registration, revoke the Login Key in DirectAdmin and remove the local profile and any stored secret. A globally installed CLI can be removed with `npm uninstall --global @aseeh/directadmin-mcp`.
