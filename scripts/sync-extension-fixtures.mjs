#!/usr/bin/env node
// Copy Codeg's extension test data into tests/harness/fixtures/codeg-extension/, unchanged, and record
// where it came from in SOURCE.json. The tests of api/harness/extension.ts check every value in them, so
// Harness and Codeg compute the same tree hash, grant set and consent fingerprint and read the same
// install info.
//
//   node scripts/sync-extension-fixtures.mjs --from <codeg checkout> [--ref <tag or commit>]
//
// With --ref the files are read from that commit (git show), otherwise from the checkout as it is (and
// SOURCE.json says whether it had changes not committed). The files live in the checkout at
// src-tauri/crates/codeg-extension/schema/.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FILES = ['srn-fixtures.json', 'tree-hash-vectors.json', 'grants-vectors.json'];
const IN_REPO = 'src-tauri/crates/codeg-extension/schema';
const OUT = new URL('../tests/harness/fixtures/codeg-extension/', import.meta.url);

const args = process.argv.slice(2);
const option = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const from = option('--from');
const ref = option('--ref');
if (!from) {
  console.error('usage: node scripts/sync-extension-fixtures.mjs --from <codeg checkout> [--ref <tag or commit>]');
  process.exit(2);
}

const git = (...a) => execFileSync('git', ['-C', from, ...a], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
let commit = null;
let dirty = null;
try {
  commit = git('rev-parse', ref ?? 'HEAD').trim();
  dirty = ref ? false : git('status', '--porcelain', '--', IN_REPO).trim() !== '';
} catch {
  if (ref) throw new Error(`${from} is not a git checkout with ${ref}`);
}

mkdirSync(OUT, { recursive: true });
const files = {};
for (const name of FILES) {
  const text = ref ? git('show', `${commit}:${IN_REPO}/${name}`) : readFileSync(join(from, IN_REPO, name), 'utf8');
  JSON.parse(text);
  writeFileSync(new URL(name, OUT), text);
  files[name] = createHash('sha256').update(text).digest('hex');
}
const source = { from: join(from, IN_REPO), ref: ref ?? null, commit, dirty, copiedAt: new Date().toISOString(), files };
writeFileSync(new URL('SOURCE.json', OUT), `${JSON.stringify(source, null, 2)}\n`);
console.log(`copied ${FILES.length} files from ${source.from}${commit ? ` at ${commit}${dirty ? ' (with changes not committed)' : ''}` : ''}`);
