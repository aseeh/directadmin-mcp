import { z } from 'zod';
import { PublicError } from './config.ts';
import type { Panel } from './directadmin.ts';
import type { Plan, Register } from './server.ts';

const hostname = z
  .string()
  .max(253)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/);
async function summary(api: Panel) {
  const settings = await api.legacy('SHOW_USER_CONFIG', { user: api.username });
  const main = hostname.safeParse(settings.get('domain'));
  if (!main.success)
    throw new PublicError('Cannot verify the primary domain. Check CMD_API_SHOW_USER_CONFIG permissions.');
  const limits = ['bandwidth', 'quota', 'vdomains', 'nsubdomains', 'mysql', 'ftp', 'nemails'];
  return {
    mainDomain: main.data,
    limits: Object.fromEntries(
      limits.flatMap((key) => {
        const value = settings.get(key);
        return value && /^(?:[0-9.]+|unlimited)$/i.test(value) ? [[key, value]] : [];
      }),
    ),
  };
}
async function checkSecondary(api: Panel, domain: string) {
  const { mainDomain } = await summary(api);
  const domains = await api.domains();
  if (!domains.includes(mainDomain) || domain === mainDomain || !domains.includes(domain))
    throw new PublicError('Only a verified, non-primary hosted domain can be removed.');
  return mainDomain;
}
export function registerDomains(register: Register, plan: Plan) {
  register(
    'get_account_limits',
    'Read the main domain and hosting limits. Disk and bandwidth use DirectAdmin MB.',
    {},
    summary,
  );
  plan(
    'delete_domain',
    'Permanently remove a secondary hosted domain including its website, DNS and mail. Verify independent backups first. Does not cancel registration.',
    { domain: hostname },
    async (api, { domain }) => {
      const mainDomain = await checkSecondary(api, domain);
      return {
        summary: {
          domain,
          mainDomain,
          permanent: true,
          impact: 'Website, mailbox and DNS data can be permanently lost.',
        },
        execute: async (api) => {
          if ((await checkSecondary(api, domain)) !== mainDomain)
            throw new PublicError('Primary domain changed. Preview again.');
          return api.change('DOMAIN', { delete: 'yes', confirmed: 'yes', select0: domain });
        },
      };
    },
  );
}
