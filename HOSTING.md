# DirectAdmin hosting operations

The read tools below use the prefix `asura_`. For each change, use the prefix `asura_preview_`, review the result and apply its change ID only after approval. A Login Key needs the commands relevant to the operation. Servers can also restrict features at the account or package level.

| Area | Read | Changes | DirectAdmin access |
| --- | --- | --- | --- |
| Hosted domains | list_domains | create_domain, set_default_domain | CMD_API_SHOW_DOMAINS, CMD_API_DOMAIN |
| PHP | get_php_version | set_php_version | CMD_API_ADDITIONAL_DOMAINS, CMD_API_DOMAIN |
| Web redirects | list_redirects | create_redirect, delete_redirect | CMD_API_REDIRECT |
| FTP | list_ftp_accounts | create_ftp_account, delete_ftp_account | CMD_API_FTP, CMD_API_FTP_SHOW |
| Cron | list_cron_jobs | create_cron_job, delete_cron_job | CMD_API_CRON_JOBS, filemanager/stat |
| Forwarding | list_forwarders | create_forwarder, edit_forwarder, delete_forwarder | CMD_API_EMAIL_FORWARDERS |
| Autoresponders | list_autoresponders | create_autoresponder, delete_autoresponder | CMD_API_EMAIL_AUTORESPONDER |
| Vacation replies | list_vacation_replies | set_vacation_reply, delete_vacation_reply | /api/emailvacation |

## Operating limits

- Add a previously registered domain using the shared account bandwidth and disk quota. Hosting a domain leaves DNS and registration unchanged. Switching the default domain can affect the account's public_html shortcut.
- Check the native DirectAdmin PHP selector before changing PHP. Slot numbers refer to server configuration, e.g. slot 2 need not be the second displayed version. Use the host's panel if the native selector is disabled. A host may provide its own alternative.
- Redirects change .htaccess and use literal paths, HTTP or HTTPS destinations, and status 301, 302 or 303. The default is temporary (302). Lists omit URL query strings and fragments.
- New FTP users are scoped to their own site subdirectory. Passwords go into private local files. The account name on disk is a suggested login. Verify the exact login with list_ftp_accounts because some hosts omit the domain suffix. Use FTPS for encrypted transfers.
- Cron creation assumes the server uses /usr/local/bin/php and /home/USERNAME/domains/DOMAIN/public_html. Choose an existing trusted PHP file using a relative path, without arguments or shell syntax. Anyone able to replace that file could change what gets executed. The default PHP CLI may differ from the site's PHP selector. Schedules follow server time and support numeric cron fields, lists, ranges and steps. The server may impose minimum intervals. Existing commands are hidden. Deletion checks the opaque fingerprint so a reused job ID cannot delete a different job.
- Forwarder edits replace **all** existing destinations with one address. The list shows email addresses only. Verify aliases in the hosting panel before replacing an alias that might contain pipes or special destinations.
- Autoresponders send an ongoing reply without a copy recipient. Vacation replies apply only to the given ISO 8601 time window. Setting a vacation reply replaces its previous settings. Message bodies stay out of list results.

## Protocol references

[Domain management](https://docs.directadmin.com/changelog/version-1.24.1.html) · [PHP selectors](https://docs.directadmin.com/changelog/version-1.48.0.html) · [Redirects](https://docs.directadmin.com/changelog/version-1.25.0.html) · [Redirect status](https://docs.directadmin.com/changelog/version-1.28.2.html) · [FTP, cron and autoresponders](https://docs.directadmin.com/changelog/version-1.21.3.html) · [Forwarders](https://docs.directadmin.com/changelog/version-1.22.3.html) · [Server-specific API specifications](https://docs.directadmin.com/developer/api/index.html)
