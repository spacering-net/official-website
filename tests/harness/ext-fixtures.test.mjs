// The local SRN of Codeg's end-to-end tests (scripts/ext-fixtures): seeded from a checkpoint's fixture
// branch, served over HTTP with the site's own Harness API.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { harnessApi } from '../../api/harness/routes.ts';
import { seed } from '../../scripts/ext-fixtures/seed.mjs';
import { startServer } from '../../scripts/ext-fixtures/serve.mjs';
import { fixtureEnv } from '../../scripts/ext-fixtures/srn-env.mjs';

const SRN = JSON.parse(readFileSync(new URL('./fixtures/codeg-extension/srn-fixtures.json', import.meta.url), 'utf8'));
const pkg = (name) => SRN.packages.find((p) => p.name === name);

/** An examples repository whose `fixtures/cp-9` holds srn-fixtures.json's packages as `<name>/dist/…`. */
function examplesRepo(t) {
  const root = mkdtempSync(join(tmpdir(), 'srn-fixtures-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, 'examples');
  const state = join(root, 'state');
  mkdirSync(repo);
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { stdio: ['ignore', 'pipe', 'pipe'] }).toString('utf8').trim();
  git('init', '-q', '-b', 'fixtures/cp-9');
  git('config', 'user.name', 'test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  for (const p of SRN.packages) {
    for (const f of p.files) {
      const path = join(repo, p.name, 'dist', f.path);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, f.content);
    }
  }
  git('add', '.');
  git('commit', '-q', '-m', 'fixtures');
  return { repo, state };
}

const seedOf = (repo, state) => seed({ examplesRepo: repo, ref: 'fixtures/cp-9', state, publisher: 'acme', approve: ['code-extension'] });

test('the fixture seed lists each example as an extension item, the code one approved', async (t) => {
  const { repo, state } = examplesRepo(t);
  const summary = await seedOf(repo, state);
  assert.deepEqual(
    summary.seeded.map((s) => [s.dir, s.ref, s.isCode, s.approved]),
    [
      ['code-extension', 'acme/linear-board', true, true],
      ['declarative-extension', 'acme/dusk-theme', false, true],
    ],
  );
  assert.deepEqual(summary.skipped, []);

  const env = fixtureEnv(state);
  t.after(() => env.HARNESS_DB.sqlite.close());
  for (const s of summary.seeded) {
    const want = pkg(s.dir);
    const res = await harnessApi.request(`/items/${s.ref}/versions/1`, {}, env);
    assert.equal(res.status, 200, s.ref);
    const info = await res.json();
    assert.equal(info.item.kind, 'extension');
    assert.deepEqual(info.extension, want.installInfoExtension, s.dir);
    assert.ok(info.archive?.sha256, 'hosted');
    const resolved = await harnessApi.request(
      '/resolve',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ installed: [{ id: s.item, revision: 1 }] }) },
      env,
    );
    assert.equal(resolved.status, 200);
    const [item] = (await resolved.json()).items;
    assert.deepEqual(item.installed.extension, want.versionStateExtension, s.dir);
  }
  // on the shelves
  const list = await (await harnessApi.request('/items?kind=extension', {}, env)).json();
  assert.deepEqual(list.items.map((i) => i.name).sort(), ['dusk-theme', 'linear-board']);
});

test('the fixture server answers the Harness API from the seeded state', async (t) => {
  const { repo, state } = examplesRepo(t);
  const summary = await seedOf(repo, state);
  const running = await startServer({ state, port: 0 });
  t.after(() => running.close());

  const config = await fetch(`${running.origin}/api/harness/v1/config`);
  assert.equal(config.status, 200);
  assert.ok((await config.json()).extensions?.limits, '/config has the extension limits while the switch is on');

  const code = summary.seeded.find((s) => s.dir === 'code-extension');
  const info = await (await fetch(`${running.origin}/api/harness/v1/items/${code.ref}/versions/1`)).json();
  const archive = await fetch(`${running.origin}${info.archive.url}`);
  assert.equal(archive.status, 200);
  const bytes = Buffer.from(await archive.arrayBuffer());
  assert.equal(createHash('sha256').update(bytes).digest('hex'), info.archive.sha256);

  const missing = await fetch(`${running.origin}/api/harness/v1/items/acme/nothing-here`);
  assert.equal(missing.status, 404);
  const outside = await fetch(`${running.origin}/api/me`);
  assert.equal(outside.status, 404);
});
