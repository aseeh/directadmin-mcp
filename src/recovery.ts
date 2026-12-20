import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { z } from 'zod';
import { configPath, PublicError } from './config.ts';
import { backup, database, databases, ownDatabase } from './account.ts';
import { deployments, readPrivate, rollbackPlan } from './files.ts';
import type { Plan, Register } from './server.ts';
import type { Panel } from './directadmin.ts';

const domain = z
  .string()
  .max(253)
  .regex(/^(?:[a-z0-9-]+\.)+[a-z0-9-]+$/i);
const source = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,128}\.sql(?:\.gz)?$/)
  .describe('Basename of a trusted .sql or .sql.gz file in this profile’s private backups directory.');
const limit = 100 * 1024 * 1024;
async function dump(filename: string) {
  const bytes = await readPrivate(join(dirname(configPath), 'backups', source.parse(filename)), limit);
  let decoded = bytes;
  try {
    if (filename.endsWith('.gz')) decoded = gunzipSync(bytes, { maxOutputLength: limit });
    if (
      !decoded.length ||
      decoded.includes(0) ||
      decoded.toString('utf8', 0, 1024).trimStart().startsWith('<')
    )
      throw Error();
  } catch {
    throw new PublicError('Invalid SQL dump or expanded file exceeds 100 MiB.');
  }
  return { bytes, hash: createHash('sha256').update(bytes).digest('hex') };
}

export async function restoreDatabasePlan(
  api: Panel,
  input: { database: string; source: string; replace: boolean },
) {
  const name = ownDatabase(api, database.parse(input.database));
  const { bytes, hash } = await dump(input.source);
  async function verify(panel: Panel) {
    const target = (await databases(panel)).find((d) => d.database === name);
    if (!target) throw new PublicError('Create the database before importing.');
    if (!input.replace && target.tableCount !== 0)
      throw new PublicError('Nonempty target requires replace=true and review.');
    return target;
  }
  const target = await verify(api);
  return {
    summary: {
      ...input,
      sha256: hash,
      bytes: bytes.length,
      tables: target.tableCount,
      warning: 'Only import trusted SQL. Statements can change or delete data.',
    },
    execute: async (api: Panel) => {
      const current = await dump(input.source);
      if (current.hash !== hash) throw new PublicError('Backup changed. Preview again.');
      const live = await verify(api);
      if (target.tableCount !== live.tableCount || target.sizeBytes !== live.sizeBytes)
        throw new PublicError('Target metadata changed. Preview again.');
      let previous: string | undefined;
      if (input.replace) {
        previous = (await backup(api, { database: name })).path;
        const data = await readPrivate(previous, limit);
        try {
          if (!gunzipSync(data, { maxOutputLength: limit }).length) throw Error();
        } catch {
          throw new PublicError('Cannot verify pre-restore backup. No import attempted.');
        }
      }
      const form = new FormData();
      form.append('sqlfile', new Blob([new Uint8Array(current.bytes)]), input.source);
      try {
        await api.empty('/api/db-manage/databases/' + name + '/import?clean=' + String(input.replace), form);
        return { database: name, imported: input.source, previous };
      } catch (e) {
        throw new PublicError(
          'Import unconfirmed. Check for partial changes.' +
            (previous ? ' Pre-restore backup: ' + previous : '') +
            (e instanceof PublicError ? ' ' + e.message : ''),
        );
      }
    },
  };
}

export function registerRecovery(register: Register, plan: Plan) {
  register(
    'list_deployments',
    'List locally journaled deployments for the account and domain, newest first.',
    { domain },
    async (api, input) => ({ deployments: await deployments(api, input.domain) }),
  );
  plan(
    'rollback_deployment',
    'Restore original website bytes and trash new files from a deployment. Stops on changed files.',
    { domain, deploymentId: z.string().uuid() },
    (api, input) => rollbackPlan(api, input.domain, input.deploymentId),
  );
  plan(
    'restore_database',
    'Import trusted local SQL into an existing database. Replace clears its tables after a safety export.',
    { database, source, replace: z.boolean().default(false) },
    restoreDatabasePlan,
  );
}
