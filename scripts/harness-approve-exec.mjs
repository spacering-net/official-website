#!/usr/bin/env node
// Approve a plugin revision for installing whole (docs/harness-plugins.md, section 6): a plugin that runs
// things on its own (hooks, code, MCP servers) is offered whole only at a package hash a maintainer has
// looked at. This prints what changed since the last approved revision, what runs on its own first, and
// on confirmation records the revision's package hash in exec_approvals.
//
// A Codeg extension's revision the same way (api/harness/extension.ts): one that runs code (a process,
// iframe panels, MCP servers, agents or model tools) is offered only at an approved tree hash; its
// process can read every file of the package, so every changed file is listed with what it may do.
// A declarative one needs no approval.
//
//   pnpm harness:approve-exec <publisher>/<name> <revision> [--local] [--yes] [--note "…"]
//   pnpm harness:approve-exec <publisher>/<name> <revision> --revoke [--local] [--yes]
//
// --local works on the local D1 (wrangler's), otherwise on production's.
import { execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const [ref, revisionText] = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--note');
const revision = Number(revisionText);
if (!/^[a-z0-9][a-z0-9.-]{0,252}\/[a-z0-9-]{1,64}$/i.test(ref ?? '') || !Number.isInteger(revision) || revision < 1) {
  console.error('usage: pnpm harness:approve-exec <publisher>/<name> <revision> [--local] [--yes] [--revoke] [--note "…"]');
  process.exit(2);
}
const where = flag('--local') ? '--local' : '--remote';
const quote = (s) => `'${String(s).replace(/'/g, "''")}'`;

function d1(sql) {
  const out = execFileSync('npx', ['wrangler', 'd1', 'execute', 'HARNESS_DB', where, '--json', '-c', 'wrangler.jsonc', '--command', sql], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(out.slice(out.indexOf('[')))[0].results;
}

const [handle, name] = ref.toLowerCase().split('/');
const [item] = d1(`SELECT i.id, i.kind, i.status FROM items i JOIN publishers p ON p.id = i.publisher_id WHERE p.handle = ${quote(handle)} AND i.name = ${quote(name)}`);
if (!item) throw new Error(`no item ${ref}`);
if (item.kind !== 'plugin' && item.kind !== 'extension') throw new Error(`${ref} is a ${item.kind}, not a plugin or an extension`);
const extension = item.kind === 'extension';
const versions = d1(
  `SELECT v.id, v.revision, v.version, v.status, v.content_sha256, json_extract(v.metadata, '$.plugin.autorunFiles') AS autorun_files,
          json_extract(v.metadata, '$.plugin.mcpUnpinned') AS unpinned, v.grants, a.content_sha256 IS NOT NULL AS approved
     FROM item_versions v LEFT JOIN exec_approvals a ON a.content_sha256 = v.content_sha256
    WHERE v.item_id = ${quote(item.id)} AND v.status != 'staged' ORDER BY v.revision`,
);
const target = versions.find((v) => v.revision === revision);
if (!target) throw new Error(`${ref} has no revision ${revision} (staged revisions are not shown until their reconcile)`);
console.log(`${ref} #${target.revision}${target.version ? ` (${target.version})` : ''}: ${target.status}, package ${target.content_sha256}`);
if (target.approved && !flag('--revoke')) {
  console.log('already approved');
  process.exit(0);
}
const unpinned = JSON.parse(target.unpinned ?? '[]');
if (unpinned.length) console.log(`note: MCP servers not pinned (${unpinned.join(', ')}): it is not offered whole while that is so, approved or not`);
// an extension: what it may do, as the user is asked to agree to it
const grants = extension ? JSON.parse(target.grants ?? '{}') : null;
if (extension) {
  const execution = grants.execution ?? [];
  if (!execution.length && !flag('--revoke')) {
    console.log('a declarative extension: it runs no code and needs no approval');
    process.exit(0);
  }
  console.log(`\nruns code by: ${execution.join(', ')}`);
  for (const c of grants.capabilities ?? []) console.log(`  capability  ${c}`);
  for (const h of grants.hooks ?? []) console.log(`  hook        ${h}`);
  for (const e of grants.events ?? []) console.log(`  event       ${e}`);
  for (const m of grants.mcp ?? []) console.log(`  MCP         ${m.id} · ${[m.command, ...(m.args ?? [])].join(' ')}${m.envKeys ? ` (env ${m.envKeys.join(', ')})` : ''}`);
  for (const a of grants.agents ?? []) console.log(`  agent       ${a.id} · ${JSON.stringify(a.distribution)}`);
  for (const t of grants.tools ?? []) console.log(`  tool        ${t.id}`);
}

const confirm = async (question) => {
  if (flag('--yes')) return true;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`${question} [y/N] `);
  rl.close();
  return /^y(es)?$/i.test(answer.trim());
};

if (flag('--revoke')) {
  const effect = extension ? 'Codeg turns it off where it is installed.' : 'Codeg turns its hooks off where it is installed whole.';
  if (!(await confirm(`Take back the approval of ${ref} #${revision}? ${effect}`))) process.exit(1);
  d1(`DELETE FROM exec_approvals WHERE content_sha256 = ${quote(target.content_sha256)}`);
  console.log('approval taken back');
  process.exit(0);
}

// what changed since the last approved revision before it (or everything, the first time)
const base = [...versions].reverse().find((v) => v.revision < revision && v.approved);
const filesOf = (id) => new Map(d1(`SELECT path, sha256, size, executable FROM version_files WHERE version_id = ${quote(id)}`).map((f) => [f.path, f]));
const now = filesOf(target.id);
const before = base ? filesOf(base.id) : new Map();
const autorun = new Set([...JSON.parse(target.autorun_files ?? '[]'), ...(base ? JSON.parse(base.autorun_files ?? '[]') : [])]);
// a file made executable is listed with what runs, wherever it is
// (an extension's process may run any of its files: all of them are listed with what runs)
const runnable = (c) => extension || autorun.has(c.path) || /\+x/.test(c.what);
const changes = [];
for (const [path, f] of now) {
  const old = before.get(path);
  if (!old) changes.push({ path, what: f.executable ? 'added +x' : 'added', size: f.size });
  else if (old.sha256 !== f.sha256) changes.push({ path, what: old.executable !== f.executable ? `changed ${f.executable ? '+x' : '-x'}` : 'changed', size: f.size });
  // runnable now or no longer, the same bytes: a change to what runs as much as any
  else if (!!old.executable !== !!f.executable) changes.push({ path, what: f.executable ? 'now +x' : 'now -x', size: f.size });
}
for (const [path, f] of before) if (!now.has(path)) changes.push({ path, what: 'removed', size: f.size });
const show = (title, list) => {
  console.log(`\n${title} (${list.length})`);
  for (const c of list) console.log(`  ${c.what.padEnd(11)} ${c.path}  ${c.size} B`);
};
console.log(base ? `\ncompared with #${base.revision}${base.version ? ` (${base.version})` : ''}, the last approved` : '\nno revision approved before: every file');
show('runs on its own, is named by what does, or is executable', changes.filter(runnable));
show('everything else', changes.filter((c) => !runnable(c)));
console.log(`\nread the files at https://github.com/ (the revision's source commit) or GET /api/harness/v1/blobs/<sha256>`);

if (!(await confirm(extension ? `Approve ${ref} #${revision} for installing?` : `Approve ${ref} #${revision} for installing whole?`))) process.exit(1);
let by = process.env.USER ?? 'maintainer';
try {
  by = execFileSync('git', ['config', 'user.name'], { encoding: 'utf8' }).trim() || by;
} catch {}
d1(
  `INSERT INTO exec_approvals (content_sha256, approved_by, approved_at, note) VALUES (${quote(target.content_sha256)}, ${quote(by)}, ${quote(new Date().toISOString())}, ${quote(option('--note') ?? '')})
   ON CONFLICT (content_sha256) DO NOTHING`,
);
console.log('approved');
