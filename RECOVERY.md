# Recovering a deployment or database

All changes use the normal preview and apply flow. Review the exact scope, then call `asura_apply_change` with the preview’s `changeId`. Check the result before repeating a failed operation. A timeout can occur after the panel has already made a change.

## Roll back a deployment

1. Find the `deploymentId` in the deploy result, the error message or `asura_list_deployments` with the same domain. History is local to the profile and DirectAdmin account.
2. Call `asura_preview_rollback_deployment` with `domain` and `deploymentId`. Inspect the lists of files to restore and trash.
3. Apply the plan. Files with unchanged deployed bytes revert to their previous contents. Newly added files go to DirectAdmin trash. Files already at their original state are skipped. Any other file change stops the operation. Inspect conflicts before proceeding.
4. Recheck the site. If interrupted, make a fresh preview for the same deployment. Check any unacknowledged upload manually.

A deployment preflights the staged hashes, destination directories, conflicts and original bytes before changing the remote site. Each file is limited to 10 MiB, and staged files and original files each have a separate 50 MiB total limit. Each inspected directory must fit in a single panel listing of at most 1,000 entries. Deployment records only confirmed uploads. A failure between a server write and local confirmation may require manual recovery of that file. Keep other editors and deployment jobs paused during these operations, because DirectAdmin cannot atomically compare and replace a directory tree.

Rollback covers file contents from `asura_preview_deploy`. It leaves directories in place and cannot restore timestamps, permissions, databases, manual edits or separate single-file writes. Keep independent backups. Rollback snapshots can contain sensitive site data. They remain in the local profile’s `deployments/<deploymentId>/` directory until removed manually. Deleting a snapshot prevents future recovery from it.

## Import or restore a database

1. Use a trusted local SQL dump. An existing `asura_preview_backup_database` export works. Alternatively, place a reviewed file named for example `reviewed.sql` or `reviewed.sql.gz` directly inside the active profile’s `backups/` directory. On Unix keep the file owner-only with mode 0600. Links and arbitrary filesystem paths are rejected. The raw and expanded limits are each 100 MiB.
2. Prefer restoring to a new empty database. Call `asura_preview_restore_database` with the full prefixed `database` name and `source` set to the basename only. For example:

```json
{"database":"demo_restore","source":"reviewed.sql.gz","replace":false}
```

3. Verify the target, file fingerprint and table count. A nonempty database requires explicit `replace: true`. This asks DirectAdmin to clean the database before importing, which can destroy existing data. Keep an independent backup first.
4. Apply and verify. The server rechecks the file hash and target metadata. For replacement, it first exports a local safety copy and checks that it decompresses. The return value or an unconfirmed import error gives the safety copy path. On failure, inspect the database for partial changes. Restoration is never retried automatically.

SQL can execute changes even when `replace` is false. This tool validates file access, size, compression and target metadata. It does not inspect the meaning of SQL statements. Use only dumps you trust and have reviewed for the intended target. Previews and restores do not apply database user grants.

The default local profile directory is `~/.config/asura-mcp/`. Named profiles use `~/.config/asura-mcp/profiles/<name>/`. Protect both the files and their parent directories with the operating system’s access controls. These recovery workflows have been tested against a simulated DirectAdmin panel.
