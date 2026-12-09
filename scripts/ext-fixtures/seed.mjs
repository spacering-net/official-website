#!/usr/bin/env node
// Seeds the local SRN of Codeg's end-to-end tests (Codeg's extensions plan §11.5 FX) with the examples of a
// checkpoint's fixture branch, each an extension item the way an import makes one, one code extension
// approved. Uses this repository's own code (readExtension, extensionInput, saveVersions), not a copy; the
// state (a SQLite file and R2 directories, scripts/ext-fixtures/srn-env.mjs) is what serve.mjs serves.
//
//   node --import ./tests/harness/register.mjs scripts/ext-fixtures/seed.mjs \
//        --examples-repo /Users/xggz/work/codeg-extensions --ref fixtures/cp-<n> \
//        --state /Users/xggz/work/ext-e2e/srn [--examples a,b] [--approve command-guard] [--publisher spacering-net] [--keep]
//
// - Every top-level `<dir>/dist/codeg-extension.json` of the ref is an example (or those --examples names);
//   its package is `<dir>/dist` as committed (git, not the working tree).
// - The publisher is the GitHub account the examples' `codeg.*` ids belong to (spacering-net, by
//   EXTENSION_ID_PREFIXES; D75: a domain handle cannot publish extensions yet); the repository
//   `<publisher>/codeg-extension-examples`, MIT.
// - Items are put on the shelves whatever the checks decided (a fixture, not a moderation test): status
//   'public', search rows and facet counts rebuilt.
// - --approve (default command-guard) approves those code extensions at their tree hash (exec_approvals);
//   the others stay unapproved, so Codeg refuses to install them from SRN. Declarative ones need none.
// - The state starts over unless --keep. A summary goes to stdout and to <state>/seed.json.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { extensionInput, readExtension } from '../../api/harness/extension.ts';
import { SERVED_EXTENSION_LIMITS } from '../../api/harness/limits.ts';
import { recountFacets, reindex } from '../../api/harness/search.ts';
import { rankInputs, saveVersions } from '../../api/harness/store.ts';
import { loadTags } from '../../api/harness/tags.ts';
import { fixtureEnv } from './srn-env.mjs';

const git = (repo, args, encoding = 'utf8') => {
  const out = execFileSync('git', ['-C', repo, ...args], { maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  return encoding === 'buffer' ? out : out.toString('utf8').replace(/\n$/, '');
};

/** The files under `treeish` (`<commit>:<dir>`), as the importers hand them over: path, bytes, executable. */
function packageFiles(repo, treeish) {
  const listing = git(repo, ['ls-tree', '-r', '-z', '--full-tree', treeish]);
  const files = [];
  for (const record of listing.split('\0')) {
    if (!record) continue;
    const tab = record.indexOf('\t');
    const [mode, type, sha] = record.slice(0, tab).split(' ');
    // a link is not part of a package SRN keeps (the import refuses them); the fixtures have none
    if (type !== 'blob' || mode === '120000') continue;
    files.push({ path: record.slice(tab + 1), data: new Uint8Array(git(repo, ['cat-file', 'blob', sha], 'buffer')), executable: mode === '100755' });
  }
  return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** The top-level directories of `commit` with a built package. */
function exampleDirs(repo, commit) {
  return git(repo, ['ls-tree', '-d', '--name-only', commit])
    .split('\n')
    .filter(Boolean)
    .filter((dir) => {
      try {
        git(repo, ['cat-file', '-e', `${commit}:${dir}/dist/codeg-extension.json`]);
        return true;
      } catch {
        return false;
      }
    })
    .sort();
}

const isCode = (grantsJson) => (JSON.parse(grantsJson).execution ?? []).length > 0;

/**
 * Seeds `state` from `ref` of `examplesRepo`; resolves to the summary. `approve` names example directories
 * (null: the default, `command-guard` when it is there); approving one that is not seeded is an error.
 */
export async function seed({ examplesRepo, ref, state, examples = null, approve = null, publisher = 'spacering-net', keep = false, log = () => {} }) {
  const commit = git(examplesRepo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  const committedAt = git(examplesRepo, ['show', '-s', '--format=%cI', commit]);
  if (!keep) rmSync(join(state, 'r2'), { recursive: true, force: true });
  mkdirSync(state, { recursive: true });
  const env = fixtureEnv(state, { fresh: !keep });
  const db = env.HARNESS_DB;

  const available = exampleDirs(examplesRepo, commit);
  const dirs = examples ?? available;
  for (const dir of dirs) if (!available.includes(dir)) throw new Error(`${ref} has no built example ${dir} (it has ${available.join(', ')})`);

  const pub = { kind: 'github', handle: publisher, name: publisher, githubLogin: publisher, githubId: 1 };
  const repo = {
    full_name: `${publisher}/codeg-extension-examples`,
    html_url: `https://github.com/${publisher}/codeg-extension-examples`,
    default_branch: 'main',
    stargazers_count: 0,
    archived: false,
    license: { spdx_id: 'MIT' },
    owner: { id: 1, login: publisher, type: 'Organization' },
  };
  const tags = await loadTags(db);

  const inputs = [];
  const seeded = [];
  const skipped = [];
  for (const dir of dirs) {
    const root = `${dir}/dist`;
    const files = packageFiles(examplesRepo, `${commit}:${root}`);
    const read = await readExtension(root, files, pub, null, SERVED_EXTENSION_LIMITS);
    if (read.problems.length) {
      skipped.push({ dir, why: read.problems });
      continue;
    }
    const input = await extensionInput(repo, commit, committedAt, read, files, {
      rules: [],
      hash: 'fx-fixtures',
      tags,
      repoLicense: 'MIT',
      publisher: pub,
      key: `github:${repo.full_name}:${root}`,
      db,
    });
    if (!input) {
      skipped.push({ dir, why: 'kept out by its license or a credential in it' });
      continue;
    }
    inputs.push(input);
    seeded.push({ dir, id: read.descriptor.id, version: read.descriptor.version, contentSha256: read.contentSha256, consentSha256: read.consentSha256, isCode: isCode(read.grantsJson) });
  }
  for (const s of skipped) log(`skipped ${s.dir}: ${typeof s.why === 'string' ? s.why : JSON.stringify(s.why)}`);
  if (!inputs.length) throw new Error(`nothing to seed from ${ref}`);

  rankInputs(inputs);
  await saveVersions(env, inputs);

  // on the shelves, whatever the checks decided
  const ids = [];
  for (const s of seeded) {
    const [row] = db.rows('SELECT id, name, status, latest_revision FROM items WHERE extension_id = ?', s.id);
    if (!row) throw new Error(`${s.id} was not saved`);
    if (row.status !== 'public') {
      log(`${s.id}: status ${row.status} → public`);
      db.sqlite.prepare("UPDATE items SET status = 'public', listed_reasons = '[]' WHERE id = ?").run(row.id);
    }
    Object.assign(s, { item: row.id, ref: `${publisher}/${row.name}`, revision: row.latest_revision });
    ids.push(row.id);
  }
  await reindex(db, ids);
  await recountFacets(db);

  // approvals
  const wanted = approve ?? (seeded.some((s) => s.dir === 'command-guard') ? ['command-guard'] : []);
  const now = new Date().toISOString();
  for (const dir of wanted) {
    const s = seeded.find((x) => x.dir === dir);
    if (!s) throw new Error(`cannot approve ${dir}: it was not seeded`);
    if (s.isCode) {
      db.sqlite
        .prepare("INSERT OR REPLACE INTO exec_approvals (content_sha256, approved_by, approved_at, note) VALUES (?, 'fx-fixtures', ?, 'end-to-end fixture')")
        .run(s.contentSha256, now);
    }
  }
  for (const s of seeded) s.approved = !s.isCode || wanted.includes(s.dir);

  const summary = { ref, commit, publisher, seeded, skipped: skipped.map((s) => s.dir) };
  writeFileSync(join(state, 'seed.json'), `${JSON.stringify(summary, null, 2)}\n`);
  db.sqlite.close();
  return summary;
}

async function main() {
  const { values } = parseArgs({
    options: {
      'examples-repo': { type: 'string', default: '/Users/xggz/work/codeg-extensions' },
      ref: { type: 'string' },
      state: { type: 'string' },
      examples: { type: 'string' },
      approve: { type: 'string' },
      publisher: { type: 'string', default: 'spacering-net' },
      keep: { type: 'boolean', default: false },
    },
  });
  if (!values.ref || !values.state) {
    process.stderr.write('usage: seed.mjs --ref fixtures/cp-<n> --state <dir> [--examples-repo <path>] [--examples a,b] [--approve a,b] [--publisher spacering-net] [--keep]\n');
    process.exit(2);
  }
  const list = (text) => (text === undefined ? null : text.split(',').map((s) => s.trim()).filter(Boolean));
  try {
    const summary = await seed({
      examplesRepo: resolve(values['examples-repo']),
      ref: values.ref,
      state: resolve(values.state),
      examples: list(values.examples),
      approve: list(values.approve),
      publisher: values.publisher,
      keep: values.keep,
      log: (line) => process.stderr.write(`seed: ${line}\n`),
    });
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  } catch (err) {
    process.stderr.write(`seed: ${err.stack ?? err}\n`);
    process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
