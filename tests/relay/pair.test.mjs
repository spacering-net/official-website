import assert from 'node:assert/strict';
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Hono } from 'hono';
import { clientRoutes } from '../../api/clients/routes.ts';
import { challenge, randomValue } from '../../api/clients/protocol.ts';
import { relayJwks } from '../../api/relay/routes.ts';
import { noiseBound, smallOrder } from '../../api/relay/keys.ts';
import { ACCOUNT_MIGRATIONS, D1 } from '../harness/env.mjs';

// The Codeg mobile app's side of SpaceRing: its sign-in (the `mobile` client,
// scope relay:pair, callback https://codeg.app/srn/callback with the answer in
// the fragment), the computers a Codeg reports its Noise key for, the list the
// app reads and the pairing tickets it asks for.

const ID = '01900000-0000-7000-8000-000000000001';
const OTHER = '01900000-0000-7000-8000-000000000002';
const ADA = { id: ID, number: 10000, name: 'Ada', image: null, createdAt: new Date().toISOString() };
const BO = { id: OTHER, number: 10001, name: 'Bo', image: null, createdAt: new Date().toISOString() };
const SITE = 'https://spacering.net';
const LOOPBACK = 'http://127.0.0.1:53682/auth/callback';
const MOBILE_CALLBACK = 'https://codeg.app/srn/callback';
const PROFILE = 'profile:read';
const RELAY = 'profile:read relay:host';
const PAIR = 'profile:read relay:pair';
const REGIONS = {
  v: 1,
  rev: 3,
  regions: [{ id: 'jp', name: 'Japan', api: 'https://spacering.net', shellDomain: 'jp.relay.codeg.app', nodes: [{ id: 'jp-1', url: 'https://jp-1.relay.codeg.app' }] }],
};
const sqlUser = `INSERT INTO users (id, number, name, email, created_at, updated_at) VALUES (?, ?, ?, ?, '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z')`;
const now = () => Math.floor(Date.now() / 1000);
const decode = (part) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
const error = async (res) => [res.status, (await res.json()).error];

/** Workers Rate Limiting stand-in: a fixed number of calls per key. */
const binding = (limit) => {
  const hits = new Map();
  return { async limit({ key }) { hits.set(key, (hits.get(key) ?? 0) + 1); return { success: hits.get(key) <= limit }; } };
};

const signingKey = (kid, status) => {
  const { kty, crv, x, d } = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });
  return { kty, crv, x, d, kid, status };
};
const ACTIVE = signingKey('relay-a', 'active');
const NEXT = signingKey('relay-n', 'next');

const toBase32 = (bytes) => {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let bin = '';
  for (const byte of bytes) bin += byte.toString(2).padStart(8, '0');
  bin = bin.padEnd(Math.ceil(bin.length / 5) * 5, '0');
  return bin.match(/.{5}/g).map((chunk) => alphabet[parseInt(chunk, 2)]).join('');
};
const x25519 = () => Buffer.from(generateKeyPairSync('x25519').publicKey.export({ format: 'jwk' }).x, 'base64url');

/**
 * A computer's identity, as Codeg keeps it: its Ed25519 key and ID, its
 * proof of holding the key, and its Noise static key with the signature
 * binding it to that identity (the protocol's section 9.2).
 */
function makeHost() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const pk = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url');
  const id = toBase32(createHash('sha256').update(pk).digest().subarray(0, 16));
  const noisePk = x25519();
  const bind = (key) => sign(null, Buffer.concat([Buffer.from('codeg-relay/noise\n'), key]), privateKey).toString('base64url');
  return {
    id,
    pk: pk.toString('base64url'),
    noise: { noise_pk: noisePk.toString('base64url'), noise_sig: bind(noisePk) },
    bind,
    sign: (srn, ts) => sign(null, Buffer.from(`codeg-relay/register\n${srn}\n${id}\n${ts}`), privateKey).toString('base64url'),
  };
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
    RELAY_SIGNING_KEYS: JSON.stringify([ACTIVE, NEXT]),
    RELAY_REGIONS: REGIONS,
    RELAY_TIERS: { free: { hosts: 3 }, paid: {} },
  };
  let user = ADA;
  const app = new Hono().basePath('/api').route('/', clientRoutes(async () => user));
  const call = (path, init = {}) => app.fetch(new Request(`${SITE}${path}`, init), env);
  const post = (path, body, headers = {}) => call(path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const bearer = (conn) => ({ authorization: `Bearer ${conn.access_token}` });

  const make = async (over = {}, headers = {}) => {
    const verifier = randomValue();
    const body = { client_id: 'codeg-desktop', redirect_uri: LOOPBACK, response_type: 'code', scope: RELAY, state: randomValue(), code_challenge: await challenge(verifier), code_challenge_method: 'S256', installation_id: randomValue(), platform: 'macos', ...over };
    const response = await post('/api/client/v1/login-requests', body, headers);
    return { response, ...(await response.json()), verifier, body };
  };
  /** The mobile app's request: its client, callback, scope and the phone's name. */
  const mobile = (over = {}, headers = {}) => make({ client_id: 'codeg-mobile', redirect_uri: MOBILE_CALLBACK, scope: PAIR, platform: 'ios', device_name: 'Ada’s iPhone', ...over }, headers);
  const decide = (flow, decision = 'approve') =>
    post('/api/client/v1/login-requests/decision', { request_id: flow.request_id, decision, expected_srn: user.number }, { origin: SITE, cookie: 'website=test' });
  const exchange = (flow, code, over = {}, headers = {}) =>
    post('/api/client/v1/token', { grant_type: 'authorization_code', client_id: flow.body.client_id, redirect_uri: flow.body.redirect_uri, code, code_verifier: flow.verifier, ...over }, headers);
  /** The code from an approval, wherever the client's kind carries it. */
  const codeOf = (url) => url.searchParams.get('code') ?? new URLSearchParams(url.hash.slice(1)).get('code');
  const finish = async (flow) => {
    const decided = await (await decide(flow)).json();
    const res = await exchange(flow, codeOf(new URL(decided.callback_url)));
    assert.equal(res.status, 200);
    return res.json();
  };
  /** A desktop Codeg's connection (relay:host by default), or the mobile app's. */
  const connect = async (scope = RELAY) => finish(await make({ scope }));
  const connectMobile = async (over = {}) => finish(await mobile(over));

  const register = (conn, host) => {
    const ts = now();
    return post('/api/client/v1/relay/hosts', { host_id: host.id, host_pk: host.pk, name: 'Studio Mac', ts, sig: host.sign(conn.user.srn, ts) }, bearer(conn));
  };
  const token = (conn, hostId, over = {}) => post('/api/client/v1/relay/token', { host_id: hostId, ...over }, bearer(conn));
  const list = (conn, headers = {}) => call('/api/client/v1/relay/hosts', { headers: { ...bearer(conn), ...headers } });
  const ticket = (conn, hostId, over = {}, headers = {}) =>
    post('/api/client/v1/relay/pair-ticket', { host_id: hostId, device_pk: x25519().toString('base64url'), ...over }, { ...bearer(conn), ...headers });
  const rowOf = (hostId) => ({ ...DB.rows('SELECT * FROM relay_hosts WHERE host_id = ?', hostId)[0] });
  return { DB, env, call, post, bearer, make, mobile, decide, exchange, connect, connectMobile, register, token, list, ticket, rowOf, setUser: (next) => { user = next; } };
}

test('the mobile app signs in: its HTTPS callback, the answer in the fragment, the phone named, relay:pair', async () => {
  const t = await setup();
  const flow = await t.mobile();
  assert.equal(flow.response.status, 200);
  const presented = await (await t.post('/api/client/v1/login-requests/lookup', { request_id: flow.request_id })).json();
  assert.equal(presented.scope, PAIR);
  assert.deepEqual(presented.client, { name: 'Codeg Mobile', type: 'mobile', origin: null, device_name: 'Ada’s iPhone' });

  const decided = await t.decide(flow);
  assert.equal(decided.status, 200);
  const callback = new URL((await decided.json()).callback_url);
  assert.equal(`${callback.origin}${callback.pathname}`, MOBILE_CALLBACK);
  assert.equal(callback.search, '', 'nothing in the query, which would reach codeg.app’s logs');
  const answer = new URLSearchParams(callback.hash.slice(1));
  assert.deepEqual([...answer.keys()].sort(), ['code', 'state']);
  assert.equal(answer.get('state'), flow.body.state);
  const code = answer.get('code');
  assert.equal((await t.exchange(flow, code, { redirect_uri: 'codeg-mobile://srn-callback' })).status, 400, 'another callback');
  assert.equal((await t.exchange(flow, code, { client_id: 'codeg-desktop' })).status, 400, 'another client');
  assert.equal((await t.exchange(flow, code, {}, { authorization: 'Basic eDp5' })).status, 401, 'a public client sends no credentials');
  const res = await t.exchange(flow, code);
  assert.equal(res.status, 200);
  const conn = await res.json();
  assert.equal(conn.scope, PAIR);
  assert.deepEqual(conn.user, { srn: 10000, name: 'Ada', image: null });
  const me = await (await t.call('/api/client/v1/me', { headers: t.bearer(conn) })).json();
  assert.equal(me.scope, PAIR);

  // the console lists it as the phone it is, and can disconnect it
  const [listed] = (await (await t.call('/api/me/clients')).json()).clients;
  assert.equal(listed.client_type, 'mobile');
  assert.equal(listed.client_name, 'Codeg Mobile');
  assert.equal(listed.client_origin, null);
  assert.equal(listed.device_name, 'Ada’s iPhone');
  assert.equal(listed.platform, 'ios');
  assert.equal(listed.status, 'active');
  const revoked = await t.call(`/api/me/clients/${conn.connection_id}`, { method: 'DELETE', headers: { origin: SITE, 'content-type': 'application/json' }, body: JSON.stringify({ expected_srn: 10000 }) });
  assert.equal(revoked.status, 200);
  assert.equal((await t.call('/api/client/v1/me', { headers: t.bearer(conn) })).status, 401);

  // A refusal goes back to the app too, its address being fixed: in the fragment.
  const refused = await t.mobile();
  const denied = await t.decide(refused, 'deny');
  assert.equal(denied.status, 200);
  const deniedUrl = new URL((await denied.json()).callback_url);
  assert.equal(`${deniedUrl.origin}${deniedUrl.pathname}`, MOBILE_CALLBACK);
  assert.equal(deniedUrl.search, '');
  assert.deepEqual(Object.fromEntries(new URLSearchParams(deniedUrl.hash.slice(1))), { error: 'access_denied', state: refused.body.state });
  assert.equal((await t.decide(refused)).status, 409);
});

test('the mobile client takes only its callback, its scope and a device name; no other client gets relay:pair', async () => {
  const t = await setup();
  for (const redirect of [
    'codeg-mobile://srn-callback', 'http://codeg.app/srn/callback', 'https://codeg.app/srn/callback/', 'https://codeg.app/srn/callback?x=1',
    'https://codeg.app/srn/callback#x', 'https://www.codeg.app/srn/callback', 'https://CODEG.app/srn/callback', 'https://codeg.app:443/srn/callback',
    'https://codeg.app/srn/Callback', LOOPBACK, 'https://codeg.app.example.com/srn/callback',
  ]) {
    assert.equal((await t.mobile({ redirect_uri: redirect })).response.status, 400, redirect);
  }
  for (const scope of [PROFILE, RELAY, 'profile:read relay:pair relay:host', 'relay:pair']) {
    assert.equal((await t.mobile({ scope })).response.status, 400, scope);
  }
  const { device_name: _unnamed, ...unnamed } = (await t.mobile()).body;
  assert.equal((await t.make(unnamed)).response.status, 400, 'the phone names itself');
  assert.equal((await t.mobile({ device_name: 'a\u202eb' })).response.status, 400);
  assert.equal((await t.mobile({}, { authorization: 'Basic eDp5' })).response.status, 401, 'a public client sends no credentials');
  // Desktop and server Codeg host computers; they never get to pair with them.
  assert.equal((await t.make({ scope: PAIR })).response.status, 400, 'desktop');
  assert.equal((await t.make({ client_id: 'codeg-server', redirect_uri: 'https://codeg.example.com/srn-callback/', device_name: 'nas', scope: PAIR })).response.status, 400, 'server');
  assert.equal((await t.make({ client_id: 'codeg-desktop', redirect_uri: MOBILE_CALLBACK, scope: PAIR })).response.status, 400, 'nor at the app’s callback');

  // A development build of the app is a client of its own, once registered.
  assert.equal((await t.mobile({ client_id: 'codeg-mobile-dev' })).response.status, 401);
  t.DB.sqlite.exec(`INSERT INTO client_registrations (client_id,client_type,name,redirect_uri,created_at,updated_at) VALUES ('codeg-mobile-dev','mobile','Codeg Mobile Dev','${MOBILE_CALLBACK}','x','x')`);
  const dev = await t.mobile({ client_id: 'codeg-mobile-dev' });
  assert.equal(dev.response.status, 200);
  const devCode = new URLSearchParams(new URL((await (await t.decide(dev)).json()).callback_url).hash.slice(1)).get('code');
  assert.equal((await t.exchange(dev, devCode, { client_id: 'codeg-mobile' })).status, 400, 'not the release build’s code');
  assert.equal((await (await t.exchange(dev, devCode)).json()).scope, PAIR);

  // The schema keeps the kind to its IDs and its one address, without a secret,
  // and relay:pair to the mobile grant, both ways.
  const insert = (id, type, uri, secret) => t.DB.prepare('INSERT INTO client_registrations (client_id,client_type,name,redirect_uri,secret_hash,created_at,updated_at) VALUES (?,?,?,?,?,?,?)').bind(id, type, 'X', uri, secret, 'x', 'x').run();
  await assert.rejects(insert('codeg-mobile-x', 'mobile', 'codeg-mobile://srn-callback', null));
  await assert.rejects(insert('codeg-mobile-x', 'mobile', MOBILE_CALLBACK, 'h'));
  await assert.rejects(insert('codeg-phone', 'mobile', MOBILE_CALLBACK, null));
  await assert.rejects(insert('codeg-mobile-x', 'desktop', 'http://127.0.0.1/auth/callback', null));
  const session = (grant, scope) => t.DB.prepare(`INSERT INTO client_sessions (id,user_id,client_id,grant_kind,scope,installation_id,platform,token_hash,source_request_id,created_at,last_used_at,renewed_at,expires_at)
    VALUES (?,?,?,?,?,'i','ios',?,?,'a','b','c','d')`).bind(randomValue(), ID, 'codeg-mobile', grant, scope, randomValue(), randomValue()).run();
  await assert.rejects(session('srn-mobile-code-v1', RELAY));
  await assert.rejects(session('srn-mobile-code-v1', PROFILE));
  await assert.rejects(session('srn-desktop-code-v1', PAIR));
  await session('srn-mobile-code-v1', PAIR);
});

test('hosting and pairing are apart: relay:host registers and gets tokens, relay:pair lists and gets tickets', async () => {
  const t = await setup();
  const desktop = await t.connect();
  const phone = await t.connectMobile();
  const old = await t.connect(PROFILE);
  const host = makeHost();
  assert.equal((await t.register(desktop, host)).status, 200);
  assert.equal((await t.token(desktop, host.id, host.noise)).status, 200);
  const scopeError = [403, 'insufficient_scope'];
  assert.deepEqual(await error(await t.register(phone, makeHost())), scopeError, 'the app registers no computer');
  assert.deepEqual(await error(await t.token(phone, host.id)), scopeError, 'nor gets a relay token');
  assert.deepEqual(await error(await t.list(desktop)), scopeError, 'a computer lists no computers');
  assert.deepEqual(await error(await t.ticket(desktop, host.id)), scopeError, 'nor gets a pairing ticket');
  assert.deepEqual(await error(await t.list(old)), scopeError);
  assert.deepEqual(await error(await t.ticket(old, host.id)), scopeError);
  assert.equal((await t.list(phone)).status, 200);
  assert.equal((await t.ticket(phone, host.id)).status, 200);
  // without a connection's token, or with a cookie besides: nothing
  const none = { access_token: '' };
  assert.deepEqual(await error(await t.call('/api/client/v1/relay/hosts')), [401, 'invalid_token']);
  assert.deepEqual(await error(await t.ticket(none, host.id)), [401, 'invalid_token']);
  assert.deepEqual(await error(await t.list(phone, { cookie: 'website=test' })), [401, 'invalid_token']);
  assert.deepEqual(await error(await t.ticket(phone, host.id, {}, { cookie: 'website=test' })), [401, 'invalid_token']);
  assert.deepEqual(await error(await t.ticket({ access_token: randomValue() }, host.id)), [401, 'invalid_token']);
  // a revoked app connection is done with
  await t.post('/api/client/v1/logout', {}, t.bearer(phone));
  assert.deepEqual(await error(await t.list(phone)), [401, 'invalid_token']);
  assert.deepEqual(await error(await t.ticket(phone, host.id)), [401, 'invalid_token']);
});

test('relay tokens record the Noise key once its binding checks out, and the region; without them nothing changes', async () => {
  const t = await setup();
  const conn = await t.connect();
  const host = makeHost();
  await t.register(conn, host);
  assert.equal((await t.token(conn, host.id)).status, 200, 'an older Codeg sends neither');
  assert.deepEqual([t.rowOf(host.id).noise_pk, t.rowOf(host.id).noise_sig, t.rowOf(host.id).region], [null, null, null]);

  const res = await t.token(conn, host.id, { ...host.noise, region: 'jp' });
  assert.equal(res.status, 200);
  assert.ok((await res.json()).token);
  let row = t.rowOf(host.id);
  assert.deepEqual([row.noise_pk, row.noise_sig, row.region], [host.noise.noise_pk, host.noise.noise_sig, 'jp']);
  assert.equal((await t.token(conn, host.id)).status, 200);
  assert.deepEqual(t.rowOf(host.id), { ...row, last_token_at: t.rowOf(host.id).last_token_at }, 'absent: left as they were');
  assert.equal((await t.token(conn, host.id, { region: 'us-2' })).status, 200);
  row = t.rowOf(host.id);
  assert.deepEqual([row.noise_pk, row.region], [host.noise.noise_pk, 'us-2'], 'each part on its own');
  const newKey = x25519();
  assert.equal((await t.token(conn, host.id, { noise_pk: newKey.toString('base64url'), noise_sig: host.bind(newKey) })).status, 200);
  assert.equal(t.rowOf(host.id).noise_pk, newKey.toString('base64url'), 'a new Noise key replaces the old');
  row = t.rowOf(host.id);

  // a binding that does not check out with the registered key: refused, nothing stored, no token
  const other = makeHost();
  const before = { ...row };
  for (const noise of [
    other.noise, // another computer's key and signature
    { noise_pk: host.noise.noise_pk, noise_sig: other.noise.noise_sig },
    { noise_pk: x25519().toString('base64url'), noise_sig: host.noise.noise_sig }, // signed for another key
  ]) {
    assert.deepEqual(await error(await t.token(conn, host.id, { ...noise, region: 'kr' })), [400, 'bad_noise_binding'], JSON.stringify(noise));
  }
  assert.deepEqual(t.rowOf(host.id), before);
  // the key and the signature together, each in its one spelling; a region's ID shape
  const small = Buffer.alloc(32);
  for (const over of [
    { noise_pk: host.noise.noise_pk },
    { noise_sig: host.noise.noise_sig },
    { noise_pk: host.noise.noise_pk, noise_sig: null },
    { noise_pk: host.noise.noise_pk.slice(1), noise_sig: host.noise.noise_sig },
    { noise_pk: host.noise.noise_pk, noise_sig: `${host.noise.noise_sig}=` },
    { noise_pk: small.toString('base64url'), noise_sig: host.bind(small) },
    { region: 'JP' }, { region: '' }, { region: 'a'.repeat(33) }, { region: 'jp.1' }, { region: 1 }, { region: null },
    { extra: 1 },
  ]) {
    assert.deepEqual(await error(await t.token(conn, host.id, over)), [400, 'invalid_request'], JSON.stringify(over));
  }
  assert.equal((await t.token(conn, host.id, { region: 'a'.repeat(32) })).status, 200);
  // a computer that is not this account's: the usual answers, not a binding check
  assert.deepEqual(await error(await t.token(conn, other.id, other.noise)), [404, 'host_not_registered']);
  t.setUser(BO);
  const bo = await t.connect();
  assert.deepEqual(await error(await t.token(bo, host.id, host.noise)), [404, 'host_not_registered']);
  assert.equal(t.rowOf(host.id).noise_pk, before.noise_pk);
});

test('the noise binding matches Codeg’s vectors', async () => {
  // relay-shell/test-vectors/vectors.json, noiseBinding (Ed25519 seeds as PKCS#8)
  const vectors = [
    ['4be734c7f659adf034ce32e8243e7ce6edd523fd5eb381bf684e6778c13ae79d', '8a2ef2f8d19aef1fac4e15f362f0eb3fc8b324c2604b1ef4eb04d1b8ddeaa76f',
      '0c5f95f8ff0bc339eec92ccbf6d752a03a9082c87ca4e0fd92ab8fe199ee82e2be82bb3ac4c3831101c5ecc67f4367fb130ebff360571dc3d9c3ebf55a6c0f05'],
    ['9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60', '7c13dcad021991858fbee63be10b39056ff01156ebd7f0710ce015c733d73e5e',
      '6d1afd93b80d5fe1a87106d4e2d01bd29d3c7742a2543590a3dfc840393ffc3e9bb98efc23d28cd90f1cae53e77f887909d6cf7c9e1042283b6f586306d4cf0b'],
  ];
  for (const [seed, noise, sig] of vectors) {
    const privateKey = createPrivateKey({ key: Buffer.from(`302e020100300506032b657004220420${seed}`, 'hex'), format: 'der', type: 'pkcs8' });
    const pk = Buffer.from(createPublicKey(privateKey).export({ format: 'jwk' }).x, 'base64url');
    assert.equal(await noiseBound(pk, Buffer.from(noise, 'hex'), Buffer.from(sig, 'hex')), true);
    const flipped = Buffer.from(noise, 'hex');
    flipped[0] ^= 1;
    assert.equal(await noiseBound(pk, flipped, Buffer.from(sig, 'hex')), false);
  }
});

test('the app’s list: this account’s computers, oldest first, with what it checks them by', async () => {
  const t = await setup();
  const desktop = await t.connect();
  const phone = await t.connectMobile();
  const [a, b, gone] = [makeHost(), makeHost(), makeHost()];
  for (const host of [a, b, gone]) assert.equal((await t.register(desktop, host)).status, 200);
  assert.equal((await t.token(desktop, a.id, { ...a.noise, region: 'jp' })).status, 200);
  // created one after another (a test is quicker than the clock's resolution)
  t.DB.sqlite.prepare("UPDATE relay_hosts SET created_at = '2026-01-02T00:00:00.000Z' WHERE host_id = ?").run(a.id);
  t.DB.sqlite.prepare("UPDATE relay_hosts SET created_at = '2026-01-01T00:00:00.000Z' WHERE host_id = ?").run(b.id);
  const goneId = t.rowOf(gone.id).id;
  assert.equal((await t.call(`/api/me/relay/hosts/${goneId}`, { method: 'DELETE', headers: { origin: SITE, 'content-type': 'application/json' }, body: JSON.stringify({ expected_srn: 10000 }) })).status, 200);
  t.setUser(BO);
  const bo = await t.connect();
  const bos = makeHost();
  assert.equal((await t.register(bo, bos)).status, 200);
  t.setUser(ADA);

  const res = await t.list(phone);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const { hosts, ...rest } = await res.json();
  assert.deepEqual(rest, {});
  assert.deepEqual(hosts.map((h) => h.host_id), [b.id, a.id], 'removed ones and other accounts’ left out');
  for (const h of hosts) assert.deepEqual(Object.keys(h).sort(), ['host_id', 'host_pk', 'last_seen_at', 'name', 'noise_pk', 'noise_sig', 'region']);
  assert.deepEqual(hosts[1], { host_id: a.id, host_pk: a.pk, name: 'Studio Mac', region: 'jp', noise_pk: a.noise.noise_pk, noise_sig: a.noise.noise_sig, last_seen_at: t.rowOf(a.id).last_token_at });
  assert.ok(Number.isFinite(Date.parse(hosts[1].last_seen_at)));
  assert.deepEqual(hosts[0], { host_id: b.id, host_pk: b.pk, name: 'Studio Mac', region: null, noise_pk: null, noise_sig: null, last_seen_at: null });
});

test('pairing tickets: EdDSA by the relay key, for this account, this computer and this device key, five minutes', async () => {
  const t = await setup();
  const desktop = await t.connect();
  const phone = await t.connectMobile();
  const host = makeHost();
  await t.register(desktop, host);
  await t.token(desktop, host.id, host.noise);
  const devicePk = x25519().toString('base64url');
  const res = await t.ticket(phone, host.id, { device_pk: devicePk });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const body = await res.json();
  assert.deepEqual(Object.keys(body).sort(), ['expires_at', 'ticket']);
  const [head, payload, signature] = body.ticket.split('.');
  assert.deepEqual(decode(head), { alg: 'EdDSA', kid: ACTIVE.kid, typ: 'JWT' });
  // checked as the relay and the computer check it: with the published JWKS
  const { keys } = await relayJwks(t.env).json();
  const jwk = keys.find((k) => k.kid === decode(head).kid);
  const publicKey = createPublicKey({ key: { kty: jwk.kty, crv: jwk.crv, x: jwk.x }, format: 'jwk' });
  assert.ok(verify(null, Buffer.from(`${head}.${payload}`), publicKey, Buffer.from(signature, 'base64url')));
  const claims = decode(payload);
  assert.deepEqual(Object.keys(claims).sort(), ['aud', 'dpk', 'exp', 'hid', 'iat', 'iss', 'jti', 'sub']);
  assert.equal(claims.iss, SITE);
  assert.equal(claims.aud, 'codeg-relay-pair', 'not a relay token');
  assert.equal(claims.sub, '10000');
  assert.equal(claims.hid, host.id);
  assert.equal(claims.dpk, devicePk);
  assert.equal(claims.exp - claims.iat, 300);
  assert.ok(Math.abs(claims.iat - now()) <= 5);
  assert.match(claims.jti, /^[A-Za-z0-9_-]{22}$/);
  assert.equal(body.expires_at, claims.exp);
  const again = decode((await (await t.ticket(phone, host.id, { device_pk: devicePk })).json()).ticket.split('.')[1]);
  assert.notEqual(again.jti, claims.jti, 'each ticket its own');

  // Not found: unknown, another account's, removed. Outdated: no Noise key yet.
  const unknown = makeHost();
  assert.deepEqual(await error(await t.ticket(phone, unknown.id)), [404, 'host_not_found']);
  t.setUser(BO);
  const bo = await t.connect();
  const bos = makeHost();
  await t.register(bo, bos);
  await t.token(bo, bos.id, bos.noise);
  t.setUser(ADA);
  assert.deepEqual(await error(await t.ticket(phone, bos.id)), [404, 'host_not_found'], 'someone else’s, as if it did not exist');
  const old = makeHost();
  await t.register(desktop, old);
  await t.token(desktop, old.id);
  assert.deepEqual(await error(await t.ticket(phone, old.id)), [409, 'host_outdated']);
  assert.equal((await t.call(`/api/me/relay/hosts/${t.rowOf(host.id).id}`, { method: 'DELETE', headers: { origin: SITE, 'content-type': 'application/json' }, body: JSON.stringify({ expected_srn: 10000 }) })).status, 200);
  assert.deepEqual(await error(await t.ticket(phone, host.id)), [404, 'host_not_found'], 'removed');

  // keys not set up: nothing is signed
  t.env.RELAY_SIGNING_KEYS = '';
  assert.deepEqual(await error(await t.ticket(phone, bos.id)), [503, 'unavailable']);
});

test('pairing tickets refuse a device key that is not one, small-order keys among them', async () => {
  const t = await setup();
  const desktop = await t.connect();
  const phone = await t.connectMobile();
  const host = makeHost();
  await t.register(desktop, host);
  await t.token(desktop, host.id, host.noise);
  // the protocol's x25519LowOrder vectors, and each with its top bit flipped
  const LOW_ORDER = [
    '0000000000000000000000000000000000000000000000000000000000000000',
    '0100000000000000000000000000000000000000000000000000000000000000',
    'e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800',
    '5f9c95bca3508c24b1d0b1559c83ef5b04445cc4581c8e86d8224eddd09f1157',
    'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
    'edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
    'eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
    '0000000000000000000000000000000000000000000000000000000000000080',
  ];
  const keys = LOW_ORDER.flatMap((hex) => {
    const key = Buffer.from(hex, 'hex');
    const flipped = Buffer.from(key);
    flipped[31] ^= 0x80;
    return [key, flipped];
  });
  for (const key of keys) {
    assert.equal(smallOrder(key), true, key.toString('hex'));
    assert.deepEqual(await error(await t.ticket(phone, host.id, { device_pk: key.toString('base64url') })), [400, 'invalid_request'], key.toString('hex'));
  }
  for (let i = 0; i < 20; i++) assert.equal(smallOrder(x25519()), false);
  const good = x25519().toString('base64url');
  for (const over of [
    { device_pk: good.slice(1) }, { device_pk: `${good}=` }, { device_pk: Buffer.alloc(33, 9).toString('base64url') }, { device_pk: 7 }, { device_pk: null },
    { host_id: host.id.toUpperCase() }, { host_id: 'not-a-host-id' }, { extra: 1 },
  ]) {
    assert.deepEqual(await error(await t.ticket(phone, host.id, over)), [400, 'invalid_request'], JSON.stringify(over));
  }
  const { device_pk: _key, ...noKey } = { host_id: host.id, device_pk: good };
  assert.deepEqual(await error(await t.post('/api/client/v1/relay/pair-ticket', noKey, t.bearer(phone))), [400, 'invalid_request']);
  assert.equal((await t.ticket(phone, host.id, { device_pk: good })).status, 200);
});

test('the list and tickets: limited per address and per account; registration and tokens only per account', async () => {
  const t = await setup();
  const desktop = await t.connect();
  const phone = await t.connectMobile();
  const host = makeHost();
  // the app calls SpaceRing itself: an exhausted address limit stops it before any lookup
  t.env.CLIENT_LIMIT = binding(0);
  for (const res of [await t.list(phone), await t.ticket(phone, host.id), await t.list({ access_token: 'x'.repeat(43) })]) {
    assert.equal(res.status, 429);
    assert.equal(res.headers.get('retry-after'), '60');
  }
  // a region proxy forwards registration and tokens from a node's shared address
  assert.equal((await t.register(desktop, host)).status, 200);
  assert.equal((await t.token(desktop, host.id, host.noise)).status, 200);

  t.env.CLIENT_LIMIT = binding(100000);
  for (let i = 0; i < 30; i++) {
    assert.equal((await t.list(phone)).status, 200);
    assert.equal((await t.ticket(phone, host.id)).status, 200);
  }
  for (const res of [await t.list(phone), await t.ticket(phone, host.id)]) {
    assert.equal(res.status, 429);
    assert.equal(res.headers.get('retry-after'), '60');
  }
  // another account has its own
  t.setUser(BO);
  const bos = await t.connectMobile({ device_name: 'Bo’s Pixel', platform: 'android' });
  assert.equal((await t.list(bos)).status, 200);
});

test('migration 0005 keeps every registration, request, connection and computer, and holds the new rules', () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  const files = readdirSync(ACCOUNT_MIGRATIONS).filter((f) => f.endsWith('.sql')).sort();
  files.splice(files.indexOf('0005_mobile_pair.sql') + 1);
  assert.equal(files.at(-1), '0005_mobile_pair.sql');
  for (const f of files.slice(0, -1)) sqlite.exec(readFileSync(new URL(f, ACCOUNT_MIGRATIONS), 'utf8'));
  sqlite.prepare(sqlUser).run(ID, 10000, 'Ada', 'ada@example.com');
  sqlite.exec(`INSERT INTO client_registrations (client_id,client_type,owner_user_id,name,redirect_uri,secret_hash,enabled,revision,created_at,updated_at)
    VALUES ('codeg-web-${'w'.repeat(16)}','web','${ID}','Codeg','https://codeg.example.com/auth/srn/callback','h',0,3,'x','y')`);
  sqlite.exec(`INSERT INTO client_registrations (client_id,client_type,name,redirect_uri,created_at,updated_at) VALUES ('codeg-desktop-dev','desktop','Codeg Dev','http://127.0.0.1/auth/callback','x','x')`);
  sqlite.exec(`INSERT INTO client_login_requests (id,request_id,client_id,registration_revision,secret_version,registration_redirect_uri,grant_kind,scope,redirect_uri,state,code_challenge,challenge_method,installation_id,platform,expires_at,created_at,status,user_id,code_hash)
    VALUES ('q1','r1','codeg-desktop',1,1,'http://127.0.0.1/auth/callback','srn-desktop-code-v1','${RELAY}','${LOOPBACK}','s','c','S256','i','macos','x','x','authorized','${ID}','ch')`);
  sqlite.exec(`INSERT INTO client_login_requests (id,request_id,client_id,registration_revision,secret_version,registration_redirect_uri,grant_kind,scope,redirect_uri,state,code_challenge,challenge_method,installation_id,platform,device_name,expires_at,created_at)
    VALUES ('q2','r2','codeg-server',1,1,'/srn-callback/','srn-server-code-v1','${RELAY}','http://nas:3080/srn-callback/','s','c','S256','i','linux','nas','x','x')`);
  sqlite.exec(`INSERT INTO client_sessions (id,user_id,client_id,grant_kind,scope,installation_id,platform,device_name,token_hash,source_request_id,created_at,last_used_at,renewed_at,expires_at,revoked_at)
    VALUES ('s1','${ID}','codeg-desktop','srn-desktop-code-v1','${PROFILE}','i','macos','Mac','t1','q1','a','b','c','d','e')`);
  sqlite.exec(`INSERT INTO client_sessions (id,user_id,client_id,grant_kind,scope,installation_id,platform,device_name,client_origin,token_hash,source_request_id,created_at,last_used_at,renewed_at,expires_at)
    VALUES ('s2','${ID}','codeg-server','srn-server-code-v1','${RELAY}','i','linux','nas','http://nas:3080','t2','q2','a','b','c','d')`);
  sqlite.exec(`INSERT INTO relay_hosts (id,user_id,host_id,host_pk,name,session_id,created_at,last_token_at,removed_at) VALUES ('h1','${ID}','${'a'.repeat(26)}','pk','Mac','s2','x','y',NULL)`);
  sqlite.exec(`INSERT INTO relay_hosts (id,user_id,host_id,host_pk,name,created_at,removed_at) VALUES ('h2','${ID}','${'b'.repeat(26)}','pk2','Old','x','z')`);
  const rows = (table) => sqlite.prepare(`SELECT * FROM ${table} ORDER BY 1`).all().map((row) => ({ ...row }));
  const registrations = rows('client_registrations');
  const requests = rows('client_login_requests');
  const sessions = rows('client_sessions');
  const hosts = rows('relay_hosts');
  // D1 runs a migration as one transaction
  sqlite.exec('BEGIN');
  sqlite.exec(readFileSync(new URL(files.at(-1), ACCOUNT_MIGRATIONS), 'utf8'));
  sqlite.exec('COMMIT');
  assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check').all(), []);
  assert.deepEqual(rows('client_registrations').filter((r) => r.client_id !== 'codeg-mobile'), registrations);
  assert.deepEqual(rows('client_login_requests'), requests);
  assert.deepEqual(rows('client_sessions'), sessions);
  assert.deepEqual(rows('relay_hosts'), hosts.map((h) => ({ ...h, noise_pk: null, noise_sig: null, region: null })));
  assert.deepEqual({ ...sqlite.prepare("SELECT client_type, name, redirect_uri, secret_hash, enabled, owner_user_id FROM client_registrations WHERE client_id = 'codeg-mobile'").get() },
    { client_type: 'mobile', name: 'Codeg Mobile', redirect_uri: MOBILE_CALLBACK, secret_hash: null, enabled: 1, owner_user_id: null });
  const indexes = sqlite.prepare("SELECT name FROM sqlite_master WHERE type IN ('index', 'trigger') AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
  for (const name of ['client_login_requests_expiry', 'client_registrations_owner', 'client_sessions_expiry', 'client_sessions_user', 'relay_hosts_user']) assert.ok(indexes.includes(name), name);
  // the owner trigger still guards Web registrations
  assert.throws(() => sqlite.exec(`INSERT INTO client_registrations (client_id,client_type,name,redirect_uri,secret_hash,created_at,updated_at) VALUES ('codeg-web-${'z'.repeat(16)}','web','X','https://x.example.com/auth/srn/callback','h','x','x')`));
  // relay:pair with the mobile grant only, both ways, in requests and connections alike
  const request = (id, grant, scope) => sqlite.exec(`INSERT INTO client_login_requests (id,request_id,client_id,registration_revision,secret_version,registration_redirect_uri,grant_kind,scope,redirect_uri,state,code_challenge,challenge_method,installation_id,platform,expires_at,created_at)
    VALUES ('${id}','${id}','codeg-mobile',1,1,'${MOBILE_CALLBACK}','${grant}','${scope}','${MOBILE_CALLBACK}','s','c','S256','i','ios','x','x')`);
  assert.throws(() => request('q3', 'srn-mobile-code-v1', RELAY));
  assert.throws(() => request('q4', 'srn-desktop-code-v1', PAIR));
  assert.throws(() => request('q5', 'srn-mobile-code-v2', PAIR));
  request('q6', 'srn-mobile-code-v1', PAIR);
  assert.throws(() => sqlite.exec(`UPDATE client_sessions SET scope = '${PAIR}' WHERE id = 's2'`));
  assert.throws(() => sqlite.exec("UPDATE client_sessions SET scope = 'profile:read relay:other' WHERE id = 's2'"));
  sqlite.exec(`INSERT INTO client_sessions (id,user_id,client_id,grant_kind,scope,installation_id,platform,token_hash,source_request_id,created_at,last_used_at,renewed_at,expires_at)
    VALUES ('s3','${ID}','codeg-mobile','srn-mobile-code-v1','${PAIR}','i','ios','t3','q6','a','b','c','d')`);
  // the new columns take the values the Worker stores
  sqlite.exec(`UPDATE relay_hosts SET noise_pk = 'n', noise_sig = 's', region = 'jp' WHERE id = 'h1'`);
  // an account's deletion still takes everything of it along
  sqlite.exec(`DELETE FROM users WHERE id = '${ID}'`);
  for (const table of ['relay_hosts', 'client_sessions']) assert.equal(sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0, table);
});
