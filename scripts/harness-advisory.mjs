#!/usr/bin/env node
// Advisories and takedowns (db/harness/0009_extensions.sql, api/harness/advisories.ts): what a maintainer
// tells the clients that installed an item. Codeg reads them with /resolve; for what it installed from
// Harness, 'disable' and 'remove' turn it off. This prints the item and its revisions, and on confirmation
// writes the advisory, and with --remove or --block also takes the item or the revisions down.
//
//   pnpm harness:advisory <publisher>/<name> --severity low|medium|high --action notify|disable|remove
//                         [--revisions 3,4] --summary-en "…" [--summary-zh "…"] [--note "…"] [--remote] [--yes]
//                         [--block]   also block the revisions named (item_versions.status 'blocked')
//                         [--remove]  also take the item down (items.status 'removed')
//   pnpm harness:advisory <publisher>/<name> --list [--remote]
//   pnpm harness:advisory --withdraw <advisory id> [--remote] [--yes]
//
// It works on the local D1 (wrangler's) unless --remote names production's. Statements go through
// `npx wrangler d1 execute HARNESS_DB --local|--remote --json -c wrangler.jsonc --command <sql>`, as
// scripts/harness-approve-exec.mjs does; every change is also written to moderation_events.
//
// An advisory is never edited: a wrong one is withdrawn (it is no longer served) and another published.
// No --revisions means every revision, the ones to come included. --block needs --revisions.
import { execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';

// options that take a value, and the rest: read in one pass, so a value (a note saying '--remote') is never a flag
const VALUED = ['--severity', '--action', '--revisions', '--summary-en', '--summary-zh', '--note', '--withdraw'];
const args = process.argv.slice(2);
const values = new Map();
const flags = new Set();
const positional = [];
for (let i = 0; i < args.length; i++) {
  if (VALUED.includes(args[i])) {
    // each once, each with its value: a second --revisions must not undo the first
    const value = args[++i];
    if (values.has(args[i - 1]) || value === undefined) {
      console.error(`${args[i - 1]} ${value === undefined ? 'needs a value' : 'is given twice'}`);
      process.exit(2);
    }
    values.set(args[i - 1], value);
  } else if (args[i].startsWith('--')) flags.add(args[i]);
  else positional.push(args[i]);
}
const flag = (name) => flags.has(name);
const option = (name) => values.get(name);
const [ref] = positional;
const usage = () => {
  console.error(
    [
      'usage: pnpm harness:advisory <publisher>/<name> --severity low|medium|high --action notify|disable|remove',
      '                             [--revisions 3,4] --summary-en "…" [--summary-zh "…"] [--note "…"] [--block] [--remove] [--remote] [--yes]',
      '       pnpm harness:advisory <publisher>/<name> --list [--remote]',
      '       pnpm harness:advisory --withdraw <advisory id> [--remote] [--yes]',
    ].join('\n'),
  );
  process.exit(2);
};
// production only when asked for by name
if (flag('--local') && flag('--remote')) usage();
const where = flag('--remote') ? '--remote' : '--local';
if (where === '--remote') console.log('on production (--remote)');
const quote = (s) => (s === null || s === undefined ? 'NULL' : `'${String(s).replace(/'/g, "''")}'`);

function d1(sql) {
  const out = execFileSync('npx', ['wrangler', 'd1', 'execute', 'HARNESS_DB', where, '--json', '-c', 'wrangler.jsonc', '--command', sql], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(out.slice(out.indexOf('[')))[0].results;
}

/** UUIDv7, as api/ids.ts makes them: ids sort by when they were made. */
function uuidv7() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  const ms = Date.now();
  const hi = Math.floor(ms / 0x1_0000_0000);
  const lo = ms >>> 0;
  b[0] = (hi >>> 8) & 0xff;
  b[1] = hi & 0xff;
  b[2] = (lo >>> 24) & 0xff;
  b[3] = (lo >>> 16) & 0xff;
  b[4] = (lo >>> 8) & 0xff;
  b[5] = lo & 0xff;
  b[6] = (b[6] & 0x0f) | 0x70;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const confirm = async (question) => {
  if (flag('--yes')) return true;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`${question} [y/N] `);
  rl.close();
  return /^y(es)?$/i.test(answer.trim());
};

let by = process.env.USER ?? 'maintainer';
try {
  by = execFileSync('git', ['config', 'user.name'], { encoding: 'utf8' }).trim() || by;
} catch {}
const now = new Date().toISOString();
/** a line in the moderation log, written with the change */
const event = (itemId, versionId, action, data) =>
  `INSERT INTO moderation_events (id, item_id, version_id, actor, action, data, created_at) VALUES (${quote(uuidv7())}, ${quote(itemId)}, ${quote(versionId)}, ${quote(`maintainer:${by}`)}, ${quote(action)}, ${quote(JSON.stringify(data))}, ${quote(now)})`;

const show = (a) =>
  `${a.id}  ${a.severity}/${a.action}  revisions ${JSON.parse(a.revisions).join(',') || 'all'}  ${a.published_at} by ${a.published_by}${a.withdrawn_at ? `  withdrawn ${a.withdrawn_at}` : ''}\n    ${a.summary_en ?? ''}${a.summary_zh ? `\n    ${a.summary_zh}` : ''}`;

// --- withdrawing one
const withdraw = option('--withdraw');
if (withdraw !== undefined) {
  if (!/^[0-9a-f-]{36}$/.test(withdraw)) usage();
  const [a] = d1(`SELECT * FROM advisories WHERE id = ${quote(withdraw)}`);
  if (!a) throw new Error(`no advisory ${withdraw}`);
  console.log(show(a));
  if (a.withdrawn_at) {
    console.log('already withdrawn');
    process.exit(0);
  }
  if (!(await confirm('Withdraw it? Clients are no longer told of it; what they already did stays done.'))) process.exit(1);
  d1(`UPDATE advisories SET withdrawn_at = ${quote(now)} WHERE id = ${quote(withdraw)} AND withdrawn_at IS NULL; ${event(a.item_id, null, 'advisory_withdrawn', { advisory: withdraw })}`);
  console.log('withdrawn');
  process.exit(0);
}

if (!/^[a-z0-9][a-z0-9.-]{0,252}\/[a-z0-9-]{1,64}$/i.test(ref ?? '')) usage();
const [handle, name] = ref.toLowerCase().split('/');
const [item] = d1(`SELECT i.id, i.kind, i.status, i.seq FROM items i JOIN publishers p ON p.id = i.publisher_id WHERE p.handle = ${quote(handle)} AND i.name = ${quote(name)}`);
if (!item) throw new Error(`no item ${ref}`);
const versions = d1(`SELECT id, revision, version, status FROM item_versions WHERE item_id = ${quote(item.id)} AND status != 'staged' ORDER BY revision`);
console.log(`${ref}: ${item.kind}, ${item.status}`);
for (const v of versions) console.log(`  #${v.revision}${v.version ? ` (${v.version})` : ''}  ${v.status}`);

// --- listing an item's
if (flag('--list')) {
  const list = d1(`SELECT * FROM advisories WHERE item_id = ${quote(item.id)} ORDER BY published_at DESC, id DESC`);
  console.log(list.length ? `\n${list.map(show).join('\n')}` : '\nno advisories');
  process.exit(0);
}

// --- publishing one
const severity = option('--severity');
const action = option('--action');
const summaryEn = option('--summary-en')?.trim() || null;
const summaryZh = option('--summary-zh')?.trim() || null;
if (!['low', 'medium', 'high'].includes(severity) || !['notify', 'disable', 'remove'].includes(action) || (!summaryEn && !summaryZh)) usage();
const revisionsText = option('--revisions');
const revisions = revisionsText === undefined ? [] : [...new Set(revisionsText.split(',').map((r) => Number(r.trim())))].sort((a, b) => a - b);
if (revisions.some((r) => !Number.isInteger(r) || r < 1)) usage();
const missing = revisions.filter((r) => !versions.some((v) => v.revision === r));
if (missing.length) throw new Error(`${ref} has no revision ${missing.join(', ')}`);
if (flag('--block') && !revisions.length) throw new Error('--block takes the revisions named in --revisions');

console.log(`\n${severity} advisory, ${action}: ${revisions.length ? `revisions ${revisions.join(', ')}` : 'every revision'}`);
if (summaryEn) console.log(`  en: ${summaryEn}`);
if (summaryZh) console.log(`  zh: ${summaryZh}`);
if (flag('--block')) console.log(`  and block revisions ${revisions.join(', ')}`);
if (flag('--remove')) console.log('  and take the item down (removed)');
if (action !== 'notify') console.log(`Codeg ${action === 'remove' ? 'turns off and offers to uninstall' : 'turns off'} what it installed from Harness at those revisions.`);
if (!(await confirm('Publish it?'))) process.exit(1);

const id = uuidv7();
const statements = [
  `INSERT INTO advisories (id, item_id, severity, action, revisions, summary_en, summary_zh, published_at, published_by, note)
   VALUES (${quote(id)}, ${quote(item.id)}, ${quote(severity)}, ${quote(action)}, ${quote(JSON.stringify(revisions))}, ${quote(summaryEn)}, ${quote(summaryZh)}, ${quote(now)}, ${quote(by)}, ${quote(option('--note') ?? null)})`,
  event(item.id, null, 'advisory', { advisory: id, severity, action, revisions }),
];
if (flag('--block')) {
  for (const v of versions.filter((x) => revisions.includes(x.revision) && x.status !== 'blocked')) {
    statements.push(`UPDATE item_versions SET status = 'blocked' WHERE id = ${quote(v.id)}`, event(item.id, v.id, 'version_status', { from: v.status, to: 'blocked', advisory: id }));
  }
}
if (flag('--remove') && item.status !== 'removed') {
  statements.push(
    `UPDATE items SET status = 'removed', updated_at = ${quote(now)} WHERE id = ${quote(item.id)}`,
    // off the shelves: its search row goes with it
    `DELETE FROM item_search WHERE rowid = ${Number(item.seq)}`,
    event(item.id, null, 'status', { from: item.status, to: 'removed', advisory: id }),
  );
}
d1(statements.join(';\n'));
console.log(`published ${id}`);
