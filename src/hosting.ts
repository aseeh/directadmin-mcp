import { createHash } from 'node:crypto';
import { z } from 'zod';
import { provision } from './account.ts';
import { PublicError } from './config.ts';
import { invalid, type Panel } from './directadmin.ts';
import { website } from './files.ts';
import type { Register, Plan } from './server.ts';

const domain = z
  .string()
  .max(253)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/);
const site = { domain };
const local = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_.-]{0,62}$/)
  .refine((v) => !v.includes('..') && !v.endsWith('.'));
const address = { domain, user: local.describe('Local part without @domain.') };
const ftp = { domain, user: z.string().regex(/^[a-z][a-z0-9_-]{0,30}$/) };
const message = z
  .string()
  .min(1)
  .max(8192)
  .regex(/^[^\0]+$/);
const location = z
  .string()
  .max(1024)
  .regex(/^\/(?:[A-Za-z0-9_.~-]+\/)*[A-Za-z0-9_.~-]*$/)
  .refine((path) => !path.split('/').some((s) => s === '.' || s === '..'));
const destination = z
  .string()
  .max(2048)
  .regex(/^https?:\/\/[^\s\\<>"']+$/)
  .refine((v) => {
    const url = URL.parse(v);
    return !!url && !url.username && !url.password && !/%(?:0a|0d)/i.test(v);
  });
const digest = (text: string) => createHash('sha256').update(text).digest('hex');

function cronField(min: number, max: number) {
  return z
    .string()
    .max(80)
    .refine(
      (field) =>
        field.split(',').every((part) => {
          const match = /^(\*|\d{1,2})(?:-(\d{1,2}))?(?:\/(\d{1,2}))?$/.exec(part);
          if (!match) return false;
          const [, from, to, step] = match;
          if (step && (Number(step) < 1 || Number(step) > max)) return false;
          if (from === '*') return !to;
          if (Number(from) < min || Number(from) > max) return false;
          return to ? Number(to) >= Number(from) && Number(to) <= max : !step;
        }),
      'Use numeric cron fields with *, ranges, steps or lists.',
    );
}

async function cronJobs(api: Panel) {
  const fields = await api.legacy('CRON_JOBS');
  return [...fields]
    .filter(([key]) => /^\d+$/.test(key))
    .map(([id, value]) => {
      const words = value.trim().split(/\s+/);
      const schedule =
        words.slice(0, 5).every((w) => /^[\d*,/-]+$/.test(w)) && words.length > 5
          ? words.slice(0, 5).join(' ')
          : null;
      // Existing commands may contain credentials. A digest identifies the job without exposing the command.
      return { id, schedule, fingerprint: digest(value) };
    });
}

async function phpInfo(api: Panel, domain: string) {
  const fields = await api.legacy('ADDITIONAL_DOMAINS', { domain, action: 'view' });
  if (!fields.has('has_php_selector')) throw invalid();
  const enabled = fields.get('has_php_selector') === 'yes';
  const selected = Object.fromEntries([...fields].filter(([key]) => /^php\d+_(select|ver|info)$/.test(key)));
  return { domain, enabled, selected };
}

async function entries(api: Panel, command: string, domain: string, extra: Record<string, string> = {}) {
  const fields = await api.legacy(command, { domain, ...extra });
  return [...fields].filter(([key]) => !(key === 'error' && fields.get('error') === '0'));
}

export function registerHosting(register: Register, plan: Plan) {
  plan(
    'create_domain',
    'Add an existing registered domain to hosting with shared quota and bandwidth. No registrar or nameserver changes.',
    { domain, ssl: z.boolean().default(true), php: z.boolean().default(true) },
    (_, input) => ({
      summary: input,
      execute: (api) =>
        api.change('DOMAIN', {
          domain: input.domain,
          action: 'create',
          ubandwidth: 'unlimited',
          uquota: 'unlimited',
          cgi: 'OFF',
          ssl: input.ssl ? 'ON' : 'OFF',
          php: input.php ? 'ON' : 'OFF',
        }),
    }),
  );
  plan(
    'set_default_domain',
    'Switch the default hosted domain, including the account public_html shortcut.',
    site,
    (_, input) => ({
      summary: input,
      execute: async (api) => {
        if (!(await api.domains()).includes(input.domain))
          throw new PublicError('Select an existing hosted domain.');
        return api.change('DOMAIN', { action: 'select', default: 'yes', select0: input.domain });
      },
    }),
  );

  register(
    'get_php_version',
    'Read the native DirectAdmin PHP selector and active versions when available.',
    site,
    (api, { domain }) => phpInfo(api, domain),
  );
  plan(
    'set_php_version',
    'Switch native DirectAdmin PHP selector slots. Verify slot mapping with your host before applying.',
    {
      domain,
      primarySlot: z.number().int().min(1).max(9),
      secondarySlot: z
        .number()
        .int()
        .min(0)
        .max(9)
        .optional()
        .describe('0 disables the secondary selector. Omit to keep the current slot.'),
    },
    async (api, input) => {
      const current = await phpInfo(api, input.domain);
      if (!current.enabled)
        throw new PublicError(
          'The native DirectAdmin PHP selector is unavailable on this domain. Check the host’s PHP settings.',
        );
      const secondary =
        input.secondarySlot === undefined ? current.selected.php2_select : String(input.secondarySlot);
      if (secondary === String(input.primarySlot))
        throw new PublicError('Select distinct primary and secondary slots.');
      return {
        summary: { ...input, current },
        execute: async (api) => {
          const now = await phpInfo(api, input.domain);
          if (
            !now.enabled ||
            now.selected.php1_select !== current.selected.php1_select ||
            now.selected.php2_select !== current.selected.php2_select
          )
            throw new PublicError('Selector changed. Preview again.');
          return api.change('DOMAIN', {
            action: 'php_selector',
            domain: input.domain,
            php1_select: String(input.primarySlot),
            ...(secondary !== undefined ? { php2_select: secondary } : {}),
          });
        },
      };
    },
  );

  register(
    'list_redirects',
    'List domain redirects. URL query strings and fragments are omitted.',
    site,
    async (api, { domain }) => ({
      domain,
      redirects: (await entries(api, 'REDIRECT', domain, { apitype: 'yes' })).map(([from, value]) => {
        const details = new URLSearchParams(value);
        const url = URL.parse(details.get('to') || value);
        return { from, to: url ? url.origin + url.pathname : null, status: details.get('type') };
      }),
    }),
  );
  plan(
    'create_redirect',
    'Add an HTTP redirect to the site .htaccess file. Defaults to 302.',
    { domain, from: location, to: destination, status: z.enum(['301', '302', '303']).default('302') },
    (_, input) => ({
      summary: input,
      execute: (api) =>
        api.change('REDIRECT', {
          action: 'add',
          domain: input.domain,
          from: input.from,
          to: input.to,
          type: input.status,
        }),
    }),
  );
  plan(
    'delete_redirect',
    'Remove a site redirect by its exact source path.',
    { domain, from: location },
    (_, input) => ({
      summary: input,
      execute: (api) =>
        api.change('REDIRECT', { action: 'delete', domain: input.domain, select0: input.from }),
    }),
  );

  register(
    'list_ftp_accounts',
    'List FTP login names without returning private paths.',
    site,
    async (api, { domain }) => ({
      domain,
      accounts: (await entries(api, 'FTP', domain)).map(([user]) => user),
    }),
  );
  plan(
    'create_ftp_account',
    'Create a dedicated FTP user restricted to its own public_html/<user> subdirectory. Saves a generated password locally.',
    ftp,
    (api, input) => {
      if (input.user === api.username) throw new PublicError('Use a dedicated FTP username.');
      return {
        summary: input,
        execute: (api) =>
          provision('ftp', input.user + '@' + input.domain, (password) =>
            api.change('FTP', {
              ...input,
              action: 'create',
              type: 'user',
              passwd: password,
              passwd2: password,
            }),
          ),
      };
    },
  );
  plan('delete_ftp_account', 'Delete one non-system FTP login. Preserves files.', ftp, (_, input) => ({
    summary: input,
    execute: async (api) => {
      if (input.user === api.username) throw new PublicError('The account login cannot be removed.');
      const info = await api.legacy('FTP_SHOW', input);
      if (
        info.get('user') !== input.user ||
        !['ftp', 'user', 'domain', 'custom'].includes(info.get('type') || '')
      )
        throw new PublicError('Cannot verify a non-system FTP account.');
      return api.change('FTP', { action: 'delete', domain: input.domain, select0: input.user });
    },
  }));

  register(
    'list_cron_jobs',
    'List account-wide cron IDs, schedules and fingerprints. Commands are hidden.',
    {},
    async (api) => ({ jobs: await cronJobs(api) }),
  );
  plan(
    'create_cron_job',
    'Schedule one existing hosted PHP script using the server default PHP CLI and server time. No shell commands or arguments.',
    {
      domain,
      script: z
        .string()
        .max(400)
        .regex(/^(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*\.php$/)
        .describe('Relative to public_html.'),
      minute: cronField(0, 59),
      hour: cronField(0, 23),
      dayofmonth: cronField(1, 31),
      month: cronField(1, 12),
      dayofweek: cronField(0, 7),
    },
    (_, input) => ({
      summary: input,
      execute: async (api) => {
        const { domain, script, ...schedule } = input;
        await website(api, domain).check(script, 'file');
        const command =
          '/usr/local/bin/php /home/' + api.username + '/domains/' + domain + '/public_html/' + script;
        return api.change('CRON_JOBS', { action: 'create', ...schedule, command });
      },
    }),
  );
  plan(
    'delete_cron_job',
    'Remove a cron job only if its schedule and command still match the listed fingerprint.',
    { id: z.string().regex(/^\d+$/), fingerprint: z.string().regex(/^[a-f0-9]{64}$/) },
    (_, input) => ({
      summary: input,
      execute: async (api) => {
        const job = (await cronJobs(api)).find((job) => job.id === input.id);
        if (job?.fingerprint !== input.fingerprint)
          throw new PublicError('Cron job changed or missing. Refresh the list.');
        return api.change('CRON_JOBS', { action: 'delete', select0: input.id });
      },
    }),
  );

  register(
    'list_forwarders',
    'List forwarding aliases and email destinations. Non-email targets are omitted.',
    site,
    async (api, { domain }) => ({
      domain,
      forwarders: (await entries(api, 'EMAIL_FORWARDERS', domain)).map(([user, targets]) => ({
        user,
        emails: targets
          .split(',')
          .map((v) => v.trim())
          .filter((v) => z.email().safeParse(v).success),
      })),
    }),
  );
  for (const action of ['create', 'modify'] as const) {
    plan(
      action === 'create' ? 'create_forwarder' : 'edit_forwarder',
      action === 'create'
        ? 'Create an email forwarding alias to one address.'
        : 'Replace every destination of an alias with one email address.',
      { ...address, email: z.email().max(254) },
      (_, input) => ({
        summary: input,
        execute: (api) => api.change('EMAIL_FORWARDERS', { ...input, action }),
      }),
    );
  }
  plan(
    'delete_forwarder',
    'Remove an entire forwarding alias including its destinations.',
    address,
    (_, input) => ({
      summary: input,
      execute: (api) =>
        api.change('EMAIL_FORWARDERS', { action: 'delete', domain: input.domain, select0: input.user }),
    }),
  );

  register(
    'list_autoresponders',
    'List auto-reply names and whether copies are sent. Excludes message bodies.',
    site,
    async (api, { domain }) => ({
      domain,
      autoresponders: (await entries(api, 'EMAIL_AUTORESPONDER', domain)).map(([user, email]) => ({
        user,
        ccEnabled: !!email,
      })),
    }),
  );
  plan(
    'create_autoresponder',
    'Create an email auto-reply without a CC recipient.',
    { ...address, message },
    (_, input) => ({
      summary: { domain: input.domain, user: input.user, messageBytes: Buffer.byteLength(input.message) },
      execute: (api) =>
        api.change('EMAIL_AUTORESPONDER', {
          action: 'create',
          domain: input.domain,
          user: input.user,
          text: input.message,
          cc: 'OFF',
          create: 'Create',
        }),
    }),
  );
  plan('delete_autoresponder', 'Remove one autoresponder.', address, (_, input) => ({
    summary: input,
    execute: (api) =>
      api.change('EMAIL_AUTORESPONDER', { action: 'delete', domain: input.domain, select0: input.user }),
  }));

  register(
    'list_vacation_replies',
    'List each vacation reply schedule without its message content.',
    site,
    async (api, { domain }) => ({
      domain,
      replies: z
        .record(z.string(), z.object({ startTime: z.string(), endTime: z.string() }))
        .parse(await api.json('/api/emailvacation/' + domain)),
    }),
  );
  plan(
    'set_vacation_reply',
    'Create or replace one scheduled plain-text vacation reply. Provide ISO dates with timezone.',
    {
      ...address,
      message,
      startTime: z.iso.datetime({ offset: true }),
      endTime: z.iso.datetime({ offset: true }),
      subjectPrefix: z
        .string()
        .max(120)
        .regex(/^[^\r\n\0]*$/)
        .default('Away'),
      replyIntervalSec: z.number().int().min(3600).max(2592000).default(86400),
    },
    (_, input) => {
      const { domain, user, ...settings } = input;
      if (Date.parse(settings.endTime) <= Date.parse(settings.startTime))
        throw new PublicError('End must follow start.');
      return {
        summary: {
          domain,
          user,
          startTime: settings.startTime,
          endTime: settings.endTime,
          subjectPrefix: settings.subjectPrefix,
          replyIntervalSec: settings.replyIntervalSec,
          messageBytes: Buffer.byteLength(input.message),
        },
        execute: (api) =>
          api.empty('/api/emailvacation/' + domain + '/' + user, { ...settings, plainContent: true }, 'PUT'),
      };
    },
  );
  plan('delete_vacation_reply', 'Remove one scheduled vacation reply.', address, (_, input) => ({
    summary: input,
    execute: async (api) => {
      if ((await api.json('/api/emailvacation/' + input.domain + '/' + input.user, 'DELETE')) !== null)
        throw invalid();
      return { success: true };
    },
  }));
}
