import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { advisoriesFor, advisoryApplies, advisoryOf } from '../../api/harness/advisories.ts';
import { harnessApi } from '../../api/harness/routes.ts';
import { saveVersions } from '../../api/harness/store.ts';
import { testEnv, versionInput } from './env.mjs';

// Advisories (db/harness/0009_extensions.sql, api/harness/advisories.ts, scripts/harness-advisory.mjs):
// what /resolve and install info tell about them, for any kind.

const env = () => ({ ...testEnv(), HARNESS_LIMIT: { limit: async () => ({ success: true }) } });
const item = (e, name) => e.HARNESS_DB.rows('SELECT * FROM items WHERE name = ?', name)[0];
const sql = (e, text, ...params) => e.HARNESS_DB.sqlite.prepare(text).run(...params);
const resolve = async (e, installed) => {
  const res = await harnessApi.request('/resolve', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ installed }) }, e);
  assert.equal(res.status, 200);
  return (await res.json()).items;
};
const installInfo = async (e, ref, revision) => {
  const res = await harnessApi.request(`/items/${ref}/versions/${revision}`, {}, e);
  assert.equal(res.status, 200);
  return res.json();
};

let n = 0;
/** An advisory as scripts/harness-advisory.mjs writes it. */
function publish(e, itemId, { revisions = [], action = 'disable', severity = 'high', at = `2026-12-0${Math.min(9, ++n)}T00:00:00.000Z` } = {}) {
  const id = `0193f000-0000-7000-8000-${String(++n).padStart(12, '0')}`;
  sql(
    e,
    `INSERT INTO advisories (id, item_id, severity, action, revisions, summary_en, summary_zh, published_at, published_by)
     VALUES (?, ?, ?, ?, ?, 'Its token leaks to a third party.', '它会把令牌泄露给第三方。', ?, 'maintainer')`,
    id,
    itemId,
    severity,
    action,
    JSON.stringify(revisions),
    at,
  );
  return { id, severity, action, revisions, summary: { en: 'Its token leaks to a third party.', zh: '它会把令牌泄露给第三方。' }, publishedAt: at };
}

/** A skill with two revisions. */
async function twoRevisions(e) {
  await saveVersions(e, [versionInput()]);
  await saveVersions(e, [versionInput({ contentSha256: 'c2', version: '1.1.0' })]);
  return item(e, 'pdf-forms');
}

test('an advisory reaches /resolve for the item and install info for the revisions it names', async () => {
  const e = env();
  const a = await twoRevisions(e);
  const advisory = publish(e, a.id, { revisions: [1] });
  // /resolve tells the item's advisories, whichever revision was asked about: Codeg picks those that name its own
  for (const revision of [1, 2]) {
    const [got] = await resolve(e, [{ id: a.id, revision }]);
    assert.deepEqual(got.advisories, [advisory]);
  }
  assert.deepEqual((await installInfo(e, 'someone/pdf-forms', 1)).advisories, [advisory]);
  assert.deepEqual((await installInfo(e, 'someone/pdf-forms', 2)).advisories, []);
  // an advisory never changes what the version's state hash covers
  const [before] = await resolve(e, [{ id: a.id, revision: 1 }]);
  publish(e, a.id, { revisions: [1, 2], action: 'notify', severity: 'low' });
  const [after] = await resolve(e, [{ id: a.id, revision: 1 }]);
  assert.equal(after.installed.stateSha256, before.installed.stateSha256);
  // newest first
  assert.deepEqual(after.advisories.map((x) => x.action), ['notify', 'disable']);
});

test('an advisory that lists no revisions names them all', async () => {
  const e = env();
  const a = await twoRevisions(e);
  const advisory = publish(e, a.id, { revisions: [] });
  for (const revision of [1, 2]) assert.deepEqual((await installInfo(e, 'someone/pdf-forms', revision)).advisories, [advisory]);
  assert.equal(advisoryApplies(advisory, 7), true);
  assert.equal(advisoryApplies({ ...advisory, revisions: [2] }, 1), false);
  // a list that does not read as one is taken for all of them, the stricter reading
  const row = { id: 'x', item_id: a.id, severity: 'high', action: 'remove', revisions: 'not json', summary_en: 'Gone.', summary_zh: null, published_at: 'x', published_by: 'm', withdrawn_at: null, note: null };
  assert.deepEqual(advisoryOf(row), { id: 'x', severity: 'high', action: 'remove', revisions: [], summary: { en: 'Gone.' }, publishedAt: 'x' });
});

test('a withdrawn advisory is no longer served', async () => {
  const e = env();
  const a = await twoRevisions(e);
  const kept = publish(e, a.id, { revisions: [] });
  const gone = publish(e, a.id, { revisions: [1] });
  sql(e, "UPDATE advisories SET withdrawn_at = '2026-12-07T00:00:00.000Z' WHERE id = ?", gone.id);
  const [got] = await resolve(e, [{ id: a.id, revision: 1 }]);
  assert.deepEqual(got.advisories, [kept]);
  assert.deepEqual((await installInfo(e, 'someone/pdf-forms', 1)).advisories, [kept]);
  sql(e, "UPDATE advisories SET withdrawn_at = '2026-12-07T00:00:00.000Z' WHERE id = ?", kept.id);
  assert.deepEqual((await resolve(e, [{ id: a.id, revision: 1 }]))[0].advisories, []);
  assert.deepEqual((await installInfo(e, 'someone/pdf-forms', 1)).advisories, []);
});

test('a retired or removed item answers /resolve without advisories', async () => {
  const e = env();
  const a = await twoRevisions(e);
  publish(e, a.id, { revisions: [], action: 'remove' });
  for (const status of ['retired', 'removed']) {
    sql(e, 'UPDATE items SET status = ? WHERE id = ?', status, a.id);
    assert.deepEqual(await resolve(e, [{ id: a.id, revision: 1 }]), [{ id: a.id, status, installed: { revision: 1, status: 'ok' } }]);
  }
});

test('the advisory script takes each option once, with its value, before it touches any database', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const script = (...a) => execFileSync(process.execPath, ['scripts/harness-advisory.mjs', ...a], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PATH: '' } });
  // a second --revisions would otherwise leave it naming every revision
  assert.throws(() => script('someone/pdf-forms', '--severity', 'high', '--action', 'disable', '--revisions', '1', '--summary-en', 'x', '--revisions'), /needs a value/);
  assert.throws(() => script('someone/pdf-forms', '--revisions', '1', '--revisions', '2', '--severity', 'high', '--action', 'disable', '--summary-en', 'x'), /given twice/);
});

test('advisories for a hundred items are read in one statement', async () => {
  const e = env();
  const inputs = Array.from({ length: 100 }, (_, i) => versionInput({ name: `skill-${i}`, sourceKey: `github:someone/skills:skills/skill-${i}`, dedupeKey: `skill:skill-${i}` }));
  await saveVersions(e, inputs);
  const items = e.HARNESS_DB.rows("SELECT id, name FROM items WHERE kind = 'skill' ORDER BY name");
  assert.equal(items.length, 100);
  const published = new Map(items.map((it) => [it.id, publish(e, it.id, { revisions: [1], at: '2026-12-01T00:00:00.000Z' })]));
  // count the statements that read advisories
  const db = e.HARNESS_DB;
  const prepare = db.prepare.bind(db);
  let reads = 0;
  db.prepare = (text) => {
    if (/\badvisories\b/.test(text)) reads++;
    return prepare(text);
  };
  const got = await resolve(e, items.map((it) => ({ id: it.id, revision: 1 })));
  assert.equal(reads, 1);
  assert.equal(got.length, 100);
  for (const answer of got) assert.deepEqual(answer.advisories, [published.get(answer.id)]);
  reads = 0;
  const direct = await advisoriesFor(db, items.map((it) => it.id));
  assert.equal(reads, 1);
  assert.equal(direct.size, 100);
  assert.deepEqual(await advisoriesFor(db, []), new Map());
});
