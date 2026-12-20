import assert from 'node:assert/strict';
import { createHash, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Hono } from 'hono';
import { clientRoutes } from '../../api/clients/routes.ts';
import { challenge, randomValue } from '../../api/clients/protocol.ts';
import { relayJwks } from '../../api/relay/routes.ts';
import { base32, fromB64u, signingKeys } from '../../api/relay/keys.ts';
import { ACCOUNT_MIGRATIONS, D1 } from '../harness/env.mjs';

const ID = '01900000-0000-7000-8000-000000000001';
const OTHER = '01900000-0000-7000-8000-000000000002';
const ADA = { id: ID, number: 10000, name: 'Ada', image: null, createdAt: new Date().toISOString() };
const BO = { id: OTHER, number: 10001, name: 'Bo', image: null, createdAt: new Date().toISOString() };
const SITE = 'https://spacering.net';
const LOOPBACK = 'http://127.0.0.1:53682/auth/callback';
const PROFILE = 'profile:read';
const RELAY = 'profile:read relay:host';
const FREE = { hosts: 2, devices: 4, conns: 4, bps: 2097152 };
const PAID = { hosts: 10, devices: 16, conns: 16, bps: 0 };
const REGIONS = {
  v: 1,
  rev: 3,
  regions: [
    {
      id: 'jp',
      name: 'Japan',
      names: { 'zh-CN': '日本', 'zh-TW': '日本', ja: '日本', ko: '일본' },
      api: 'https://spacering.net',
      shellDomain: 'jp.relay.codeg.app',
      nodes: [{ id: 'jp-1', url: 'https://jp-1.relay.codeg.app' }],
    },
  ],
};
const SIX_HOURS = 6 * 60 * 60;
const sqlUser = `INSERT INTO users (id, number, name, email, created_at, updated_at) VALUES (?, ?, ?, ?, '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z')`;
const now = () => Math.floor(Date.now() / 1000);
/** the audit log is written after the answer (later()) */
const settle = () => new Promise((done) => setTimeout(done, 20));

/** Workers Rate Limiting stand-in: a fixed number of calls per key. */
const binding = (limit) => {
  const hits = new Map();
  return { async limit({ key }) { hits.set(key, (hits.get(key) ?? 0) + 1); return { success: hits.get(key) <= limit }; } };
};

/** A signing key as RELAY_SIGNING_KEYS holds it. */
const signingKey = (kid, status) => {
  const { kty, crv, x, d } = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });
  return { kty, crv, x, d, kid, status };
};
const ACTIVE = signingKey('relay-a', 'active');
const NEXT = signingKey('relay-n', 'next');
const RETIRING = signingKey('relay-r', 'retiring');

/** RFC 4648 base32, lowercase, unpadded, written out here apart from the Worker's own. */
const toBase32 = (bytes) => {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let bin = '';
  for (const byte of bytes) bin += byte.toString(2).padStart(8, '0');
  bin = bin.padEnd(Math.ceil(bin.length / 5) * 5, '0');
  return bin.match(/.{5}/g).map((chunk) => alphabet[parseInt(chunk, 2)]).join('');
};

/** A computer's identity, as Codeg keeps it: its key, its ID, and its proof of holding the key. */
function makeHost() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const pk = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url');
  const id = toBase32(createHash('sha256').update(pk).digest().subarray(0, 16));
  return { id, pk: pk.toString('base64url'), sign: (srn, ts, hostId = id) => sign(null, Buffer.from(`codeg-relay/register\n${srn}\n${hostId}\n${ts}`), privateKey).toString('base64url') };
}

async function setup() {
  const DB = new D1(ACCOUNT_MIGRATIONS);
  await DB.prepare(sqlUser).bind(ID, 10000, 'Ada', 'ada@example.com').run();
  await DB.prepare(sqlUser).bind(OTHER, 10001, 'Bo', 'bo@example.com').run();
  const env = {
    DB,
    SITE_URL: SITE,
    BETTER_AUTH_SECRET: 'test-secret',
    CLIENT_LIMIT: binding(100000),
    CLIENT_FLOW_LIMIT: binding(100000),
    RELAY_SIGNING_KEYS: JSON.stringify([ACTIVE, NEXT, RETIRING]),
    RELAY_REGIONS: REGIONS,
    RELAY_TIERS: { free: FREE, paid: PAID },
  };
  let user = ADA;
  const app = new Hono().basePath('/api').route('/', clientRoutes(async () => user));
  const call = (path, init = {}) => app.fetch(new Request(`${SITE}${path}`, init), env);
  const post = (path, body, headers = {}) => call(path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const bearer = (conn) => ({ authorization: `Bearer ${conn.access_token}` });

  /** A login request; for the server client, `over` gives its callback and name. */
  const make = async (over = {}, headers = {}) => {
    const verifier = randomValue();
    const body = { client_id: 'codeg-desktop', redirect_uri: LOOPBACK, response_type: 'code', scope: RELAY, state: randomValue(), code_challenge: await challenge(verifier), code_challenge_method: 'S256', installation_id: randomValue(), platform: 'macos', ...over };
    const response = await post('/api/client/v1/login-requests', body, headers);
    return { response, ...(await response.json()), verifier, body };
  };
  const decide = (flow, decision = 'approve') =>
    post('/api/client/v1/login-requests/decision', { request_id: flow.request_id, decision, expected_srn: user.number }, { origin: SITE, cookie: 'website=test' });
  const exchange = (flow, code, over = {}, headers = {}) =>
    post('/api/client/v1/token', { grant_type: 'authorization_code', client_id: flow.body.client_id, redirect_uri: flow.body.redirect_uri, code, code_verifier: flow.verifier, ...over }, headers);
  /** A Codeg connection for whoever is signed in: the whole desktop sign-in. */
  const connect = async (scope = RELAY) => {
    const flow = await make({ scope });
    const decided = await (await decide(flow)).json();
    const code = new URL(decided.callback_url).searchParams.get('code');
    const res = await exchange(flow, code);
    assert.equal(res.status, 200);
    return res.json();
  };
  const register = (conn, host, over = {}) => {
    const ts = over.ts ?? now();
    return post('/api/client/v1/relay/hosts', { host_id: host.id, host_pk: host.pk, name: 'Studio Mac', ts, sig: host.sign(conn.user.srn, ts), ...over }, bearer(conn));
  };
  const token = (conn, hostId) => post('/api/client/v1/relay/token', { host_id: hostId }, bearer(conn));
  const hosts = async () => (await call('/api/me/relay/hosts')).json();
  const remove = (id, srn = user.number, headers = {}) =>
    call(`/api/me/relay/hosts/${id}`, { method: 'DELETE', headers: { origin: SITE, 'content-type': 'application/json', ...headers }, body: JSON.stringify({ expected_srn: srn }) });
  const rowOf = (hostId) => DB.rows('SELECT * FROM relay_hosts WHERE host_id = ?', hostId)[0];
  return { DB, env, call, post, bearer, make, decide, exchange, connect, register, token, hosts, remove, rowOf, setUser: (next) => { user = next; } };
}

test('registration: the key proven for this account and now; created once, then found', async () => {
  const t = await setup();
  const conn = await t.connect();
  assert.equal(conn.scope, RELAY);
  const host = makeHost();
  const res = await t.register(conn, host);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await res.json(), { host_id: host.id, status: 'created' });
  const again = await t.register(conn, host, { name: 'Studio' });
  assert.deepEqual(await again.json(), { host_id: host.id, status: 'existing' });
  const row = t.rowOf(host.id);
  assert.equal(row.user_id, ID);
  assert.equal(row.name, 'Studio');
  assert.equal(row.host_pk, host.pk);
  assert.equal(row.session_id, conn.connection_id, 'the connection that registered it');
  assert.equal(row.removed_at, null);
  await settle();
  assert.equal(t.DB.rows("SELECT COUNT(*) AS n FROM audit_events WHERE type = 'relay.host_registered'")[0].n, 1, 'only registration, restoration and removal are logged');

  const listed = await t.hosts();
  assert.equal(listed.account_srn, 10000);
  assert.equal(listed.tier, 'free');
  assert.deepEqual(listed.limits, FREE);
  assert.equal(listed.hosts.length, 1);
  assert.deepEqual(Object.keys(listed.hosts[0]).sort(), ['created_at', 'host_id', 'id', 'last_token_at', 'name']);
  assert.equal(listed.hosts[0].name, 'Studio');
  assert.equal((await t.call('/api/me/relay/hosts', { headers: t.bearer(conn) })).status, 403, 'never with a client token');
});

test('registration refuses another key, another account, another ID and a clock far off', async () => {
  const t = await setup();
  const conn = await t.connect();
  const host = makeHost();
  const ts = now();
  const error = async (res) => [res.status, (await res.json()).error];
  assert.deepEqual(await error(await t.register(conn, host, { sig: makeHost().sign(10000, ts), ts })), [400, 'bad_signature']);
  assert.deepEqual(await error(await t.register(conn, host, { sig: host.sign(10001, ts), ts })), [400, 'bad_signature'], 'signed for another account');
  assert.deepEqual(await error(await t.register(conn, host, { sig: host.sign(10000, ts - 1), ts })), [400, 'bad_signature'], 'signed for another moment');
  assert.deepEqual(await error(await t.register(conn, host, { host_id: makeHost().id })), [400, 'host_id_mismatch']);
  assert.deepEqual(await error(await t.register(conn, host, { ts: now() - 301 })), [400, 'stale_timestamp']);
  assert.deepEqual(await error(await t.register(conn, host, { ts: now() + 301 })), [400, 'stale_timestamp']);
  assert.equal((await t.register(conn, host, { ts: now() - 290 })).status, 200);
  assert.equal(t.DB.rows('SELECT COUNT(*) AS n FROM relay_hosts')[0].n, 1);
});

test('registration takes only its own fields, each in its one spelling', async () => {
  const t = await setup();
  const conn = await t.connect();
  const host = makeHost();
  for (const over of [{ host_pk: `${host.pk}=` }, { host_pk: host.pk.slice(1) }, { sig: 'AA' }, { name: '' }, { name: 'a\u202eb' }, { ts: String(now()) }, { host_id: host.id.toUpperCase() }, { extra: 1 }]) {
    const res = await t.register(conn, host, over);
    assert.deepEqual([res.status, (await res.json()).error], [400, 'invalid_request'], JSON.stringify(over));
  }
  // the last character of a 32-byte value carries 2 spare bits, which must be zero
  const last = host.pk.at(-1);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const sloppy = host.pk.slice(0, -1) + alphabet[alphabet.indexOf(last) | 1];
  if (sloppy !== host.pk) assert.equal(fromB64u(sloppy, 32), null);
  assert.equal(t.DB.rows('SELECT COUNT(*) AS n FROM relay_hosts')[0].n, 0);
});

test('a computer registered to one account is taken for another, until that one removes it', async () => {
  const t = await setup();
  const ada = await t.connect();
  const host = makeHost();
  assert.equal((await t.register(ada, host)).status, 200);
  t.setUser(BO);
  const bo = await t.connect();
  const taken = await t.register(bo, host);
  assert.deepEqual([taken.status, await taken.json()], [409, { error: 'host_taken' }]);
  assert.equal((await t.token(bo, host.id)).status, 404, 'nor does it get tokens for it');
  t.setUser(ADA);
  assert.equal((await t.remove(t.rowOf(host.id).id)).status, 200);
  // proven again by its key, it may move to the other account
  t.setUser(BO);
  assert.deepEqual(await (await t.register(bo, host)).json(), { host_id: host.id, status: 'created' });
  assert.equal(t.rowOf(host.id).user_id, OTHER);
  assert.equal(t.rowOf(host.id).removed_at, null);
});

test('the quota: two computers free, more paid; registrations racing cannot pass it', async () => {
  const t = await setup();
  const conn = await t.connect();
  const [a, b, c] = [makeHost(), makeHost(), makeHost()];
  assert.equal((await t.register(conn, a)).status, 200);
  assert.equal((await t.register(conn, b, { name: 'Laptop' })).status, 200);
  const full = await t.register(conn, c);
  assert.equal(full.status, 403);
  const body = await full.json();
  assert.equal(body.error, 'host_limit');
  assert.deepEqual(body.hosts.map((h) => h.host_id).sort(), [a.id, b.id].sort());
  for (const h of body.hosts) {
    assert.deepEqual(Object.keys(h).sort(), ['created_at', 'host_id', 'name']);
    assert.ok(Number.isSafeInteger(h.created_at) && Math.abs(h.created_at - now()) < 60, 'Unix seconds');
  }
  assert.deepEqual(await (await t.register(conn, a)).json(), { host_id: a.id, status: 'existing' }, 'one already there is not counted again');
  t.DB.sqlite.prepare("INSERT INTO relay_plans (user_id, tier, limits, updated_at) VALUES (?, 'paid', NULL, 'x')").run(ID);
  assert.deepEqual(await (await t.register(conn, c)).json(), { host_id: c.id, status: 'created' });
  t.DB.sqlite.prepare(`UPDATE relay_plans SET tier = 'free', limits = '{"hosts":3}' WHERE user_id = ?`).run(ID);
  assert.equal((await t.register(conn, makeHost())).status, 403, 'an override counts as the tier does');

  const fresh = await setup();
  const racer = await fresh.connect();
  const results = await Promise.all(Array.from({ length: 5 }, () => fresh.register(racer, makeHost())));
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 200, 403, 403, 403]);
  assert.equal(fresh.DB.rows('SELECT COUNT(*) AS n FROM relay_hosts WHERE removed_at IS NULL')[0].n, 2);
});

test('removal: a tombstone, the registering connection revoked; back only after signing in again, within the quota', async () => {
  const t = await setup();
  const first = await t.connect();
  const earlier = await t.connect(); // another sign-in from before the removal
  const host = makeHost();
  assert.equal((await t.register(first, host)).status, 200);
  assert.equal((await t.token(first, host.id)).status, 200);
  const id = t.rowOf(host.id).id;

  assert.equal((await t.remove(id, 10000, { origin: 'https://example.com' })).status, 403, 'only from the site');
  assert.equal((await t.remove(id, 10000, t.bearer(first))).status, 403, 'never with a client token');
  assert.equal((await t.remove(id, 10001)).status, 409, 'for the account the page shows');
  assert.equal((await t.remove('not-an-id')).status, 400);
  t.setUser(BO);
  assert.equal((await t.remove(id)).status, 404, 'someone else’s is not found');
  t.setUser(ADA);
  assert.equal(t.rowOf(host.id).removed_at, null);

  const res = await t.remove(id);
  assert.deepEqual([res.status, await res.json()], [200, { ok: true }]);
  assert.notEqual(t.rowOf(host.id).removed_at, null, 'kept, as a tombstone');
  const revoked = (conn) => t.DB.rows('SELECT revoked_at FROM client_sessions WHERE id = ?', conn.connection_id)[0].revoked_at;
  assert.notEqual(revoked(first), null, 'the connection that registered it is revoked');
  assert.equal(revoked(earlier), null, 'other connections stay');
  assert.equal((await t.call('/api/client/v1/me', { headers: t.bearer(first) })).status, 401);
  assert.equal((await t.token(first, host.id)).status, 401);
  assert.deepEqual((await t.hosts()).hosts, []);
  assert.equal((await t.remove(id)).status, 404, 'once');
  await settle();
  const [event] = t.DB.rows("SELECT user_id, data FROM audit_events WHERE type = 'relay.host_removed'");
  assert.deepEqual(JSON.parse(event.data), { host_id: host.id, name: 'Studio Mac' });

  // A connection made before the removal cannot bring it back, nor get a token.
  const removedError = async (res) => [res.status, (await res.json()).error];
  assert.deepEqual(await removedError(await t.register(earlier, host)), [403, 'host_removed']);
  assert.deepEqual(await removedError(await t.token(earlier, host.id)), [403, 'host_removed']);

  // Signed in again since: restored, if the quota has room. The times are set
  // apart by hand, as a test is quicker than a clock tick.
  t.DB.sqlite.prepare("UPDATE relay_hosts SET removed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 minute') WHERE id = ?").run(id);
  const later = await t.connect();
  const other = await t.connect();
  const [b, c] = [makeHost(), makeHost()];
  assert.equal((await t.register(other, b)).status, 200);
  assert.equal((await t.register(other, c)).status, 200);
  assert.deepEqual(await removedError(await t.register(later, host)), [403, 'host_limit'], 'restoring counts against the quota');
  assert.equal((await t.remove(t.rowOf(c.id).id)).status, 200);
  assert.deepEqual(await (await t.register(later, host)).json(), { host_id: host.id, status: 'restored' });
  const row = t.rowOf(host.id);
  assert.equal(row.removed_at, null);
  assert.equal(row.session_id, later.connection_id);
  assert.equal((await t.token(later, host.id)).status, 200);
  await settle();
  assert.equal(t.DB.rows("SELECT COUNT(*) AS n FROM audit_events WHERE type = 'relay.host_restored'")[0].n, 1);
});

test('relay tokens: EdDSA by the active key, the claims of the protocol, the tier’s limits', async () => {
  const t = await setup();
  const conn = await t.connect();
  const host = makeHost();
  await t.register(conn, host);
  const res = await t.token(conn, host.id);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(Object.keys(body).sort(), ['expires_at', 'limits', 'regionsRev', 'tier', 'token'], 'no relay list: the nodes come from the regions');
  const [head, payload, signature] = body.token.split('.');
  const decode = (part) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  assert.deepEqual(decode(head), { alg: 'EdDSA', kid: ACTIVE.kid, typ: 'JWT' });
  const publicKey = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: ACTIVE.x }, format: 'jwk' });
  assert.ok(verify(null, Buffer.from(`${head}.${payload}`), publicKey, Buffer.from(signature, 'base64url')));
  const claims = decode(payload);
  assert.deepEqual(Object.keys(claims).sort(), ['aud', 'exp', 'hid', 'iat', 'iss', 'jti', 'lim', 'sub', 'tier']);
  assert.equal(claims.iss, SITE);
  assert.equal(claims.aud, 'codeg-relay');
  assert.equal(claims.sub, '10000', 'the SRN, in decimal');
  assert.equal(claims.hid, host.id);
  assert.equal(claims.tier, 'free');
  assert.deepEqual(claims.lim, FREE);
  assert.equal(claims.exp - claims.iat, SIX_HOURS, 'six hours, the protocol’s ceiling');
  assert.ok(Math.abs(claims.iat - now()) <= 5);
  assert.match(claims.jti, /^[A-Za-z0-9_-]{22}$/);
  assert.equal(body.expires_at, claims.exp);
  assert.equal(body.tier, 'free');
  assert.deepEqual(body.limits, FREE);
  assert.equal(body.regionsRev, REGIONS.rev);
  assert.ok(Math.abs(body.expires_at - now() - SIX_HOURS) <= 5);
  assert.notEqual(t.rowOf(host.id).last_token_at, null);
  assert.notEqual((await (await t.token(conn, host.id)).json()).token.split('.')[1], payload, 'each token its own');

  t.DB.sqlite.prepare(`INSERT INTO relay_plans (user_id, tier, limits, updated_at) VALUES (?, 'paid', '{"devices":32,"other":1}', 'x')`).run(ID);
  const paid = await (await t.token(conn, host.id)).json();
  assert.equal(paid.tier, 'paid');
  assert.deepEqual(paid.limits, { ...PAID, devices: 32 });
  assert.deepEqual(decode(paid.token.split('.')[1]).lim, { ...PAID, devices: 32 });
  assert.deepEqual(await (await t.hosts()).limits, { ...PAID, devices: 32 });

  // never a registration, nor someone else's computer
  const unknown = await t.token(conn, makeHost().id);
  assert.deepEqual([unknown.status, await unknown.json()], [404, { error: 'host_not_registered' }]);
  assert.equal(t.DB.rows('SELECT COUNT(*) AS n FROM relay_hosts')[0].n, 1);
  assert.equal((await t.token(conn, 'not-a-host-id')).status, 400);
  // regions not set up, or broken: no token either, rather than one Codeg
  // would hold against a list it cannot have
  for (const broken of [undefined, '', { ...REGIONS, rev: 0 }]) {
    t.env.RELAY_REGIONS = broken;
    const res = await t.token(conn, host.id);
    assert.deepEqual([res.status, await res.json()], [503, { error: 'unavailable' }], JSON.stringify(broken));
  }
  t.env.RELAY_REGIONS = JSON.stringify(REGIONS);
  assert.equal((await (await t.token(conn, host.id)).json()).regionsRev, REGIONS.rev, 'as JSON text too (.dev.vars)');
  // keys not set up: nothing is signed
  t.env.RELAY_SIGNING_KEYS = '';
  assert.equal((await t.token(conn, host.id)).status, 503);
});

test('the regions: public, cached a minute, as validated; 503 while missing or broken', async () => {
  const t = await setup();
  const res = await t.call('/api/client/v1/relay/regions');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'public, max-age=60');
  assert.match(res.headers.get('content-type'), /^application\/json/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(await res.json(), REGIONS);
  assert.equal((await t.call('/api/client/v1/relay/regions', { method: 'HEAD' })).status, 200);
  // what it serves is rebuilt from the fields the format defines
  t.env.RELAY_REGIONS = JSON.stringify({ ...REGIONS, note: 'x', regions: [{ ...REGIONS.regions[0], retired: false, extra: 1 }] });
  assert.deepEqual(await (await t.call('/api/client/v1/relay/regions')).json(), REGIONS);
  t.env.RELAY_REGIONS = { ...REGIONS, regions: [{ ...REGIONS.regions[0], retired: true }] };
  assert.equal((await (await t.call('/api/client/v1/relay/regions')).json()).regions[0].retired, true);
  for (const broken of [undefined, '', 'not json', { ...REGIONS, v: 2 }]) {
    t.env.RELAY_REGIONS = broken;
    const refused = await t.call('/api/client/v1/relay/regions');
    assert.deepEqual([refused.status, await refused.json()], [503, { error: 'unavailable' }], JSON.stringify(broken));
    assert.equal(refused.headers.get('cache-control'), 'no-store', 'a refusal is not kept');
  }
});

test('the per-address limit spares the calls a region proxy forwards, and only those', async () => {
  const t = await setup();
  const conn = await t.connect();
  // through a proxy every computer in a region shares the node's address: say it is spent
  t.env.CLIENT_LIMIT = binding(0);
  const host = makeHost();
  assert.equal((await t.register(conn, host)).status, 200);
  assert.equal((await t.token(conn, host.id)).status, 200);
  assert.equal((await t.call('/api/client/v1/relay/regions')).status, 200);
  for (const path of ['/api/client/v1/me', '/api/me/relay/hosts', '/api/me/clients', '/api/client/v1/relay/regions/x', '/api/client/v1/relay/tokens']) {
    assert.equal((await t.call(path, { headers: t.bearer(conn) })).status, 429, path);
  }
  assert.equal((await t.make()).response.status, 429, 'sign-in requests still count per address');
  // the per-account limit still holds
  for (let i = 1; i < 30; i++) assert.equal((await t.token(conn, host.id)).status, 200);
  assert.equal((await t.token(conn, host.id)).status, 429);
});

test('relay tokens: 30 a minute per account', async () => {
  const t = await setup();
  const conn = await t.connect();
  const host = makeHost();
  await t.register(conn, host);
  for (let i = 0; i < 30; i++) assert.equal((await t.token(conn, host.id)).status, 200);
  const limited = await t.token(conn, host.id);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('retry-after'), '60');
});

test('a connection without relay:host gets insufficient_scope; other credentials get nothing', async () => {
  const t = await setup();
  const old = await t.connect(PROFILE);
  assert.equal(old.scope, PROFILE);
  const me = await (await t.call('/api/client/v1/me', { headers: t.bearer(old) })).json();
  assert.equal(me.scope, PROFILE);
  const host = makeHost();
  for (const res of [await t.register(old, host), await t.token(old, host.id)]) {
    assert.deepEqual([res.status, await res.json()], [403, { error: 'insufficient_scope' }]);
  }
  const conn = await t.connect();
  assert.equal((await (await t.call('/api/client/v1/me', { headers: t.bearer(conn) })).json()).scope, RELAY);
  assert.equal((await t.post('/api/client/v1/relay/token', { host_id: host.id })).status, 401, 'no token');
  assert.equal((await t.post('/api/client/v1/relay/token', { host_id: host.id }, { ...t.bearer(conn), cookie: 'website=test' })).status, 401, 'never with a cookie');
  assert.equal((await t.post('/api/client/v1/relay/token', { host_id: host.id }, { authorization: `Bearer ${randomValue()}` })).status, 401);
  assert.equal(t.DB.rows('SELECT COUNT(*) AS n FROM relay_hosts')[0].n, 0);
});

test('the JWKS publishes the public half of every key; a key set that is not whole publishes nothing', async () => {
  const res = relayJwks({ RELAY_SIGNING_KEYS: JSON.stringify([ACTIVE, NEXT, RETIRING]) });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'public, max-age=300');
  const text = await res.text();
  const { keys } = JSON.parse(text);
  assert.deepEqual(keys, [ACTIVE, NEXT, RETIRING].map(({ x, kid }) => ({ kty: 'OKP', crv: 'Ed25519', x, kid, alg: 'EdDSA', use: 'sig' })));
  for (const k of [ACTIVE, NEXT, RETIRING]) assert.ok(!text.includes(k.d), 'no private key');
  const broken = [
    '',
    'not json',
    JSON.stringify([NEXT]),
    JSON.stringify([ACTIVE, { ...NEXT, status: 'active' }]),
    JSON.stringify([ACTIVE, { ...NEXT, kid: ACTIVE.kid }]),
    JSON.stringify([{ ...ACTIVE, x: 'short' }]),
    JSON.stringify([{ ...ACTIVE, status: 'old' }]),
    JSON.stringify([{ ...ACTIVE, crv: 'X25519' }]),
  ];
  for (const value of broken) {
    assert.equal(relayJwks({ RELAY_SIGNING_KEYS: value }).status, 503, value);
    assert.throws(() => signingKeys(value));
  }
});

test('host IDs: RFC 4648 base32, lowercase and unpadded', () => {
  const vectors = { '': '', f: 'my', fo: 'mzxq', foo: 'mzxw6', foob: 'mzxw6yq', fooba: 'mzxw6ytb', foobar: 'mzxw6ytboi' };
  for (const [input, output] of Object.entries(vectors)) assert.equal(base32(new TextEncoder().encode(input)), output);
  const bytes = new Uint8Array(16).map((_, i) => i * 17);
  assert.equal(base32(bytes), toBase32(bytes));
  assert.equal(base32(bytes).length, 26);
});

test('server instances: any http(s) origin at /srn-callback/, the code in the fragment, a refusal goes nowhere', async () => {
  const t = await setup();
  const CALLBACK = 'http://192.168.1.5:3080/srn-callback/';
  const server = (over = {}) => ({ client_id: 'codeg-server', redirect_uri: CALLBACK, platform: 'linux', device_name: 'nas', ...over });
  const flow = await t.make(server());
  assert.equal(flow.response.status, 200);
  const presented = await (await t.post('/api/client/v1/login-requests/lookup', { request_id: flow.request_id })).json();
  assert.equal(presented.scope, RELAY);
  assert.deepEqual(presented.client, { name: 'Codeg Server', type: 'server', origin: 'http://192.168.1.5:3080', device_name: 'nas' });
  const decided = await t.decide(flow);
  assert.equal(decided.status, 200);
  const callback = new URL((await decided.json()).callback_url);
  assert.equal(`${callback.origin}${callback.pathname}`, CALLBACK);
  assert.equal(callback.search, '', 'nothing in the query, which reaches the instance’s logs');
  const answer = new URLSearchParams(callback.hash.slice(1));
  assert.equal(answer.get('state'), flow.body.state);
  const code = answer.get('code');
  assert.equal((await t.exchange(flow, code, { redirect_uri: 'http://192.168.1.6:3080/srn-callback/' })).status, 400, 'another instance');
  assert.equal((await t.exchange(flow, code, { client_id: 'codeg-desktop' })).status, 400, 'another client');
  assert.equal((await t.exchange(flow, code, {}, { authorization: 'Basic eDp5' })).status, 401, 'a public client sends no credentials');
  const res = await t.exchange(flow, code);
  assert.equal(res.status, 200);
  const conn = await res.json();
  assert.equal(conn.scope, RELAY);
  const [listed] = (await (await t.call('/api/me/clients')).json()).clients;
  assert.equal(listed.client_type, 'server');
  assert.equal(listed.client_origin, 'http://192.168.1.5:3080');
  assert.equal(listed.device_name, 'nas');
  // the same relay hosting as a desktop
  assert.equal((await t.register(conn, makeHost())).status, 200);

  for (const redirect of [
    'http://192.168.1.5:3080/srn-callback', 'http://192.168.1.5:3080/srn-callback/?x=1', 'http://192.168.1.5:3080/srn-callback/#x',
    'http://user:pw@192.168.1.5:3080/srn-callback/', 'http://192.168.1.5:3080/other/', 'http://192.168.1.5:3080/srn-callback/x',
    'ftp://192.168.1.5/srn-callback/', 'codeg://x/srn-callback/', 'HTTP://Codeg.Example.com/srn-callback/', 'https://codeg.example.com:443/srn-callback/',
    'http://192.168.1.5:3080/./srn-callback/', 'http://192.168.1.5:3080//srn-callback/', LOOPBACK, `https://${'a'.repeat(500)}.example/srn-callback/`,
  ]) {
    assert.equal((await t.make(server({ redirect_uri: redirect }))).response.status, 400, redirect);
  }
  for (const redirect of ['https://codeg.example.com/srn-callback/', 'http://[::1]:3080/srn-callback/', 'http://localhost:3080/srn-callback/']) {
    assert.equal((await t.make(server({ redirect_uri: redirect }))).response.status, 200, redirect);
  }
  const { device_name: _unnamed, ...unnamed } = server();
  assert.equal((await t.make(unnamed)).response.status, 400, 'an instance names itself');
  assert.equal((await t.make(server(), { authorization: 'Basic eDp5' })).response.status, 401, 'a public client sends no credentials');

  const refused = await t.make(server());
  const denied = await t.decide(refused, 'deny');
  assert.deepEqual([denied.status, await denied.json()], [200, { callback_url: null }]);
  assert.equal(t.DB.rows('SELECT status FROM client_login_requests WHERE request_id = ?', refused.request_id)[0].status, 'denied');
  assert.equal((await t.decide(refused)).status, 409);

  // The schema keeps the server client to its one ID and path, without a secret.
  const insert = (id, uri, secret) => t.DB.prepare("INSERT INTO client_registrations (client_id,client_type,name,redirect_uri,secret_hash,created_at,updated_at) VALUES (?,'server','X',?,?,'x','x')").bind(id, uri, secret).run();
  await assert.rejects(insert('codeg-server-x', '/srn-callback/', null));
  await assert.rejects(insert('codeg-server', '/srn-callback/', 'h'));
});

test('the migration keeps every connection, request and registration, and their references', () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  // the database as 0004 found it (later migrations have their own tests)
  const files = readdirSync(ACCOUNT_MIGRATIONS).filter((f) => f.endsWith('.sql')).sort();
  files.splice(files.indexOf('0004_relay.sql') + 1);
  assert.equal(files.at(-1), '0004_relay.sql');
  for (const f of files.slice(0, -1)) sqlite.exec(readFileSync(new URL(f, ACCOUNT_MIGRATIONS), 'utf8'));
  sqlite.prepare(sqlUser).run(ID, 10000, 'Ada', 'ada@example.com');
  sqlite.exec(`INSERT INTO client_registrations (client_id,client_type,owner_user_id,name,redirect_uri,secret_hash,created_at,updated_at)
    VALUES ('codeg-web-${'w'.repeat(16)}','web','${ID}','Codeg','https://codeg.example.com/auth/srn/callback','h','x','x')`);
  sqlite.exec(`INSERT INTO client_login_requests (id,request_id,client_id,registration_revision,secret_version,registration_redirect_uri,grant_kind,scope,redirect_uri,state,code_challenge,challenge_method,installation_id,platform,expires_at,created_at)
    VALUES ('q1','r1','codeg-desktop',1,1,'http://127.0.0.1/auth/callback','srn-desktop-code-v1','profile:read','${LOOPBACK}','s','c','S256','i','macos','x','x')`);
  sqlite.exec(`INSERT INTO client_sessions (id,user_id,client_id,grant_kind,scope,installation_id,platform,device_name,token_hash,source_request_id,created_at,last_used_at,renewed_at,expires_at)
    VALUES ('s1','${ID}','codeg-desktop','srn-desktop-code-v1','profile:read','i','macos','Mac','t1','q1','a','b','c','d')`);
  // (rows as plain objects: node:sqlite gives them no prototype)
  const before = (table) => sqlite.prepare(`SELECT * FROM ${table} ORDER BY 1`).all().map((row) => ({ ...row }));
  const registrations = before('client_registrations');
  const requests = before('client_login_requests');
  const sessions = before('client_sessions');
  // D1 runs a migration as one transaction
  sqlite.exec('BEGIN');
  sqlite.exec(readFileSync(new URL(files.at(-1), ACCOUNT_MIGRATIONS), 'utf8'));
  sqlite.exec('COMMIT');
  assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check').all(), []);
  assert.deepEqual(before('client_registrations').filter((r) => r.client_id !== 'codeg-server'), registrations);
  assert.deepEqual(before('client_login_requests'), requests);
  assert.deepEqual(before('client_sessions'), sessions.map((s) => ({ ...s, client_origin: null })));
  assert.deepEqual({ ...sqlite.prepare("SELECT client_type, redirect_uri, secret_hash FROM client_registrations WHERE client_id = 'codeg-server'").get() }, { client_type: 'server', redirect_uri: '/srn-callback/', secret_hash: null });
  const indexes = sqlite.prepare("SELECT name FROM sqlite_master WHERE type IN ('index', 'trigger') AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
  for (const name of ['client_login_requests_expiry', 'client_registrations_owner', 'client_sessions_expiry', 'client_sessions_user', 'relay_hosts_user']) assert.ok(indexes.includes(name), name);
  assert.throws(() => sqlite.exec("UPDATE client_sessions SET scope = 'profile:read files:read'"));
  sqlite.exec(`UPDATE client_sessions SET scope = '${RELAY}'`);
  // an account's deletion takes its computers and plan with it
  sqlite.exec(`INSERT INTO relay_hosts (id,user_id,host_id,host_pk,name,created_at) VALUES ('h1','${ID}','${'a'.repeat(26)}','pk','Mac','x')`);
  assert.throws(() => sqlite.exec(`INSERT INTO relay_plans (user_id,tier,limits,updated_at) VALUES ('${ID}','gold',NULL,'x')`));
  assert.throws(() => sqlite.exec(`INSERT INTO relay_plans (user_id,tier,limits,updated_at) VALUES ('${ID}','paid','{not json','x')`));
  sqlite.exec(`INSERT INTO relay_plans (user_id,tier,updated_at) VALUES ('${ID}','paid','x')`);
  sqlite.exec(`DELETE FROM users WHERE id = '${ID}'`);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM relay_hosts').get().n, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM relay_plans').get().n, 0);
});
