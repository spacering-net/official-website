import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';

// Sets an account's relay tier (api/relay/README.md). There is no payment
// flow yet: operators set it by hand. Prints the SQL; with --apply it runs it
// on the production database through wrangler's login.
const USAGE = `Usage:
  node scripts/relay-plan.mjs --srn 10000 --tier paid [--limits '{"hosts":20}'] [--apply]
  node scripts/relay-plan.mjs --srn 10000 --tier free [--apply]

--tier free without --limits deletes the account's row: free is the default.
--limits overrides some of the tier's numbers (hosts, devices, conns, bps; 0 bps: no limit).`;
const { values } = parseArgs({ options: { srn: { type: 'string' }, tier: { type: 'string' }, limits: { type: 'string' }, apply: { type: 'boolean' } } });
if (!values.srn || !/^[1-9][0-9]{4,8}$/.test(values.srn)) throw new Error(`An SRN (ring number) is required.\n${USAGE}`);
if (values.tier !== 'free' && values.tier !== 'paid') throw new Error(`--tier is free or paid.\n${USAGE}`);
let limits = null;
if (values.limits !== undefined) {
  const parsed = JSON.parse(values.limits);
  const keys = ['hosts', 'devices', 'conns', 'bps'];
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Object.keys(parsed).length
    || Object.entries(parsed).some(([key, value]) => !keys.includes(key) || !Number.isSafeInteger(value) || value < 0)) {
    throw new Error(`--limits is a JSON object of non-negative integers: ${keys.join(', ')}.`);
  }
  limits = JSON.stringify(parsed);
}

const srn = Number(values.srn);
const q = (value) => (value === null ? 'NULL' : `'${String(value).replaceAll("'", "''")}'`);
const stamp = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
// An unknown SRN selects no user, so nothing is written: check the changed rows.
const sql = values.tier === 'free' && limits === null
  ? `DELETE FROM relay_plans WHERE user_id = (SELECT id FROM users WHERE number = ${srn});`
  : `INSERT INTO relay_plans (user_id, tier, limits, updated_at) SELECT id, ${q(values.tier)}, ${q(limits)}, ${stamp} FROM users WHERE number = ${srn}
  ON CONFLICT (user_id) DO UPDATE SET tier = excluded.tier, limits = excluded.limits, updated_at = excluded.updated_at;`;

console.info(sql);
if (!values.apply) {
  console.info('\nNot applied. Run again with --apply, or: npx wrangler d1 execute DB --remote -c wrangler.jsonc --command "<the SQL above>"');
} else {
  const out = execFileSync('npx', ['wrangler', 'd1', 'execute', 'DB', '--remote', '--json', '-c', 'wrangler.jsonc', '--command', sql], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [result] = JSON.parse(out.slice(out.indexOf('[')));
  const changes = result?.meta?.changes ?? 0;
  console.info(`\n${changes} row(s) changed.${changes ? '' : ' No account has that SRN, or it already had no row.'}`);
}
