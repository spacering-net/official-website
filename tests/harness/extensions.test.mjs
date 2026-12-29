import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { unzipSync } from 'fflate';
import { fileURLToPath } from 'node:url';
import { facetCounts, getItem, hiddenKinds, kindsOn, listItems, listTags } from '../../api/harness/catalog.ts';
import {
  canonicalJson,
  codegTreeHash,
  consentSha256,
  contributionCounts,
  esNumber,
  extensionApprovals,
  extensionIdProblem,
  extensionInput,
  extensionLimitProblems,
  extensionPage,
  extensionRoots,
  extensionsConfig,
  grantSetOf,
  highImpactOf,
  isCodeExtension,
  KNOWN_CAPABILITIES,
  KNOWN_CONTRIBUTIONS,
  KNOWN_EVENTS,
  KNOWN_HOOKS,
  normalizeExtensionPackage,
  readExtension,
  TreeError,
  validateManifest,
} from '../../api/harness/extension.ts';
import { buildZip, sha256, treeHash } from '../../api/harness/files.ts';
import { readSerdeJson, SerdeJsonError } from '../../api/harness/serde-json.ts';
import { importRepo } from '../../api/harness/importers/github.ts';
import { EXTENSION_LIMITS, LIMITS, SERVED_EXTENSION_LIMITS } from '../../api/harness/limits.ts';
import { recountFacets } from '../../api/harness/search.ts';
import { MANIFEST_SCHEMA } from '../../api/harness/manifest-schema.ts';
import { normalizePackage } from '../../api/harness/package.ts';
import { harnessApi } from '../../api/harness/routes.ts';
import { saveVersions } from '../../api/harness/store.ts';
import { loadTags } from '../../api/harness/tags.ts';
import { entry, tarball, testEnv, versionInput } from './env.mjs';

// Codeg extensions (kind 'extension', api/harness/extension.ts; Codeg's plan, section 10.2): the
// migration, the import and its binding to the manifest id, the manifest check, the tree hash, grants
// and consent fingerprint against Codeg's own test data (fixtures/codeg-extension/), the approval, what
// /resolve, install info and /config say, and the detail page.

const enc = new TextEncoder();
const FIXTURES = new URL('./fixtures/codeg-extension/', import.meta.url);
const fixture = (name) => JSON.parse(readFileSync(new URL(name, FIXTURES), 'utf8'));
const SRN = fixture('srn-fixtures.json');
const SAMPLES = ['manifest-minimal.json', 'manifest-full.json', 'manifest-native.json', 'manifest-theme.json', 'manifest-phase2.json'].map((n) => [n, fixture(`samples/${n}`)]);
const pkg = (name) => SRN.packages.find((p) => p.name === name);
const filesOf = (p) => p.files.map((f) => ({ path: f.path, data: enc.encode(f.content), executable: false }));

const apiEnv = (flag = 'on') => ({ ...testEnv(), HARNESS_LIMIT: { limit: async () => ({ success: true }) }, HARNESS_PLUGINS: 'on', HARNESS_EXTENSIONS: flag });
const rows = (e, text, ...params) => e.HARNESS_DB.rows(text, ...params);
const sql = (e, text, ...params) => e.HARNESS_DB.sqlite.prepare(text).run(...params);
const manifest = (id, over = {}) => ({ format: 1, id, version: '1.0.0', codeg: '>=0.53.0', api: 1, title: { en: 'Board' }, ...over });
const ACME = { kind: 'github', handle: 'acme', name: 'acme', githubLogin: 'acme', githubId: 1 };
const REPO = { full_name: 'acme/linear', html_url: 'https://github.com/acme/linear', default_branch: 'main', stargazers_count: 3, archived: false, license: { spdx_id: 'MIT' }, owner: { id: 1, login: 'acme', type: 'User' } };

/** An extension's version, as the import makes it, from a package of srn-fixtures.json. */
async function fixtureInput(e, name) {
  const files = filesOf(pkg(name));
  const read = await readExtension('', files, ACME, null, EXTENSION_LIMITS);
  assert.deepEqual(read.problems, []);
  const input = await extensionInput(REPO, 'a'.repeat(40), '2026-12-01T00:00:00Z', read, files, {
    rules: [],
    hash: 'rules',
    tags: await loadTags(e.HARNESS_DB),
    repoLicense: 'MIT',
    publisher: ACME,
    key: `github:acme/linear:${name}`,
    db: e.HARNESS_DB,
  });
  assert.ok(input);
  return input;
}

/** A saved extension's item row. */
const itemOf = (e, id) => rows(e, 'SELECT * FROM items WHERE extension_id = ?', id)[0];
const installInfo = async (e, ref, revision = 1) => {
  const res = await harnessApi.request(`/items/${ref}/versions/${revision}`, {}, e);
  assert.equal(res.status, 200);
  return res.json();
};
const resolve = async (e, installed) => {
  const res = await harnessApi.request('/resolve', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ installed }) }, e);
  assert.equal(res.status, 200);
  return (await res.json()).items;
};
const config = async (e) => (await harnessApi.request('/config', {}, e)).json();

/** An extension version as the store takes it: a declarative one unless `grants` says otherwise. */
const extInput = (over = {}) => {
  const name = over.name ?? 'board';
  return versionInput({
    sourceKey: `github:someone/exts:${name}`,
    name,
    kind: 'extension',
    dedupeKey: null,
    metadata: { extension: { id: `someone.${name}`, version: '1.0.0', format: 1, api: 1, codeg: '>=0.53.0', title: { en: 'Board' }, description: null, contributes: {}, root: name } },
    extension: { id: `someone.${name}`, grants: '{"format":1}', consentSha256: 'd'.repeat(64) },
    ...over,
  });
};
const CODE_GRANTS = '{"execution":["runtime"],"format":1}';

// ---------------------------------------------------------------------------
// a repository on a fake GitHub (files: path → text, or { text, executable } or { link })

async function tgz(top, files) {
  const parts = Object.entries(files).map(([path, v]) =>
    typeof v === 'string' ? entry(`${top}/${path}`, v) : v.link !== undefined ? entry(`${top}/${path}`, '', '2', 0o777) : entry(`${top}/${path}`, v.text, '0', v.executable ? 0o755 : 0o644),
  );
  return new Uint8Array(await new Response(new Blob([tarball(parts)]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
}

function fakeGithub(t, name = 'acme/linear', { license = 'MIT' } = {}) {
  const [owner] = name.split('/');
  const commits = [];
  const byRef = (ref) => commits.find((c) => c.sha === ref) ?? (ref === 'main' ? commits[commits.length - 1] : undefined);
  const repo = {
    commit(files) {
      const sha = (commits.length + 1).toString(16).padStart(40, 'b');
      commits.push({ sha, files, date: `2026-12-0${Math.min(9, commits.length + 1)}T00:00:00Z` });
      return sha;
    },
  };
  t.mock.method(globalThis, 'fetch', async (url) => {
    const u = String(url);
    const api = `https://api.github.com/repos/${name}`;
    if (u === api) return Response.json({ full_name: name, html_url: `https://github.com/${name}`, default_branch: 'main', stargazers_count: 5, archived: false, license: license ? { spdx_id: license } : null, owner: { id: 7, login: owner, type: 'User' } });
    if (u.startsWith(`${api}/commits/`)) {
      const c = byRef(decodeURIComponent(u.slice(`${api}/commits/`.length)));
      return c ? Response.json({ sha: c.sha, commit: { committer: { date: c.date } } }) : new Response('', { status: 404 });
    }
    if (u.startsWith(`${api}/git/trees/`)) {
      const c = byRef(u.slice(`${api}/git/trees/`.length).split('?')[0]);
      const tree = Object.entries(c.files).map(([path, v]) => ({ path, type: 'blob', size: typeof v === 'string' ? v.length : (v.size ?? (v.text ?? '').length), mode: v.link !== undefined ? '120000' : '100644' }));
      return Response.json({ truncated: false, tree });
    }
    if (u === `${api}/releases/latest`) return new Response('', { status: 404 });
    if (u.startsWith(`${api}/tags`)) return Response.json([]);
    if (u.startsWith(`https://raw.githubusercontent.com/${name}/`)) return new Response('', { status: 404 });
    const codeload = `https://codeload.github.com/${name}/tar.gz/`;
    if (u.startsWith(codeload)) {
      const c = byRef(u.slice(codeload.length));
      return new Response(await tgz(`${name.replace('/', '-')}-${c.sha.slice(0, 7)}`, c.files));
    }
    throw new Error(`unexpected fetch ${u}`);
  });
  return repo;
}

/** The code extension of srn-fixtures.json, as a repository's files under `root`. */
const linear = (root = '', over = {}) => ({ ...Object.fromEntries(pkg('code-extension').files.map((f) => [root ? `${root}/${f.path}` : f.path, f.content])), ...over });
const run = (e, name = 'acme/linear') => importRepo(e, name, {}, null, true);
const rejected = (result, root = '.') => result.rejected.find((r) => r.path === `extension:${root}`)?.errors ?? [];

// ---------------------------------------------------------------------------
// the migration (db/harness/0009_extensions.sql)

test('the extensions migration keeps every item, version, file, tag, plugin member and release as it was', () => {
  const dir = new URL('../../db/harness/', import.meta.url);
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.sql') && f < '0009').sort()) db.exec(readFileSync(new URL(f, dir), 'utf8'));
  db.exec(`INSERT INTO publishers (id, handle, kind, name, created_at, updated_at) VALUES ('p', 'someone', 'github', 'someone', 'x', 'x')`);
  for (let n = 1; n <= 3; n++) {
    db.exec(`INSERT INTO items (id, publisher_id, name, kind, status, source, latest_version_id, latest_revision, created_at, updated_at, version_at)
             VALUES ('i${n}', 'p', 'n${n}', '${n === 3 ? 'plugin' : 'skill'}', 'public', 'github', 'v${n}b', 2, 'x', 'x', '2026-10-0${n}T00:00:00Z')`);
    for (const r of ['a', 'b']) {
      db.exec(`INSERT INTO item_versions (id, item_id, revision, content_sha256, metadata, permissions, checks, listing, created_at, committed_at)
               VALUES ('v${n}${r}', 'i${n}', ${r === 'a' ? 1 : 2}, 'c${n}${r}', '{}', '{}', '{}', '{}', '2026-11-01', '2026-11-0${n}')`);
      db.exec(`INSERT INTO version_files (version_id, path, sha256, size) VALUES ('v${n}${r}', 'SKILL.md', 's', 1)`);
    }
    db.exec(`INSERT INTO item_tags (item_id, tag_id) SELECT 'i${n}', id FROM tags LIMIT 1`);
    db.exec(`INSERT INTO item_search (rowid, name, keywords, title, summary, body) SELECT seq, name, '', '', '', '' FROM items WHERE id = 'i${n}'`);
  }
  db.exec(`INSERT INTO plugin_components (version_id, kind, name, path, tree_sha256) VALUES ('v3b', 'skill', 'n1', 'skills/n1', 't')`);
  db.exec(`INSERT INTO releases (item_id, version, tag, published_at) VALUES ('i3', '1.0.0', 'v1.0.0', '2026-11-01')`);
  db.exec(`INSERT INTO exec_approvals (content_sha256, approved_by, approved_at) VALUES ('c3b', 'someone', 'x')`);
  const snap = () => ({
    items: db.prepare('SELECT seq, id, publisher_id, name, kind, status, latest_version_id, latest_revision, version_at FROM items ORDER BY seq').all(),
    versions: db.prepare('SELECT id, item_id, revision, status, content_sha256, committed_at FROM item_versions ORDER BY id').all(),
    files: db.prepare('SELECT * FROM version_files ORDER BY version_id, path').all(),
    tags: db.prepare('SELECT * FROM item_tags ORDER BY item_id').all(),
    components: db.prepare('SELECT * FROM plugin_components ORDER BY version_id').all(),
    releases: db.prepare('SELECT * FROM releases ORDER BY item_id').all(),
    approvals: db.prepare('SELECT * FROM exec_approvals').all(),
  });
  const before = snap();
  db.exec('BEGIN');
  db.exec(readFileSync(new URL('0009_extensions.sql', dir), 'utf8'));
  db.exec('COMMIT');
  assert.deepEqual(snap(), before);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  // every row is of another kind than an extension: no binding, no grants
  assert.deepEqual(db.prepare('SELECT count(*) AS n FROM items WHERE extension_id IS NOT NULL').get().n, 0);
  assert.deepEqual(db.prepare('SELECT count(*) AS n FROM item_versions WHERE grants IS NOT NULL OR consent_sha256 IS NOT NULL').get().n, 0);
  // the search index still finds items by their seq, the references still hold, and advisories are new
  assert.deepEqual(db.prepare("SELECT i.id FROM item_search s JOIN items i ON i.seq = s.rowid WHERE item_search MATCH 'n2'").all().map((r) => r.id), ['i2']);
  assert.throws(() => db.exec("INSERT INTO releases (item_id, version) VALUES ('nobody', '1')"), /FOREIGN KEY/);
  assert.throws(() => db.exec("INSERT INTO plugin_components (version_id, kind, name, path, tree_sha256) VALUES ('nothing', 'skill', 'x', 'x', 't')"), /FOREIGN KEY/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM advisories').get().n, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name LIKE '%\\_new' ESCAPE '\\'").get().n, 0);
});

test('an extension item cannot be saved without its manifest id, and no other kind can have one', async () => {
  const e = apiEnv();
  const insert = (kind, extensionId) =>
    sql(
      e,
      `INSERT INTO items (id, publisher_id, name, kind, status, source, created_at, updated_at, version_at, extension_id)
       SELECT ?, id, ?, ?, 'public', 'github', 'x', 'x', 'x', ? FROM publishers LIMIT 1`,
      `id-${kind}-${extensionId}`,
      `n-${kind}-${extensionId ?? 'none'}`,
      kind,
      extensionId,
    );
  await saveVersions(e, [extInput()]);
  assert.equal(itemOf(e, 'someone.board').kind, 'extension');
  assert.throws(() => insert('extension', null), /CHECK/);
  assert.throws(() => insert('skill', 'someone.other'), /CHECK/);
  await saveVersions(e, [versionInput()]);
  assert.equal(rows(e, "SELECT extension_id FROM items WHERE kind = 'skill'")[0].extension_id, null);
  // the version keeps its grants and fingerprint, both or neither
  const [v] = rows(e, "SELECT grants, consent_sha256 FROM item_versions WHERE item_id = ?", itemOf(e, 'someone.board').id);
  assert.deepEqual({ ...v }, { grants: '{"format":1}', consent_sha256: 'd'.repeat(64) });
  assert.throws(() => sql(e, 'UPDATE item_versions SET consent_sha256 = NULL WHERE grants IS NOT NULL'), /CHECK/);
});

test('an extension id, once bound, cannot be changed or cleared', async () => {
  const e = apiEnv();
  await saveVersions(e, [extInput()]);
  const id = itemOf(e, 'someone.board').id;
  assert.throws(() => sql(e, "UPDATE items SET extension_id = 'someone.other' WHERE id = ?", id), /extension id is bound/);
  assert.throws(() => sql(e, 'UPDATE items SET extension_id = NULL WHERE id = ?', id), /extension id is bound/);
  sql(e, "UPDATE items SET extension_id = 'someone.board', status = 'listed' WHERE id = ?", id);
  // a new version saved for it leaves the binding as it is
  await saveVersions(e, [extInput({ contentSha256: 'c2', extension: { id: 'someone.board', grants: '{"format":1}', consentSha256: 'e'.repeat(64) } })]);
  assert.equal(itemOf(e, 'someone.board').latest_revision, 2);
});

test('two items cannot be bound to the same extension id', async () => {
  const e = apiEnv();
  await saveVersions(e, [extInput()]);
  const twin = extInput({ name: 'twin', sourceKey: 'github:someone/exts:twin', extension: { id: 'someone.board', grants: '{"format":1}', consentSha256: 'd'.repeat(64) } });
  await assert.rejects(saveVersions(e, [twin]), /UNIQUE/);
  assert.deepEqual(rows(e, "SELECT source_key FROM items WHERE kind = 'extension'").map((r) => r.source_key), ['github:someone/exts:board']);
});

// ---------------------------------------------------------------------------
// finding and importing (importers/github.ts, extension.ts readExtension, extensionInput)

test('every folder with codeg-extension.json at its root is found as an extension', async (t) => {
  const paths = new Set(['codeg-extension.json', 'ext/one/codeg-extension.json', 'ext/one/dist/index.js', 'ext/two/codeg-extension.json', 'ext/codeg-extension.json.bak', 'other/my-codeg-extension.json', 'skills/a/SKILL.md']);
  assert.deepEqual(extensionRoots(paths), ['', 'ext/one', 'ext/two']);

  const e = apiEnv();
  const gh = fakeGithub(t);
  gh.commit({
    LICENSE: 'MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy',
    'ext/one/codeg-extension.json': JSON.stringify(manifest('acme.one')),
    'ext/two/codeg-extension.json': JSON.stringify(manifest('acme.two', { title: { en: 'Two', 'zh-CN': '二' } })),
    // a folder that is both a skill and an extension is an extension
    'ext/two/SKILL.md': '---\nname: two\ndescription: A skill that is also an extension folder.\n---\n# Two\n',
  });
  const result = await run(e);
  assert.equal(result.extensions, 2);
  const items = rows(e, 'SELECT kind, extension_id, source_key, name, title_en, title_zh FROM items ORDER BY source_key');
  assert.deepEqual(
    items.map((i) => ({ ...i })),
    [
      { kind: 'extension', extension_id: 'acme.one', source_key: 'github:acme/linear:ext/one', name: 'one', title_en: 'Board', title_zh: null },
      { kind: 'extension', extension_id: 'acme.two', source_key: 'github:acme/linear:ext/two', name: 'two', title_en: 'Two', title_zh: '二' },
    ],
  );
});

test('an extension is imported hosted whole, with its grants, consent fingerprint and descriptor kept', async (t) => {
  const e = apiEnv();
  const gh = fakeGithub(t);
  gh.commit(linear());
  const result = await run(e);
  assert.deepEqual(rejected(result), []);
  const want = pkg('code-extension').installInfoExtension;
  const item = itemOf(e, 'acme.linear-board');
  assert.equal(item.kind, 'extension');
  assert.equal(item.name, 'linear-board');
  const [v] = rows(e, 'SELECT * FROM item_versions WHERE item_id = ?', item.id);
  assert.equal(v.hosted, 1);
  assert.ok(v.archive_sha256);
  assert.ok(e.HARNESS_FILES.objects.has(`archives/${v.archive_sha256}.zip`));
  assert.equal(v.file_count, want.size.files);
  assert.equal(v.files_size, want.size.bytes);
  assert.equal(v.content_sha256, want.contentSha256);
  assert.equal(v.grants, canonicalJson(want.grants));
  assert.equal(v.consent_sha256, want.consentSha256);
  assert.equal(v.version, '1.2.0');
  const { extension } = JSON.parse(v.metadata);
  assert.deepEqual(extension, {
    id: 'acme.linear-board',
    version: '1.2.0',
    format: 1,
    api: 1,
    codeg: '>=0.53.0',
    title: { en: 'Linear board', 'zh-CN': 'Linear 看板' },
    description: { en: 'Your Linear issues next to your agents.' },
    contributes: want.contributes,
    root: '',
  });
  const perms = JSON.parse(v.permissions).detected;
  assert.ok(perms.code.includes('MCP · linear · node mcp/server.js'));
  assert.deepEqual(perms.hooks, ['codeg · prompt.before']);
});

test('an extension whose license does not let us hand out copies is not imported', async (t) => {
  const e = apiEnv();
  const gh = fakeGithub(t, 'acme/linear', { license: null });
  gh.commit(linear());
  const result = await run(e);
  assert.equal(result.extensions, 0);
  assert.match(rejected(result).join('\n'), /not_hosted/);
  assert.equal(itemOf(e, 'acme.linear-board'), undefined);
});

test('an extension with a credential in it is not imported', async (t) => {
  const e = apiEnv();
  const gh = fakeGithub(t);
  gh.commit(linear('', { 'dist/config.js': `export const token = "ghp_${'A1b2C3d4E5'.repeat(4)}";\n` }));
  const result = await run(e);
  assert.match(rejected(result).join('\n'), /not_hosted/);
  assert.equal(rows(e, "SELECT count(*) AS n FROM items WHERE kind = 'extension'")[0].n, 0);
  assert.equal(e.HARNESS_FILES.objects.size, 0);
});

test('an extension id whose publisher is not the item publisher is refused', async (t) => {
  const e = apiEnv();
  const gh = fakeGithub(t, 'someone/linear');
  gh.commit(linear());
  const result = await run(e, 'someone/linear');
  assert.match(rejected(result).join('\n'), /id_publisher/);
  assert.equal(itemOf(e, 'acme.linear-board'), undefined);
  assert.equal(extensionIdProblem('acme.board', ACME, null), null);
  assert.equal(extensionIdProblem('other.board', ACME, null)?.code, 'id_publisher');
});

test("an id prefix the maintainers give a publisher is that publisher's alone (codeg.* is spacering-net's)", async (t) => {
  const manifest = JSON.parse(linear()['codeg-extension.json']);
  const codegId = linear('', { 'codeg-extension.json': JSON.stringify({ ...manifest, id: 'codeg.linear-board' }) });

  const e = apiEnv();
  fakeGithub(t, 'spacering-net/linear').commit(codegId);
  const result = await run(e, 'spacering-net/linear');
  assert.deepEqual(rejected(result), []);
  const item = itemOf(e, 'codeg.linear-board');
  assert.equal(item.name, 'linear-board');
  assert.equal(rows(e, 'SELECT handle FROM publishers WHERE id = ?', item.publisher_id)[0].handle, 'spacering-net');

  // a GitHub account named codeg cannot publish codeg.* ids
  const other = apiEnv();
  fakeGithub(t, 'codeg/linear').commit(codegId);
  const refused = await run(other, 'codeg/linear');
  assert.match(rejected(refused).join('\n'), /id_publisher/);
  assert.equal(itemOf(other, 'codeg.linear-board'), undefined);

  const SPACERING = { kind: 'github', handle: 'spacering-net', name: 'spacering-net', githubLogin: 'spacering-net', githubId: 2 };
  const CODEG = { kind: 'github', handle: 'codeg', name: 'codeg', githubLogin: 'codeg', githubId: 3 };
  assert.equal(extensionIdProblem('codeg.board', SPACERING, null), null);
  assert.equal(extensionIdProblem('spacering-net.board', SPACERING, null), null);
  assert.equal(extensionIdProblem('codeg.board', CODEG, null)?.code, 'id_publisher');
  assert.match(extensionIdProblem('codeg.board', CODEG, null).detail, /codeg\.\*, which is spacering-net's/);
  assert.equal(extensionIdProblem('codeg.board', ACME, null)?.code, 'id_publisher');
  // the table is not an object's keys: an id named after a property of every object is an id like any other
  assert.equal(extensionIdProblem('constructor.board', ACME, null)?.code, 'id_publisher');
  assert.equal(extensionIdProblem('constructor.board', { ...ACME, handle: 'constructor' }, null), null);
});

test('a domain publisher cannot bind an extension id', () => {
  const domain = { kind: 'domain', handle: 'acme.dev', name: 'acme.dev', domain: 'acme.dev' };
  assert.equal(extensionIdProblem('acme.board', domain, null)?.code, 'publisher_domain');
  assert.equal(extensionIdProblem('acme.board', { ...domain, handle: 'acme' }, null)?.code, 'publisher_domain');
  assert.match(extensionIdProblem('acme.board', domain, null).detail, /domain/);
});

test('a later import whose manifest names another id is refused and the item keeps its id', async (t) => {
  const e = apiEnv();
  const gh = fakeGithub(t);
  gh.commit({ LICENSE: 'MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy', 'ext/codeg-extension.json': JSON.stringify(manifest('acme.one')) });
  await run(e);
  const before = rows(e, "SELECT * FROM items WHERE kind = 'extension'")[0];
  gh.commit({ LICENSE: 'MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy', 'ext/codeg-extension.json': JSON.stringify(manifest('acme.renamed', { version: '1.1.0' })) });
  const result = await run(e);
  assert.match(rejected(result, 'ext').join('\n'), /id_changed/);
  const after = rows(e, 'SELECT * FROM items WHERE id = ?', before.id)[0];
  assert.equal(after.extension_id, 'acme.one');
  assert.equal(after.latest_revision, 1);
  // and is not retired for it: its last good revision stays
  assert.equal(after.status, before.status);
  assert.equal(itemOf(e, 'acme.renamed'), undefined);
});

test('a second item claiming a bound extension id is refused', async (t) => {
  const e = apiEnv();
  const gh = fakeGithub(t);
  const license = 'MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy';
  gh.commit({ LICENSE: license, 'ext/one/codeg-extension.json': JSON.stringify(manifest('acme.one')) });
  await run(e);
  gh.commit({ LICENSE: license, 'ext/one/codeg-extension.json': JSON.stringify(manifest('acme.one')), 'ext/copy/codeg-extension.json': JSON.stringify(manifest('acme.one', { version: '2.0.0' })) });
  const result = await run(e);
  assert.match(rejected(result, 'ext/copy').join('\n'), /id_taken/);
  assert.deepEqual(rows(e, "SELECT source_key FROM items WHERE kind = 'extension'").map((r) => r.source_key), ['github:acme/linear:ext/one']);
});

test('a re-import with the same tree hash makes no new revision', async (t) => {
  const e = apiEnv();
  const gh = fakeGithub(t);
  gh.commit(linear('ext'));
  await run(e);
  await run(e);
  // a commit that changes nothing in its folder
  gh.commit(linear('ext', { 'NOTES.md': 'elsewhere\n' }));
  await run(e);
  const item = itemOf(e, 'acme.linear-board');
  assert.equal(item.latest_revision, 1);
  assert.equal(rows(e, 'SELECT count(*) AS n FROM item_versions WHERE item_id = ?', item.id)[0].n, 1);
});

test('a package with a symbolic link is refused', async (t) => {
  const e = apiEnv();
  const gh = fakeGithub(t);
  gh.commit(linear('', { 'dist/link.js': { link: 'index.js' } }));
  const result = await run(e);
  assert.match(rejected(result).join('\n'), /link/);
  assert.equal(itemOf(e, 'acme.linear-board'), undefined);
  // Codeg itself would take this link (it stays inside): Harness keeps none
  const n = normalizeExtensionPackage([{ path: 'codeg-extension.json', data: enc.encode('{}'), type: 'file' }, { path: 'a', data: new Uint8Array(), type: 'symlink' }], EXTENSION_LIMITS);
  assert.deepEqual(n.problems.map((p) => p.code), ['link']);
});

// ---------------------------------------------------------------------------
// the manifest check (extension.ts validateManifest)

/** A sample changed by `change`, which edits a deep copy. */
const variant = (sample, change) => {
  const m = structuredClone(fixture(`samples/${sample}`));
  change(m);
  return m;
};
const codesOf = (m) => validateManifest(m).problems.map((p) => p.code);

test('every manifest Codeg takes is taken, every one it refuses is refused', () => {
  // the schema the check uses is Codeg's, as copied
  assert.deepEqual(MANIFEST_SCHEMA, fixture('manifest.schema.json'));
  for (const [name, m] of SAMPLES) assert.deepEqual(validateManifest(m).problems, [], name);
  for (const c of fixture('grants-vectors.json').cases) assert.deepEqual(validateManifest(c.manifest).problems, [], c.name);
  for (const p of SRN.packages) assert.deepEqual(validateManifest(JSON.parse(p.files.find((f) => f.path === 'codeg-extension.json').content)).problems, [], p.name);

  const refused = [
    // the schema's shape (validate.rs: malformed)
    ['manifest_invalid', variant('manifest-minimal.json', (m) => (m.id = 'Acme.hello'))],
    ['manifest_invalid', variant('manifest-minimal.json', (m) => delete m.title)],
    ['manifest_invalid', variant('manifest-minimal.json', (m) => (m.extra = true))],
    ['manifest_invalid', variant('manifest-minimal.json', (m) => (m.title = {}))],
    // what the typed parsing refuses beyond it
    ['manifest_invalid', variant('manifest-minimal.json', (m) => (m.version = '1.0'))],
    ['manifest_invalid', variant('manifest-minimal.json', (m) => (m.codeg = 'soon'))],
    ['manifest_invalid', variant('manifest-minimal.json', (m) => (m.id = 'con.hello'))],
    ['manifest_invalid', variant('manifest-minimal.json', (m) => (m.format = 0))],
    ['manifest_invalid', variant('manifest-minimal.json', (m) => (m.icon = 'media/icon.bmp'))],
    ['manifest_invalid', variant('manifest-minimal.json', (m) => (m.title = { en: 'A', EN: 'B' }))],
    ['manifest_invalid', variant('manifest-full.json', (m) => (m.runtime.main = 'dist/../index.js'))],
    ['manifest_invalid', variant('manifest-full.json', (m) => (m.runtime.binary = { 'linux-x86_64': 'bin/ext' }))],
    ['manifest_invalid', variant('manifest-full.json', (m) => delete m.runtime.main)],
    ['manifest_invalid', variant('manifest-full.json', (m) => (m.contributes.commands[0].keybinding = 'Shift+L'))],
    ['manifest_invalid', variant('manifest-theme.json', (m) => (m.contributes.themes[0].light.primary = 'red'))],
    ['manifest_invalid', variant('manifest-theme.json', (m) => (m.contributes.themes[0].light.radius = '1em'))],
    // validate.rs's rules
    ['requires_runtime', variant('manifest-full.json', (m) => delete m.runtime)],
    ['missing_capability', variant('manifest-full.json', (m) => (m.capabilities = m.capabilities.filter((c) => c !== 'hooks:prompt')))],
    ['missing_capability', variant('manifest-full.json', (m) => (m.capabilities = m.capabilities.filter((c) => c !== 'events:turn')))],
    ['duplicate_id', variant('manifest-full.json', (m) => m.contributes.commands.push({ ...m.contributes.commands[0] }))],
    ['duplicate_id', variant('manifest-full.json', (m) => m.contributes.events.push('turn.completed'))],
    ['no_placements', variant('manifest-full.json', (m) => (m.contributes.panels[1].placements = []))],
    ['duplicate_placement', variant('manifest-full.json', (m) => (m.contributes.panels[1].placements = ['page', 'page']))],
    ['nav_without_page', variant('manifest-full.json', (m) => (m.contributes.panels[0].placements = ['workspace']))],
    ['multiple_nav_panels', variant('manifest-full.json', (m) => (m.contributes.panels[1].nav = {}))],
    ['keep_pages_alive_without_page', variant('manifest-minimal.json', (m) => (m.keepPagesAlive = true))],
    ['manifest_invalid', variant('manifest-theme.json', (m) => (m.contributes.themes[0].decor = { art: { snow: '../snow.json' } }))],
    ['too_many_panel_actions', variant('manifest-full.json', (m) => m.contributes.panels[1].actions.push(...['a', 'b'].map((id) => ({ id, title: { en: id }, icon: 'circle' }))))],
    ['duplicate_panel_action', variant('manifest-full.json', (m) => (m.contributes.panels[1].actions[1].id = 'refresh'))],
    ['panel_actions_without_page', variant('manifest-full.json', (m) => (m.contributes.panels[1].placements = ['workspace']))],
    ['panel_action_without_command', variant('manifest-full.json', (m) => (m.contributes.panels[0].actions = [{ id: 'reload', title: { en: 'Reload' }, icon: 'refresh-cw' }]))],
    ['unknown_reference', variant('manifest-full.json', (m) => (m.contributes.panels[1].actions[1].command = 'nope'))],
    ['manifest_invalid', variant('manifest-full.json', (m) => (m.contributes.panels[1].actions[0].title = 'Refresh'))],
    ['manifest_invalid', variant('manifest-full.json', (m) => (m.contributes.panels[1].actions[0].title = { en: 'A', EN: 'B' }))],
    ['frame_entry_invalid', variant('manifest-full.json', (m) => (m.contributes.panels[1].entry = 'chart.html'))],
    ['declarative_entry_not_json', variant('manifest-full.json', (m) => (m.contributes.panels[0].entry = 'panels/board.yaml'))],
    ['hook_timeout_out_of_range', variant('manifest-full.json', (m) => (m.contributes.hooks[1].timeoutMs = 20000))],
    ['hook_timeout_out_of_range', variant('manifest-full.json', (m) => (m.contributes.hooks[1].timeoutMs = 0))],
    ['too_many_status_bar_items', variant('manifest-full.json', (m) => (m.contributes.statusBar = ['a', 'b', 'c', 'd'].map((id) => ({ id }))))],
    ['unknown_reference', variant('manifest-full.json', (m) => (m.contributes.statusBar[0].popover = 'nope'))],
    ['settings_version_not_positive', variant('manifest-full.json', (m) => (m.contributes.settings.version = 0))],
    ['invalid_setting_field', variant('manifest-full.json', (m) => (m.contributes.settings.fields[0].default = 'x'))],
    ['invalid_setting_field', variant('manifest-full.json', (m) => (m.contributes.settings.fields[1].default = 'c'))],
    ['invalid_setting_field', variant('manifest-full.json', (m) => (m.contributes.settings.fields[2].min = 200))],
    ['invalid_setting_field', variant('manifest-full.json', (m) => (m.contributes.settings.fields[2].key = '__proto__'))],
    ['invalid_setting_field', variant('manifest-full.json', (m) => (m.contributes.settings.fields[2].key = '__TAURI_TO_IPC_KEY__'))],
    ['tool_schema_not_object', variant('manifest-full.json', (m) => (m.contributes.tools[0].input = { type: 'string' }))],
    ['invalid_mcp_server', variant('manifest-full.json', (m) => (m.contributes.mcp[0].env = { LINEAR_TOKEN: '${setting:nope}' }))],
    ['invalid_mcp_server', variant('manifest-full.json', (m) => (m.contributes.mcp[0].agents = []))],
    ['invalid_agent', variant('manifest-full.json', (m) => (m.contributes.agents[0].distribution.npx.package = '@acme/linear-helper-acp'))],
    ['invalid_agent', variant('manifest-full.json', (m) => (m.contributes.agents[0].id = 'a'.repeat(50)))],
    ['invalid_agent', variant('manifest-native.json', (m) => (m.contributes.agents[1].distribution.binary['linux-x86_64'].sha256 = 'abc'))],
    ['invalid_agent', variant('manifest-native.json', (m) => (m.contributes.agents[2].distribution.bundled.binary = { 'linux-x86_64': 'bin/agent' }))],
    ['empty_theme', variant('manifest-theme.json', (m) => (m.contributes.themes[0] = { id: 'dusk', title: { en: 'Dusk' } }))],
    ['invalid_cron', variant('manifest-full.json', (m) => delete m.contributes.automationTemplates[0].cron)],
    ['invalid_recommendation', variant('manifest-full.json', (m) => (m.recommends = [{ ref: 'not a ref' }]))],
    // the phase-two mount points (validate.rs check_mounts and the rest of their rules)
    ['manifest_invalid', variant('manifest-phase2.json', (m) => (m.contributes.slashCommands[0].title = { en: 'A', EN: 'B' }))],
    ['manifest_invalid', variant('manifest-phase2.json', (m) => (m.contributes.slashCommands[0].description = { 'zh-CN': 'A', zh_cn: 'B' }))],
    ['manifest_invalid', variant('manifest-phase2.json', (m) => (m.contributes.attachmentSources[0].placeholder = { en: 'A', EN: 'B' }))],
    ['manifest_invalid', variant('manifest-phase2.json', (m) => (m.contributes.composerActions[0].menu[0].title = { en: 'A', EN: 'B' }))],
    ['manifest_invalid', variant('manifest-phase2.json', (m) => (m.contributes.newWorkspaceItems[0].description = { en: 'A', EN: 'B' }))],
    ['manifest_invalid', variant('manifest-phase2.json', (m) => (m.contributes.usageSources[0].title = { en: 'A', EN: 'B' }))],
    ['manifest_invalid', variant('manifest-phase2.json', (m) => (m.contributes.attachmentSources[0].icon = 'media/issues.bmp'))],
    ['manifest_invalid', variant('manifest-phase2.json', (m) => (m.contributes.sidebarViews[0].icon = 'Ticket'))],
    ['manifest_invalid', variant('manifest-phase2.json', (m) => (m.contributes.usageSources[0].icon = 'media/../acme.svg'))],
    ['manifest_invalid', variant('manifest-phase2.json', (m) => (m.contributes.timelineItems[0].spec = 'timeline/../report.json'))],
    ['manifest_invalid', variant('manifest-phase2.json', (m) => (m.contributes.sessionActions[0].action.url = 'https://acme.dev'))],
    ['manifest_invalid', variant('manifest-phase2.json', (m) => (m.contributes.toolRenderers[0].phases = ['later']))],
    ['requires_runtime', variant('manifest-phase2.json', (m) => delete m.runtime)],
    ['missing_capability', variant('manifest-phase2.json', (m) => (m.capabilities = ['events:workspace', 'hooks:workspace']))],
    ['duplicate_id', variant('manifest-phase2.json', (m) => (m.contributes.timelineItems[1].id = 'test-report'))],
    ['duplicate_id', variant('manifest-phase2.json', (m) => (m.contributes.slashCommands[1].name = 'issue'))],
    ['duplicate_id', variant('manifest-phase2.json', (m) => (m.contributes.composerActions[0].menu[1].id = 'bug'))],
    ['duplicate_id', variant('manifest-phase2.json', (m) => m.contributes.sessionActions.push({ ...m.contributes.sessionActions[0] }))],
    ['no_placements', variant('manifest-phase2.json', (m) => delete m.contributes.fileViewers)],
    ['hook_cannot_deny', variant('manifest-phase2.json', (m) => (m.contributes.hooks[2].onError = 'deny'))],
    ['too_many_contributions', variant('manifest-phase2.json', (m) => m.contributes.workspaceBadges.push({ id: 'second', title: { en: 'Second' } }))],
    ['too_many_contributions', variant('manifest-phase2.json', (m) => (m.contributes.sidebarViews = ['a', 'b', 'c'].map((id) => ({ id, title: { en: id }, panel: 'issues' }))))],
    ['invalid_mount', variant('manifest-phase2.json', (m) => (m.contributes.sessionActions[0].action = {}))],
    ['invalid_mount', variant('manifest-phase2.json', (m) => (m.contributes.sessionActions[0].action.panel = 'issues'))],
    ['invalid_mount', variant('manifest-phase2.json', (m) => (m.contributes.workspaceActions[0].action = { insertText: 'x' }))],
    ['invalid_mount', variant('manifest-phase2.json', (m) => (m.contributes.composerActions[0].action = { insertText: 'x' }))],
    ['invalid_mount', variant('manifest-phase2.json', (m) => (m.contributes.composerActions[0].menu = []))],
    ['invalid_mount', variant('manifest-phase2.json', (m) => (m.contributes.composerActions[0].menu = Array.from({ length: 17 }, (_, i) => ({ id: `t${i}`, title: { en: 'T' }, action: { insertText: 'T' } }))))],
    ['invalid_mount', variant('manifest-phase2.json', (m) => (m.contributes.timelineItems[0].panel = 'report'))],
    ['invalid_mount', variant('manifest-phase2.json', (m) => delete m.contributes.timelineItems[0].spec)],
    ['invalid_mount', variant('manifest-phase2.json', (m) => (m.contributes.timelineItems[0].spec = 'timeline/test-report.yaml'))],
    ['invalid_mount', variant('manifest-phase2.json', (m) => (m.contributes.toolRenderers[0] = { id: 'jira' }))],
    ['invalid_mount', variant('manifest-phase2.json', (m) => (m.contributes.toolRenderers[0].tools = Array.from({ length: 16 }, (_, i) => `t${i}`)))],
    ['invalid_mount', variant('manifest-phase2.json', (m) => (m.contributes.slashCommands[0].name = 'Issue'))],
    ['invalid_mount', variant('manifest-phase2.json', (m) => (m.contributes.slashCommands[0].name = '-issue'))],
    ['invalid_mount', variant('manifest-phase2.json', (m) => (m.contributes.slashCommands[0].name = 'i'.repeat(33)))],
    ['invalid_mount', variant('manifest-phase2.json', (m) => (m.contributes.fileViewers[0].patterns = []))],
    ['invalid_mount', variant('manifest-phase2.json', (m) => (m.contributes.fileViewers[0].patterns = ['']))],
    ['invalid_mount', variant('manifest-phase2.json', (m) => (m.contributes.fileViewers[0].patterns = ['é'.repeat(129)]))],
    ['invalid_mount', variant('manifest-phase2.json', (m) => (m.contributes.fileViewers[0].patterns = Array.from({ length: 17 }, (_, i) => `*.x${i}`)))],
    ['unknown_reference', variant('manifest-phase2.json', (m) => (m.contributes.sessionActions[0].action.command = 'nope'))],
    ['unknown_reference', variant('manifest-phase2.json', (m) => (m.contributes.composerActions[0].menu[1].action.panel = 'nope'))],
    ['unknown_reference', variant('manifest-phase2.json', (m) => (m.contributes.workspaceActions[0].action.panel = 'nope'))],
    ['unknown_reference', variant('manifest-phase2.json', (m) => (m.contributes.timelineItems[1].panel = 'nope'))],
    ['unknown_reference', variant('manifest-phase2.json', (m) => (m.contributes.fileViewers[0].panel = 'nope'))],
    ['unknown_reference', variant('manifest-phase2.json', (m) => (m.contributes.sidebarViews[0].panel = 'nope'))],
    ['panel_not_frame', variant('manifest-phase2.json', (m) => (m.contributes.timelineItems[1].panel = 'issues'))],
    ['panel_not_frame', variant('manifest-phase2.json', (m) => (m.contributes.fileViewers[0].panel = 'issues'))],
    ['panel_not_placeable', variant('manifest-phase2.json', (m) => (m.contributes.workspaceActions[0].action.panel = 'report'))],
    ['panel_not_placeable', variant('manifest-phase2.json', (m) => (m.contributes.composerActions[0].menu[1].action.panel = 'csv'))],
  ];
  for (const [code, m] of refused) {
    const got = validateManifest(m);
    assert.equal(got.manifest, null, code);
    assert.ok(got.problems.some((p) => p.code === code), `${code}: ${JSON.stringify(got.problems)}`);
  }
  // an archive's `url` is Codeg's other name for `archive`
  const url = variant('manifest-native.json', (m) => {
    const a = m.contributes.agents[1].distribution.binary['linux-x86_64'];
    a.url = a.archive;
    delete a.archive;
  });
  assert.deepEqual(validateManifest(url).problems, []);
  assert.deepEqual(grantSetOf(validateManifest(url).manifest), grantSetOf(fixture('samples/manifest-native.json')));
  // a `CODEG_` environment variable is a name like any other (Codeg lets extensions set them)
  assert.deepEqual(codesOf(variant('manifest-full.json', (m) => (m.contributes.mcp[0].env = { CODEG_TOKEN: 'x' }))), []);
  // `keepPagesAlive` (API 1.6) needs a panel shown as a page, and is no permission the user gives
  const kept = (keep) => variant('manifest-full.json', (m) => (m.keepPagesAlive = keep));
  assert.deepEqual(codesOf(kept(true)), []);
  assert.deepEqual(codesOf(variant('manifest-minimal.json', (m) => (m.keepPagesAlive = false))), []);
  assert.deepEqual(grantSetOf(validateManifest(kept(true)).manifest), grantSetOf(validateManifest(kept(false)).manifest));
  // a status bar item's popover (API 1.5) shows a panel of its own: that panel needs no placement, and null is no popover
  const popover = (change) => validateManifest(variant('manifest-full.json', (m) => {
    m.contributes.panels[1].placements = [];
    delete m.contributes.panels[1].actions;
    m.contributes.statusBar[0].popover = 'chart';
    change(m);
  })).problems.map((p) => [p.code, p.path]);
  assert.deepEqual(popover(() => {}), []);
  assert.deepEqual(popover((m) => (m.contributes.statusBar[0].popover = null)), [['no_placements', '/contributes/panels/1/placements']]);
  assert.deepEqual(popover((m) => (m.contributes.statusBar[0].popover = 'nope')), [
    ['no_placements', '/contributes/panels/1/placements'],
    ['unknown_reference', '/contributes/statusBar/0/popover'],
  ]);
});

test('the phase-two mount points are taken as Codeg takes them', () => {
  const ok = (name, change) => assert.deepEqual(validateManifest(variant('manifest-phase2.json', change)).problems, [], name);
  // a panel only a sidebar view, a file viewer or a timeline item shows needs no placement, and a sidebar view's need not be a frame
  ok('sidebar view of a declarative panel without placements', (m) => {
    m.contributes.panels[2].placements = [];
    m.contributes.workspaceActions[0].action = { command: 'open-report' };
    m.contributes.composerActions[0].menu.pop();
  });
  // null is no target
  ok('a null target', (m) => (m.contributes.sessionActions[0].action = { command: 'open-report', panel: null, insertText: null }));
  ok('a composer action without a menu', (m) => (m.contributes.composerActions[0] = { id: 'bug', title: { en: 'Bug' }, menu: [], action: { insertText: 'Bug: ' } }));
  ok('a null spec', (m) => (m.contributes.timelineItems[1].spec = null));
  ok('the limits', (m) => {
    m.contributes.toolRenderers[0].tools = Array.from({ length: 15 }, (_, i) => `t${i}`);
    m.contributes.slashCommands[0].name = `9${'a'.repeat(30)}-`;
    m.contributes.fileViewers[0].patterns = Array.from({ length: 16 }, () => 'é'.repeat(128));
    m.contributes.timelineItems[0].spec = 'timeline/report.JSON';
  });
  // only conversation.create.before cannot deny
  ok('a workspace hook that denies', (m) => (m.contributes.hooks[0].onError = 'deny'));
  // the declarative mount points need no runtime; the ones the process answers do
  const declarative = variant('manifest-phase2.json', (m) => {
    delete m.runtime;
    m.capabilities = [];
    const c = m.contributes;
    m.contributes = { panels: [c.panels[2]], composerActions: c.composerActions, workspaceActions: c.workspaceActions, sidebarViews: c.sidebarViews };
  });
  assert.deepEqual(validateManifest(declarative).problems, []);
  assert.deepEqual(grantSetOf(validateManifest(declarative).manifest), { format: 1 });
  const needs = ['timelineItems', 'toolRenderers', 'slashCommands', 'attachmentSources', 'workspaceBadges', 'newWorkspaceItems', 'usageSources'];
  const all = variant('manifest-phase2.json', (m) => {
    delete m.runtime;
    m.contributes = Object.fromEntries(Object.entries(m.contributes).filter(([k]) => needs.includes(k) || k === 'panels'));
  });
  assert.deepEqual(
    validateManifest(all).problems.filter((p) => p.code === 'requires_runtime').map((p) => p.path),
    needs.map((k) => `/contributes/${k}`),
  );
  // where each rule points
  const at = (change) => validateManifest(variant('manifest-phase2.json', change)).problems.map((p) => [p.code, p.path]);
  assert.deepEqual(at((m) => (m.contributes.sessionActions[0].action = { insertText: 'x', command: 'open-report' })), [
    ['invalid_mount', '/contributes/sessionActions/0/action'],
    ['invalid_mount', '/contributes/sessionActions/0/action/insertText'],
  ]);
  assert.deepEqual(at((m) => (m.contributes.composerActions[0].menu[0].id = 'report')), [['duplicate_id', '/contributes/composerActions/0/menu/1/id']]);
  assert.deepEqual(at((m) => (m.contributes.slashCommands[1].name = 'issue')), [['duplicate_id', '/contributes/slashCommands/1/name']]);
  // a panel only an action opens is no mounted panel: it needs a placement of its own
  assert.deepEqual(at((m) => (m.contributes.panels[2].placements = [])), [
    ['panel_not_placeable', '/contributes/composerActions/0/menu/1/action/panel'],
    ['panel_not_placeable', '/contributes/workspaceActions/0/action/panel'],
  ]);
  assert.deepEqual(
    at((m) => {
      m.contributes.panels[2].placements = [];
      m.contributes.sidebarViews = [];
    }).map(([code]) => code),
    ['no_placements', 'panel_not_placeable', 'panel_not_placeable'],
  );
  const counts = (m) => validateManifest(m).problems.filter((p) => p.code === 'invalid_mount').map((p) => p.detail.split(': ')[1]);
  assert.deepEqual(counts(variant('manifest-phase2.json', (m) => (m.contributes.composerActions[0].action = { panel: 'issues' }))), ['actionOrMenu']);
  assert.deepEqual(counts(variant('manifest-phase2.json', (m) => (m.contributes.timelineItems[0].panel = 'report'))), ['rendererTargets']);
  assert.deepEqual(counts(variant('manifest-phase2.json', (m) => (m.contributes.toolRenderers[0] = { id: 'jira', tools: [], kinds: [] }))), ['noToolMatch']);
});

test("the phase-two mount points' files are checked, and counted in the install info as Codeg counts them", async () => {
  const m = fixture('samples/manifest-phase2.json');
  m.contributes.attachmentSources[0].icon = 'media/issues.svg';
  const files = [
    { path: 'codeg-extension.json', data: enc.encode(JSON.stringify(m)), executable: false },
    { path: 'dist/index.js', data: enc.encode('x'), executable: false },
    { path: 'ui/report.html', data: enc.encode('x'), executable: false },
    { path: 'ui/csv.html', data: enc.encode('x'), executable: false },
    { path: 'panels/issues.json', data: enc.encode('{}'), executable: false },
    { path: 'timeline/test-report.json/x', data: enc.encode('{}'), executable: false },
  ];
  const read = await readExtension('', files, ACME, null, EXTENSION_LIMITS);
  assert.deepEqual(read.problems.map((p) => [p.code, p.path]), [
    ['not_a_file', '/contributes/timelineItems/0/spec'],
    ['file_missing', '/contributes/attachmentSources/0/icon'],
  ]);
  files[5].path = 'timeline/test-report.json';
  files.push({ path: 'media/issues.svg', data: enc.encode('<svg/>'), executable: false });
  const good = await readExtension('', files, ACME, null, EXTENSION_LIMITS);
  assert.deepEqual(good.problems, []);
  assert.deepEqual(good.descriptor.contributes, {
    ...{ settings: 0, tools: 0, commands: 1, panels: 3, statusBar: 0, hooks: 3, events: 6, mcp: 0, agents: 0, themes: 0, terminalThemes: 0, quickMessages: 0, automationTemplates: 0 },
    ...{ timelineItems: 2, toolRenderers: 1, slashCommands: 2, attachmentSources: 1, composerActions: 1, sessionActions: 1, workspaceActions: 1, workspaceBadges: 1, fileViewers: 1, sidebarViews: 1, newWorkspaceItems: 1, usageSources: 1 },
  });
  // a phase-one manifest's counts have only the phase-one kinds (Codeg leaves a phase-two count of 0 out)
  for (const p of SRN.packages) assert.deepEqual(contributionCounts(JSON.parse(p.files.find((f) => f.path === 'codeg-extension.json').content)), p.installInfoExtension.contributes, p.name);
  // the mount points add no grant: the same grant set as without them
  const without = structuredClone(m);
  for (const k of ['timelineItems', 'toolRenderers', 'slashCommands', 'attachmentSources', 'composerActions', 'sessionActions', 'workspaceActions', 'workspaceBadges', 'fileViewers', 'sidebarViews', 'newWorkspaceItems', 'usageSources']) delete without.contributes[k];
  assert.deepEqual(grantSetOf(m), grantSetOf(without));
});

test('the workspace hooks and events need the workspace capabilities, as in Codeg', () => {
  const withHook = (event, capabilities) =>
    variant('manifest-full.json', (m) => {
      m.contributes.hooks = [{ event }];
      m.contributes.events = [];
      m.capabilities = capabilities;
    });
  const withEvent = (event, capabilities) =>
    variant('manifest-full.json', (m) => {
      m.contributes.hooks = [];
      m.contributes.events = [event];
      m.capabilities = capabilities;
    });
  for (const event of ['worktree.create.before', 'workspace.open.before', 'conversation.create.before']) {
    assert.deepEqual(codesOf(withHook(event, ['hooks:workspace'])), [], event);
    assert.deepEqual(codesOf(withHook(event, ['hooks:prompt'])), ['missing_capability'], event);
  }
  for (const event of ['workspace.opened', 'workspace.closed', 'workspace.archived', 'worktree.created', 'worktree.archived', 'conversation.created']) {
    assert.deepEqual(codesOf(withEvent(event, ['events:workspace'])), [], event);
  }
  assert.deepEqual(codesOf(withEvent('conversation.created', ['events:conversation'])), ['missing_capability']);
  assert.deepEqual(codesOf(withEvent('conversation.changed', ['events:conversation'])), []);
});

test('an unknown format, api, capability, hook, event or contribution is refused', () => {
  assert.ok(KNOWN_CAPABILITIES.has('hooks:prompt') && KNOWN_HOOKS.has('prompt.before') && KNOWN_EVENTS.has('turn.completed') && KNOWN_CONTRIBUTIONS.has('panels'));
  const unknown = [
    ['format_unknown', variant('manifest-minimal.json', (m) => (m.format = 2))],
    ['api_unknown', variant('manifest-minimal.json', (m) => (m.api = 2))],
    ['capability_unknown', variant('manifest-full.json', (m) => m.capabilities.push('files:write'))],
    ['hook_unknown', variant('manifest-full.json', (m) => (m.contributes.hooks[0].event = 'build.run.before'))],
    ['event_unknown', variant('manifest-full.json', (m) => m.contributes.events.push('build.finished'))],
    ['contribution_unknown', variant('manifest-full.json', (m) => (m.contributes.widgets = []))],
    ['platform_unknown', variant('manifest-native.json', (m) => (m.runtime.binary['freebsd-x86_64'] = 'bin/ext'))],
  ];
  for (const [code, m] of unknown) {
    const { manifest: got, problems } = validateManifest(m);
    assert.equal(got, null, code);
    // what needs a newer Codeg is all that is told
    assert.deepEqual([...new Set(problems.map((p) => p.code))], [code]);
    assert.match(problems[0].detail, /newer Codeg/);
  }
  // a newer format wins over everything else that is wrong
  assert.deepEqual(codesOf({ format: 2 }), ['format_unknown']);
});

// ---------------------------------------------------------------------------
// limits (limits.ts EXTENSION_LIMITS, extension.ts normalizeExtensionPackage, extensionLimitProblems)

test('an extension package is held to the extension limits, not the general ones', () => {
  const many = Array.from({ length: LIMITS.files + 100 }, (_, i) => ({ path: `files/f${i}.txt`, data: enc.encode(`${i}\n`), type: 'file' }));
  const big = { path: 'bin/blob.bin', data: new Uint8Array(LIMITS.fileBytes + 1), type: 'file' };
  const deep = { path: `${Array.from({ length: LIMITS.depth + 2 }, (_, i) => `d${i}`).join('/')}/f.txt`, data: enc.encode('x'), type: 'file' };
  const input = [{ path: 'codeg-extension.json', data: enc.encode(JSON.stringify(manifest('acme.big'))), type: 'file' }, ...many, big, deep];
  // the general limits would refuse it
  assert.ok(normalizePackage(input, { stripWrapper: false }).errors.some((e) => e.code === 'too_many_files'));
  assert.deepEqual(normalizeExtensionPackage(input, EXTENSION_LIMITS).problems, []);
  // as the import holds it, too (what /config gives Codeg)
  assert.deepEqual(normalizeExtensionPackage(input, SERVED_EXTENSION_LIMITS).problems, []);
  // the extension limits are Codeg's defaults
  assert.deepEqual({ ...EXTENSION_LIMITS }, SRN.defaultLimits);
  const small = { packageBytes: 100, runtimeBytes: 10, files: 3, panelSpecBytes: 10 };
  assert.deepEqual(normalizeExtensionPackage(input, small).problems.map((p) => p.code), ['too_large', 'too_many_files']);
});

test('a runtime binary or panel spec over its limit is refused', () => {
  const limits = { ...EXTENSION_LIMITS, runtimeBytes: 10, panelSpecBytes: 10 };
  const native = fixture('samples/manifest-native.json');
  const files = [
    { path: 'codeg-extension.json', data: enc.encode('{}'), executable: false },
    { path: 'bin/linux-x86_64/ext', data: new Uint8Array(11), executable: true },
    { path: 'bin/darwin-aarch64/ext', data: new Uint8Array(10), executable: true },
  ];
  assert.deepEqual(extensionLimitProblems(files, native, limits).map((p) => [p.code, p.path]), [['runtime_too_large', '/runtime/binary/linux-x86_64']]);
  const full = fixture('samples/manifest-full.json');
  const panels = [
    { path: 'panels/board.json', data: new Uint8Array(11), executable: false },
    // a frame panel's entry is not a spec
    { path: 'ui/chart.html', data: new Uint8Array(100), executable: false },
  ];
  assert.deepEqual(extensionLimitProblems(panels, full, limits).map((p) => [p.code, p.path]), [['panel_too_large', '/contributes/panels/0/entry']]);
  assert.deepEqual(extensionLimitProblems(panels, full, EXTENSION_LIMITS), []);
});

test("a package whose archive is over Codeg's download limit is refused, though its files are not", async () => {
  // what Codeg checks before downloading: the served zip's size against packageBytes (codeg-harness sources/srn.rs)
  const files = [
    { path: 'codeg-extension.json', data: enc.encode(JSON.stringify(manifest('acme.big'))), executable: false },
    ...Array.from({ length: 50 }, (_, i) => ({ path: `media/blob-${i}.png`, data: new Uint8Array(randomBytes(1000)), executable: false })),
  ];
  const bytes = files.reduce((n, f) => n + f.data.length, 0);
  const zip = buildZip(files).length;
  assert.ok(zip > bytes);
  const at = (packageBytes) => extensionLimitProblems(files, manifest('acme.big'), { ...EXTENSION_LIMITS, packageBytes }).map((p) => [p.code, p.detail]);
  // the files fit exactly, the archive does not
  assert.deepEqual(at(bytes), [['too_large', `its archive is ${zip} bytes; the limit is ${bytes}`]]);
  assert.deepEqual(at(zip), []);
  assert.deepEqual(at(bytes - 1).map(([code]) => code), ['too_large']);
  const read = await readExtension('', files, ACME, null, { ...EXTENSION_LIMITS, packageBytes: zip - 1 });
  assert.deepEqual(read.problems.map((p) => p.code), ['too_large']);
});

// ---------------------------------------------------------------------------
// reading the manifest as Codeg's serde_json does (serde-json.ts)

test("numbers are read as Codeg's serde_json reads them, not as JSON.parse does", () => {
  // each value is what serde_json 1.0.157 (Codeg's, without float_roundtrip) reads, from a scratch program built on it;
  // JSON.parse gives the nearest double instead
  const vectors = [
    ['1e-23', 1.0000000000000001e-23, 1e-23],
    ['-3E-40', -2.9999999999999998e-40, -3e-40],
    ['10E-290', 9.999999999999999e-290, 1e-289],
    ['142E+293', 1.4199999999999999e295, 1.42e295],
    ['867431e25', 8.674310000000001e30, 8.67431e30],
    ['2.2250738585072011e-308', 2.2250738585072014e-308, 2.225073858507201e-308],
    // the digits past a u64 are dropped, not rounded
    ['9007199254740993.0', 9007199254740994, 9007199254740992],
    ['0.1', 0.1, 0.1],
    ['18446744073709551615', 18446744073709551615, 18446744073709551615],
  ];
  for (const [text, codeg, js] of vectors) {
    assert.equal(readSerdeJson(text).value, codeg, text);
    assert.equal(JSON.parse(text), js, text);
  }
  // integers and floats as serde_json keeps them apart: a fraction, an exponent, -0 or past i64/u64 is a float
  const { floats } = readSerdeJson('{"a":1,"b":1.0,"c":1e0,"d":-0,"e":-1,"f":18446744073709551616,"g":-9223372036854775808,"h":-9223372036854775809,"i/j":[2.5]}');
  assert.deepEqual([...floats].sort(), ['/b', '/c', '/d', '/f', '/h', '/i~1j/0']);
  // what serde_json refuses
  for (const text of ['1e400', '-1e400', '1e99999999999', '[' + '['.repeat(127) + ']'.repeat(128), '"\\ud800"', '"\\udc00 "', '"\\ud800\\u0041"', '01', '1.', '[1,]', '{"a":1,}']) {
    assert.throws(() => readSerdeJson(text), SerdeJsonError, text);
  }
  // and what it takes that JSON.parse takes too
  assert.equal(readSerdeJson('1e-99999999999').value, 0);
  assert.equal(readSerdeJson('[' + '['.repeat(126) + ']'.repeat(127)).value.length, 1);
  assert.equal(readSerdeJson('"\\ud83d\\ude00"').value, '\u{1f600}');
  assert.deepEqual(readSerdeJson('{"__proto__":1,"a":1,"a":2}').value, JSON.parse('{"__proto__":1,"a":2}'));
});

test("a manifest's grants and fingerprint are computed over the numbers Codeg reads; what serde_json refuses is not taken", async () => {
  const withTool = (minimum) =>
    `{"format":1,"id":"acme.num","version":"1.0.0","codeg":">=0.53.0","api":1,"title":{"en":"Num"},"runtime":{"node":">=20","main":"dist/index.js"},` +
    `"contributes":{"tools":[{"id":"t","description":{"en":"T"},"input":{"type":"object","properties":{"x":{"type":"number","minimum":${minimum}}}}}]}}`;
  const read = async (text) => readExtension('', [{ path: 'codeg-extension.json', data: enc.encode(text), executable: false }, { path: 'dist/index.js', data: enc.encode('x'), executable: false }], ACME, null, EXTENSION_LIMITS);
  const r = await read(withTool('1e-23'));
  assert.deepEqual(r.problems, []);
  assert.match(r.grantsJson, /"minimum":1\.0000000000000001e-23/);
  // with JSON.parse's 1e-23 the fingerprint would be another one, which Codeg would not agree to
  const parsed = grantSetOf(validateManifest(JSON.parse(withTool('1e-23'))).manifest);
  assert.notEqual(await consentSha256(parsed, r.contentSha256), r.consentSha256);
  assert.equal(await consentSha256(grantSetOf(validateManifest(readSerdeJson(withTool('1e-23')).value).manifest), r.contentSha256), r.consentSha256);
  // out of range: not JSON to serde_json
  for (const text of [withTool('1e400'), withTool('1').replace('"tools"', '"composerActions":[{"id":"a","title":{"en":"A"},"action":{"insertText":"x","args":1e400}}],"tools"')]) {
    assert.deepEqual((await read(text)).problems.map((p) => p.code), ['manifest_unreadable']);
  }
  // an integer field takes no float, even a whole one (serde's u32)
  const base = JSON.parse(withTool('1'));
  for (const [change, at] of [
    [(t) => t.replace('"format":1', '"format":1.0'), '/format'],
    [(t) => t.replace('"api":1', '"api":1e0'), '/api'],
    [(t) => t.replace('"tools"', '"settings":{"version":1.0},"tools"'), '/contributes/settings/version'],
    [(t) => t.replace('"tools"', '"hooks":[{"event":"prompt.before","timeoutMs":1e3}],"tools"'), '/contributes/hooks/0/timeoutMs'],
  ]) {
    const got = await read(change(withTool('1')));
    assert.deepEqual(got.problems.map((p) => [p.code, p.path]), [['manifest_invalid', at]]);
  }
  // the same as integers are taken (the hook needs its capability)
  assert.deepEqual(validateManifest({ ...base, capabilities: ['hooks:prompt'], contributes: { ...base.contributes, settings: { version: 1 }, hooks: [{ event: 'prompt.before', timeoutMs: 1000 }] } }).problems, []);
  // a newer format written as a float is no newer format to Codeg (Value::as_u64), only a malformed one
  assert.deepEqual((await read(withTool('1').replace('"format":1', '"format":2.0'))).problems.map((p) => p.code), ['manifest_invalid']);
});

test('a theme may be drawings alone, and each of its drawings is a file of the package', async () => {
  const theme = { id: 'snow', title: { en: 'Snow' }, decor: { art: { flake: 'drawings/flake.json' }, light: {}, dark: {} } };
  const m = manifest('acme.snow', { codeg: '>=0.61.0', contributes: { themes: [theme] } });
  const files = (...paths) => [
    { path: 'codeg-extension.json', data: enc.encode(JSON.stringify(m)), executable: false },
    ...paths.map((path) => ({ path, data: enc.encode('{}'), executable: false })),
  ];
  const whole = await readExtension('', files('drawings/flake.json'), ACME, null, EXTENSION_LIMITS);
  assert.deepEqual(whole.problems, []);
  const without = await readExtension('', files(), ACME, null, EXTENSION_LIMITS);
  assert.deepEqual(without.problems.map((p) => [p.code, p.path]), [['file_missing', '/contributes/themes/0/decor/art/flake']]);
});

test('file names keep the code points they have, so what the manifest names is found, hashed and served as Codeg sees it', async (t) => {
  const nfd = 'timeline/cafe\u0301.json';
  const m = fixture('samples/manifest-phase2.json');
  m.contributes.timelineItems[0].spec = nfd;
  const raw = [
    ['codeg-extension.json', JSON.stringify(m)],
    ['dist/index.js', 'x'],
    ['ui/report.html', 'x'],
    ['ui/csv.html', 'x'],
    ['panels/issues.json', '{}'],
    [nfd, '{}'],
  ].map(([path, text]) => ({ path, data: enc.encode(text), type: 'file' }));
  const n = normalizeExtensionPackage(raw, EXTENSION_LIMITS);
  assert.deepEqual(n.problems, []);
  assert.ok(n.files.some((f) => f.path === nfd));
  const r = await readExtension('', n.files, ACME, null, EXTENSION_LIMITS);
  assert.deepEqual(r.problems, []);
  // the tree hash is over the names as they are, as Codeg hashes the unpacked archive
  assert.equal(r.contentSha256, await codegTreeHash(n.files.map((f) => ({ type: 'file', ...f }))));
  // and the archive keeps them
  const names = Object.keys(unzipSync(buildZip(n.files)));
  assert.ok(names.includes(nfd));
  assert.ok(!names.includes(nfd.normalize('NFC')));
  // a reference in another normal form than the file is missing, as in Codeg
  m.contributes.timelineItems[0].spec = nfd.normalize('NFC');
  raw[0].data = enc.encode(JSON.stringify(m));
  const other = await readExtension('', normalizeExtensionPackage(raw, EXTENSION_LIMITS).files, ACME, null, EXTENSION_LIMITS);
  assert.deepEqual(other.problems.map((p) => [p.code, p.path]), [['file_missing', '/contributes/timelineItems/0/spec']]);
  // other packages still have their names in NFC
  assert.equal(normalizePackage([{ path: nfd, data: enc.encode('{}'), type: 'file' }], { stripWrapper: false }).files[0].path, nfd.normalize('NFC'));
  // through the import, too: the manifest names the file as it is
  m.contributes.timelineItems[0].spec = nfd;
  raw[0].data = enc.encode(JSON.stringify(m));
  const e = apiEnv();
  const gh = fakeGithub(t);
  gh.commit(Object.fromEntries(raw.map((f) => [f.path, new TextDecoder().decode(f.data)])));
  const result = await run(e);
  assert.deepEqual(rejected(result), []);
  const files = rows(e, 'SELECT path FROM version_files f JOIN item_versions v ON v.id = f.version_id JOIN items i ON i.id = v.item_id WHERE i.extension_id = ?', 'acme.workbench').map((f) => f.path);
  assert.ok(files.includes(nfd) && !files.includes(nfd.normalize('NFC')), JSON.stringify(files));
  // the archive served for it has the name the manifest names, and Codeg's tree hash over what it unpacks is the version's
  const v = rows(e, 'SELECT v.archive_sha256, v.content_sha256 FROM item_versions v JOIN items i ON i.id = v.item_id WHERE i.extension_id = ?', 'acme.workbench')[0];
  const served = unzipSync(e.HARNESS_FILES.objects.get(`archives/${v.archive_sha256}.zip`));
  assert.ok(nfd in served);
  assert.equal(await codegTreeHash(Object.entries(served).map(([path, data]) => ({ type: 'file', path, data, executable: false }))), v.content_sha256);
});

test('names that are one name to a file system ignoring case or normalization collide, though each keeps its spelling', async (t) => {
  const nfc = 'caf\u00e9';
  const nfd = 'cafe\u0301';
  const codes = (paths) => normalizeExtensionPackage(paths.map((path) => ({ path, data: enc.encode('{}'), type: 'file' })), EXTENSION_LIMITS).problems.map((p) => [p.code, p.path]);
  // APFS takes both as one file, so Codeg's unpack could not write the second (it creates each file new)
  assert.deepEqual(codes([`timeline/${nfc}.json`, `timeline/${nfd}.json`]), [['duplicate_path', `timeline/${nfd}.json`]]);
  assert.deepEqual(codes([`timeline/${nfd}.json`, `timeline/${nfc.toUpperCase()}.json`]), [['duplicate_path', `timeline/${nfc.toUpperCase()}.json`]]);
  // and directories on the way, against each other and against a file
  assert.deepEqual(codes([`${nfc}/a.json`, `${nfd}/b.json`]), [['duplicate_path', `${nfd}/b.json`]]);
  assert.deepEqual(codes([`x/${nfd}/a.json`, `X/${nfc}/b.json`]), [['duplicate_path', `X/${nfc}/b.json`]]);
  assert.deepEqual(codes([nfc, `${nfd}/a.json`]), [['duplicate_path', `${nfd}/a.json`]]);
  assert.deepEqual(codes([`${nfd}/a.json`, nfc]), [['duplicate_path', nfc]]);
  // one spelling throughout is fine, and is kept
  const one = normalizeExtensionPackage([`${nfd}/a.json`, `${nfd}/b.json`, `${nfd}/c/d.json`].map((path) => ({ path, data: enc.encode('{}'), type: 'file' })), EXTENSION_LIMITS);
  assert.deepEqual(one.problems, []);
  assert.deepEqual(one.files.map((f) => f.path), [`${nfd}/a.json`, `${nfd}/b.json`, `${nfd}/c/d.json`]);
  // through the import, too
  const e = apiEnv();
  const gh = fakeGithub(t);
  gh.commit(linear('', { [`ui/${nfc}.html`]: 'x', [`ui/${nfd}.html`]: 'x' }));
  const result = await run(e);
  assert.deepEqual(rejected(result), [`duplicate_path: ui/${nfd}.html`]);
});

test("numbers in the canonical grants are written as Codeg writes them (grants.rs es_number), not as String() does", () => {
  // each from a scratch program running es_number copied out of grants.rs; where the shortest
  // digits tie, Rust takes the one further from zero and JavaScript the even one
  const vectors = [
    [1234567890123456.25, '1234567890123456.3', '1234567890123456.2'],
    [-1234567890123456.25, '-1234567890123456.3', '-1234567890123456.2'],
    [874634526038397.25, '874634526038397.3', '874634526038397.2'],
    [84183001345499.125, '84183001345499.13', '84183001345499.12'],
    [1702930544596.53125, '1702930544596.5313', '1702930544596.5312'],
    [1.0000000000000001e-23, '1.0000000000000001e-23'],
    [0, '0'],
    [-0, '0'],
    [0.1, '0.1'],
    [1e21, '1e+21'],
    [123456789012345680000, '123456789012345680000'],
    [1e-7, '1e-7'],
    [0.000001, '0.000001'],
    [5e-324, '5e-324'],
    [1.7976931348623157e308, '1.7976931348623157e+308'],
    [2 ** 53 + 2, '9007199254740994'],
  ];
  for (const [value, codeg, js = codeg] of vectors) {
    assert.equal(esNumber(value), codeg, String(value));
    assert.equal(canonicalJson({ minimum: value }), `{"minimum":${codeg}}`, String(value));
    assert.equal(String(Object.is(value, -0) ? 0 : value), js, String(value));
  }
});

test("a long string value is read without a heap node per character", () => {
  // each run between escapes is copied whole; one character at a time, a 5 MiB value grew the heap by 165 MiB
  for (const unit of ['a', '中', '\\n', '\\u4e2d']) {
    const n = Math.floor((5 * 2 ** 20) / enc.encode(unit).length);
    const text = `{"big":"${unit.repeat(n)}"}`;
    const before = process.memoryUsage().heapUsed;
    const { value } = readSerdeJson(text);
    const grown = process.memoryUsage().heapUsed - before;
    assert.equal(value.big, JSON.parse(text).big, unit);
    assert.ok(grown < 48 * 2 ** 20, `${unit}: ${grown} bytes`);
  }
});

// ---------------------------------------------------------------------------
// tree hash, grants, fingerprint (fixtures/codeg-extension/*-vectors.json)

const TREE = fixture('tree-hash-vectors.json');
const entriesOf = (c) =>
  c.entries.map((e) =>
    e.type === 'file'
      ? { type: 'file', path: e.path, data: 'contentBase64' in e ? new Uint8Array(Buffer.from(e.contentBase64, 'base64')) : enc.encode(e.content ?? ''), executable: !!e.executable }
      : e.type === 'symlink'
        ? { type: 'symlink', path: e.path, target: e.target }
        : { type: 'dir', path: e.path },
  );

test('every tree hash vector gives the same contentSha256', async () => {
  assert.equal(TREE.algorithm, 'codeg-tree-v1');
  const cases = TREE.cases.filter((c) => c.contentSha256);
  assert.ok(cases.length > 10);
  for (const c of cases) assert.equal(await codegTreeHash(entriesOf(c)), c.contentSha256, c.name);
});

test('every tree hash vector Codeg calls invalid is refused', async () => {
  const cases = TREE.cases.filter((c) => c.error);
  assert.ok(cases.length > 5);
  for (const c of cases) {
    await assert.rejects(codegTreeHash(entriesOf(c)), (err) => err instanceof TreeError && err.code === c.error, c.name);
  }
});

test('for files only, codegTreeHash equals treeHash', async () => {
  const filesOnly = TREE.cases.filter((c) => c.contentSha256 && c.entries.every((e) => e.type === 'file'));
  assert.ok(filesOnly.length > 5);
  for (const c of filesOnly) {
    const files = entriesOf(c).map(({ path, data, executable }) => ({ path, data, executable }));
    assert.equal(await treeHash(files), c.contentSha256, c.name);
  }
  for (const p of SRN.packages) assert.equal(await treeHash(filesOf(p)), p.installInfoExtension.contentSha256, p.name);
});

test('every grants vector gives the same canonical grant set, isCode, high impact list and fingerprints', async () => {
  const { cases } = fixture('grants-vectors.json');
  assert.ok(cases.length > 5);
  for (const c of cases) {
    const grants = grantSetOf(c.manifest);
    assert.equal(canonicalJson(grants), c.canonical, c.name);
    assert.equal(isCodeExtension(grants), c.isCode, c.name);
    assert.deepEqual(highImpactOf(grants), c.highImpact, c.name);
    assert.equal(await sha256(canonicalJson(grants)), c.grantsSha256, c.name);
    assert.equal(await consentSha256(grants, c.contentSha256), c.consentSha256, c.name);
  }
});

test('every canonical JSON vector gives the same text', () => {
  const { canonicalJson: vectors } = fixture('grants-vectors.json');
  assert.ok(vectors.length > 3);
  for (const c of vectors) assert.equal(canonicalJson(c.value), c.canonical, c.name);
});

// ---------------------------------------------------------------------------
// approval (catalog.ts, extension.ts extensionApprovals, scripts/harness-approve-exec.mjs)

test('a code extension is approved only at an approved tree hash', async () => {
  const e = apiEnv();
  const code = (contentSha256) => extInput({ contentSha256, extension: { id: 'someone.board', grants: CODE_GRANTS, consentSha256: 'd'.repeat(64) } });
  await saveVersions(e, [code('h1')]);
  const id = itemOf(e, 'someone.board').id;
  assert.deepEqual([...(await extensionApprovals(e.HARNESS_DB, id))], []);
  sql(e, "INSERT INTO exec_approvals (content_sha256, approved_by, approved_at) VALUES ('h1', 'someone', 'x')");
  assert.deepEqual([...(await extensionApprovals(e.HARNESS_DB, id))], [1]);
  await saveVersions(e, [code('h2')]);
  assert.deepEqual([...(await extensionApprovals(e.HARNESS_DB, id))], [1]);
  sql(e, "DELETE FROM exec_approvals WHERE content_sha256 = 'h1'");
  assert.deepEqual([...(await extensionApprovals(e.HARNESS_DB, id))], []);
});

test('a declarative extension is approved without an approval', async () => {
  const e = apiEnv();
  await saveVersions(e, [extInput()]);
  const item = itemOf(e, 'someone.board');
  assert.deepEqual([...(await extensionApprovals(e.HARNESS_DB, item.id))], [1]);
  const [got] = await resolve(e, [{ id: item.id, revision: 1 }]);
  assert.deepEqual(got.installed.extension, { consentSha256: 'd'.repeat(64), approved: true });
});

test('the approval script takes an extension revision', { skip: process.platform === 'win32' }, async () => {
  const e = apiEnv();
  await saveVersions(e, [extInput({ contentSha256: 'h1', extension: { id: 'someone.board', grants: CODE_GRANTS, consentSha256: 'd'.repeat(64) } }), versionInput()]);
  const dir = mkdtempSync(join(tmpdir(), 'harness-approve-'));
  try {
    const db = join(dir, 'harness.sqlite');
    e.HARNESS_DB.sqlite.exec(`VACUUM INTO '${db.replace(/'/g, "''")}'`);
    // `npx wrangler d1 execute … --command <sql>`, answered from that database as wrangler answers
    const shim = join(dir, 'd1.mjs');
    writeFileSync(
      shim,
      `import { DatabaseSync } from 'node:sqlite';
const args = process.argv.slice(2);
const sql = args[args.indexOf('--command') + 1];
const db = new DatabaseSync(process.env.HARNESS_SHIM_DB);
const results = /^\\s*(SELECT|WITH)\\b/i.test(sql) ? db.prepare(sql).all() : (db.exec(sql), []);
process.stdout.write(JSON.stringify([{ results, success: true }]));
`,
    );
    writeFileSync(join(dir, 'npx'), `#!/bin/sh\nexec "${process.execPath}" "${shim}" "$@"\n`);
    chmodSync(join(dir, 'npx'), 0o755);
    const root = fileURLToPath(new URL('../../', import.meta.url));
    const script = (...a) =>
      execFileSync(process.execPath, ['scripts/harness-approve-exec.mjs', ...a, '--local', '--yes'], {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, HARNESS_SHIM_DB: db },
      });
    const approved = () => new DatabaseSync(db).prepare('SELECT content_sha256 FROM exec_approvals').all().map((r) => r.content_sha256);
    const out = script('someone/board', '1');
    assert.match(out, /runs code by: runtime/);
    assert.deepEqual(approved(), ['h1']);
    script('someone/board', '1', '--revoke');
    assert.deepEqual(approved(), []);
    // a skill is not something it approves
    assert.throws(() => script('someone/pdf-forms', '1'), /not a plugin or an extension/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// what the API says (catalog.ts installInfo, versionState; routes.ts /config)

test('install info of an extension carries InstallInfo.extension as Codeg reads it', async () => {
  const e = apiEnv();
  await saveVersions(e, [await fixtureInput(e, 'code-extension')]);
  const info = await installInfo(e, 'acme/linear-board');
  assert.equal(info.item.kind, 'extension');
  assert.deepEqual(info.extension, pkg('code-extension').installInfoExtension);
  // always hosted: Codeg takes the archive, never the source
  assert.ok(info.archive?.sha256);
  assert.equal(info.source, null);
  assert.deepEqual(info.advisories, []);
  // the item's page has it too
  const item = await getItem(e.HARNESS_DB, 'acme', 'linear-board');
  assert.deepEqual(item.install.extension, info.extension);
});

/** stateSha256 as catalog.ts computes it: the state without it, every object's keys sorted. */
const stateHash = (state) => {
  const { stateSha256, ...rest } = state;
  const sorted = JSON.stringify(rest, (_, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v));
  return sha256(sorted);
};

test('VersionState.extension is part of stateSha256, and an approval given or taken back changes both', async () => {
  const e = apiEnv();
  await saveVersions(e, [await fixtureInput(e, 'code-extension')]);
  const item = itemOf(e, 'acme.linear-board');
  const state = async () => (await resolve(e, [{ id: item.id, revision: 1 }]))[0].installed;
  const want = pkg('code-extension');
  const waiting = await state();
  assert.deepEqual(waiting.extension, { consentSha256: want.installInfoExtension.consentSha256, approved: false });
  assert.equal(waiting.stateSha256, await stateHash(waiting));
  sql(e, "INSERT INTO exec_approvals (content_sha256, approved_by, approved_at) VALUES (?, 'someone', 'x')", want.installInfoExtension.contentSha256);
  const approved = await state();
  assert.deepEqual(approved.extension, want.versionStateExtension);
  assert.notEqual(approved.stateSha256, waiting.stateSha256);
  assert.equal(approved.stateSha256, await stateHash(approved));
  sql(e, 'DELETE FROM exec_approvals WHERE content_sha256 = ?', want.installInfoExtension.contentSha256);
  const taken = await state();
  assert.equal(taken.extension.approved, false);
  assert.equal(taken.stateSha256, waiting.stateSha256);
});

test('srn-fixtures.json reads as the API answers', async () => {
  const e = apiEnv();
  for (const p of SRN.packages) {
    await saveVersions(e, [await fixtureInput(e, p.name)]);
    const id = JSON.parse(p.files.find((f) => f.path === 'codeg-extension.json').content).id;
    const item = itemOf(e, id);
    if (p.isCode) sql(e, "INSERT INTO exec_approvals (content_sha256, approved_by, approved_at) VALUES (?, 'someone', 'x')", p.installInfoExtension.contentSha256);
    assert.deepEqual((await installInfo(e, `acme/${item.name}`)).extension, p.installInfoExtension, p.name);
    const [got] = await resolve(e, [{ id: item.id, revision: 1 }]);
    assert.deepEqual(got.installed.extension, p.versionStateExtension, p.name);
    assert.equal(got.kind, 'extension');
  }
  // the extension limits as /config gives them: what Harness imports, Codeg's built-in official limits
  const { limits } = (await config(e)).extensions;
  assert.deepEqual(limits, SRN.defaultLimits);
});

test('/config gives extensions.limits while extensions are on and leaves them out while off', async () => {
  const on = await config(apiEnv('on'));
  assert.deepEqual(on.extensions, { limits: { ...SERVED_EXTENSION_LIMITS } });
  // what Harness can import now: a package with its zip in a Worker's memory
  assert.equal(SERVED_EXTENSION_LIMITS.packageBytes, 24 * 1024 * 1024);
  assert.equal(SERVED_EXTENSION_LIMITS.runtimeBytes, 24 * 1024 * 1024);
  // the general limits stay what they were
  assert.deepEqual(on.limits.files, LIMITS.files);
  const off = await config(apiEnv('off'));
  assert.equal('extensions' in off, false);
  assert.equal(extensionsConfig({ HARNESS_EXTENSIONS: 'off' }), undefined);
  assert.equal(extensionsConfig({}), undefined);
});

test('the extension kind is on the shelves and in /config kinds only while extensions are on', async (t) => {
  assert.ok((await config(apiEnv('on'))).kinds.includes('extension'));
  assert.ok(!(await config(apiEnv('off'))).kinds.includes('extension'));
  assert.deepEqual(kindsOn({ HARNESS_PLUGINS: 'on', HARNESS_EXTENSIONS: 'off' }), ['skill', 'mcp', 'prompt', 'assistant', 'connector', 'plugin']);
  assert.deepEqual(kindsOn({ HARNESS_PLUGINS: 'off', HARNESS_EXTENSIONS: 'on' }), ['skill', 'mcp', 'prompt', 'assistant', 'connector', 'extension']);
  // while off, nothing is imported as an extension
  const off = apiEnv('off');
  const gh = fakeGithub(t);
  gh.commit(linear());
  const result = await run(off);
  assert.equal(result.extensions ?? 0, 0);
  assert.equal(rows(off, "SELECT count(*) AS n FROM items WHERE kind = 'extension'")[0].n, 0);
  const on = apiEnv('on');
  await run(on);
  assert.equal(rows(on, "SELECT count(*) AS n FROM items WHERE kind = 'extension'")[0].n, 1);
});

// ---------------------------------------------------------------------------
// what review asked for (Codex, round 1)

test('an extension item keeps its kind and id: no version of another kind or id is saved under it', async () => {
  const e = apiEnv();
  await saveVersions(e, [extInput()]);
  const before = itemOf(e, 'someone.board');
  // the same folder read as a skill (the switch off, a SKILL.md in it), or as an extension with another id
  const skill = await saveVersions(e, [versionInput({ sourceKey: 'github:someone/exts:board', name: 'board', contentSha256: 'c9' })]);
  assert.deepEqual(skill.refused, ['github:someone/exts:board']);
  const other = await saveVersions(e, [extInput({ contentSha256: 'c9', extension: { id: 'someone.other', grants: '{"format":1}', consentSha256: 'd'.repeat(64) } })]);
  assert.deepEqual(other.refused, ['github:someone/exts:board']);
  const after = itemOf(e, 'someone.board');
  assert.equal(after.kind, 'extension');
  assert.equal(after.latest_revision, before.latest_revision);
  assert.equal(rows(e, 'SELECT count(*) AS n FROM item_versions WHERE item_id = ?', before.id)[0].n, 1);
  // and an extension's version never goes in under an item of another kind
  await saveVersions(e, [versionInput()]);
  const under = await saveVersions(e, [extInput({ sourceKey: versionInput().sourceKey, name: 'pdf-forms', extension: { id: 'someone.pdf-forms', grants: '{"format":1}', consentSha256: 'd'.repeat(64) } })]);
  assert.deepEqual(under.refused, [versionInput().sourceKey]);
  assert.equal(itemOf(e, 'someone.pdf-forms'), undefined);
});

test('a folder that is an extension here is never read as a skill again, its manifest gone or not', async (t) => {
  const e = apiEnv();
  const gh = fakeGithub(t);
  const license = 'MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy';
  const skill = '---\nname: one\ndescription: A skill in a folder that is an extension.\n---\n# One\n';
  gh.commit({ LICENSE: license, 'ext/one/codeg-extension.json': JSON.stringify(manifest('acme.one')), 'ext/one/SKILL.md': skill });
  await run(e);
  const before = itemOf(e, 'acme.one');
  gh.commit({ LICENSE: license, 'ext/one/SKILL.md': skill });
  const result = await run(e);
  assert.match(rejected(result, 'ext/one').concat(result.rejected.filter((r) => r.path === 'github:acme/linear:ext/one').flatMap((r) => r.errors)).join('\n'), /kind_or_extension_id_fixed/);
  const after = rows(e, 'SELECT * FROM items WHERE id = ?', before.id)[0];
  assert.equal(after.kind, 'extension');
  assert.equal(after.extension_id, 'acme.one');
  assert.equal(after.latest_revision, 1);
  // its folder is still there: kept as it was, not retired
  assert.equal(after.status, before.status);
  assert.equal(rows(e, "SELECT count(*) AS n FROM items WHERE kind = 'skill'")[0].n, 0);
});

test("an extension whose own license file is not one we can name is not hosted, whatever the repository's is", async () => {
  const e = apiEnv();
  const files = [...filesOf(pkg('declarative-extension')), { path: 'LICENSE', data: enc.encode('Copyright ACME. All rights reserved.\n'), executable: false }];
  const read = await readExtension('', files, ACME, null, EXTENSION_LIMITS);
  assert.deepEqual(read.problems, []);
  const ctx = { rules: [], hash: 'rules', tags: await loadTags(e.HARNESS_DB), repoLicense: 'MIT', publisher: ACME, key: 'github:acme/linear:', db: e.HARNESS_DB };
  assert.equal(await extensionInput(REPO, 'a'.repeat(40), '2026-12-01T00:00:00Z', read, files, ctx), null);
  // without a license file of its own, the repository's counts
  assert.ok(await extensionInput(REPO, 'a'.repeat(40), '2026-12-01T00:00:00Z', read, files.slice(0, -1), ctx));
});

test('with extensions switched off, the ones imported before are on no shelf and in no search', async () => {
  const e = apiEnv('off');
  await saveVersions(e, [await fixtureInput(e, 'declarative-extension'), versionInput()]);
  const refs = async (flag, query = '') => (await (await harnessApi.request(`/items${query}`, {}, { ...e, HARNESS_EXTENSIONS: flag })).json()).items.map((i) => i.ref);
  assert.deepEqual(await refs('off'), ['someone/pdf-forms']);
  assert.deepEqual(await refs('off', '?kind=extension'), []);
  assert.deepEqual((await refs('on')).sort(), ['acme/dusk-theme', 'someone/pdf-forms']);
  assert.deepEqual(hiddenKinds({ HARNESS_EXTENSIONS: 'off' }), ['extension']);
  assert.deepEqual(hiddenKinds({ HARNESS_EXTENSIONS: 'on' }), []);
  const search = await listItems(e.HARNESS_DB, { q: 'dusk', hide: ['extension'] });
  assert.deepEqual(search.items, []);
  assert.deepEqual((await listItems(e.HARNESS_DB, { q: 'dusk-theme', hide: ['extension'] })).items, []);
  assert.deepEqual((await listItems(e.HARNESS_DB, { q: 'dusk-theme' })).items.map((i) => i.ref), ['acme/dusk-theme']);
  // nor counted: in all, per runtime, per tag, and in the totals a list tells
  await recountFacets(e.HARNESS_DB);
  const all = await facetCounts(e.HARNESS_DB);
  const shown = await facetCounts(e.HARNESS_DB, ['extension']);
  assert.equal(shown.all, all.all - all['kind:extension']);
  assert.equal(shown['kind:extension'], undefined);
  assert.equal(shown['runtime:none'] ?? 0, (all['runtime:none'] ?? 0) - (all['runtime:none@extension'] ?? 0));
  assert.ok(Object.keys(shown).every((k) => !k.endsWith('@extension')));
  const tags = await listTags(e.HARNESS_DB, undefined, ['extension']);
  const tagsAll = await listTags(e.HARNESS_DB);
  for (const t of tags) assert.ok(t.count <= tagsAll.find((x) => x.id === t.id).count);
  assert.equal((await listItems(e.HARNESS_DB, { hide: ['extension'] })).approxTotal, 1);
  // a filter value with '@' names no facet: not the hidden kind's either
  assert.equal((await listItems(e.HARNESS_DB, { runtime: 'none@extension', hide: ['extension'] })).approxTotal, null);
  assert.equal((await listItems(e.HARNESS_DB, {})).approxTotal, 2);
});

test('extensions bigger together than one import may hold are left out of it, and kept', async (t) => {
  const e = apiEnv();
  const gh = fakeGithub(t);
  const big = (id) => ({ 'codeg-extension.json': JSON.stringify(manifest(id)), 'bin/blob': { text: 'x', size: 20 * 1024 * 1024 } });
  const files = Object.fromEntries([...Object.entries(big('acme.one')).map(([p, v]) => [`a/${p}`, v]), ...Object.entries(big('acme.two')).map(([p, v]) => [`b/${p}`, v])]);
  gh.commit(files);
  const result = await run(e);
  assert.deepEqual(rejected(result, 'a'), []);
  assert.match(rejected(result, 'b').join('\n'), /import_too_large/);
  assert.equal(result.extensions, 1);
});

// ---------------------------------------------------------------------------
// the detail page (extension.ts extensionPage)

test('the detail page shows what an extension may do, whether it runs code and whether it is approved', async () => {
  const e = apiEnv();
  await saveVersions(e, [await fixtureInput(e, 'code-extension'), await fixtureInput(e, 'declarative-extension')]);
  const code = await getItem(e.HARNESS_DB, 'acme', 'linear-board');
  const page = await extensionPage(e.HARNESS_DB, code.id, code.install.extension, code.latest.revision);
  assert.equal(page.runsCode, true);
  assert.equal(page.approved, false);
  assert.deepEqual(page.highImpact, ['runsCode', 'rewritesPrompts', 'addsAgentTools']);
  for (const line of ['conversations:read', 'hooks:prompt', 'hook · prompt.before', 'event · turn.completed', 'MCP · linear · node mcp/server.js', 'tool · search-issues']) {
    assert.ok(page.grantLines.includes(line), line);
  }
  assert.deepEqual(page.info, code.install.extension);
  sql(e, "INSERT INTO exec_approvals (content_sha256, approved_by, approved_at) VALUES (?, 'someone', 'x')", code.install.extension.contentSha256);
  assert.equal((await extensionPage(e.HARNESS_DB, code.id, code.install.extension, 1)).approved, true);

  const declarative = rows(e, "SELECT name FROM items WHERE kind = 'extension' AND name != 'linear-board'")[0];
  const d = await getItem(e.HARNESS_DB, 'acme', declarative.name);
  const dPage = await extensionPage(e.HARNESS_DB, d.id, d.install.extension, 1);
  assert.equal(dPage.runsCode, false);
  assert.equal(dPage.approved, true);
  assert.deepEqual(dPage.highImpact, []);
});
