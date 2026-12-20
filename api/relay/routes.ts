/**
 * Relay hosting (Codeg's relay protocol, section 8): SpaceRing registers the
 * computers whose Codeg uses its relay, signs the tokens the relay nodes
 * admit them with, and publishes the regions those nodes belong to. SpaceRing
 * never learns which phones or browsers reach a computer; that stays between
 * the computer and its devices.
 *
 *   POST   /api/client/v1/relay/hosts   register this computer (Codeg's Bearer, relay:host)
 *   POST   /api/client/v1/relay/token   a relay token for a registered computer (the same)
 *   GET    /api/client/v1/relay/hosts   the account's computers (the mobile app's Bearer, relay:pair)
 *   POST   /api/client/v1/relay/pair-ticket   a ticket to pair with one of them (the same)
 *   GET    /api/client/v1/relay/regions the regions and their relay nodes (public)
 *   GET    /api/me/relay/hosts          the account's computers, its tier and limits (website cookie)
 *   DELETE /api/me/relay/hosts/:id      remove one (cookie, the site's Origin, expected_srn)
 *   GET    /.well-known/codeg-relay/jwks.json   the public keys (relayJwks, served by api/index.ts)
 *
 * Mounted inside the client routes (api/clients/routes.ts), whose middleware
 * sets the no-store headers and limits requests per address, except
 * registration, tokens and the regions: a computer may ask for them through
 * a region's proxy (`<region>.spacering.net` forwards
 * `/api/client/v1/relay/*`), where the address is the node's. Registration
 * and tokens are limited per account below, the regions are public and
 * cached. The mobile app's list and tickets keep the per-address limit and
 * are limited per account below as well.
 */
import { Hono, type Context } from 'hono';
import { audit } from '../audit';
import { later } from '../context';
import { uuidv7 } from '../ids';
import type { SessionUser } from '../rings/routes';
import { useConnection, type Connection } from '../clients/connection';
import { displayText, limited, NOW, objectBody, PAIR_SCOPE, RELAY_SCOPE } from '../clients/protocol';
import { regionRules, regions, tiers, withLimits, type Limits, type RegionsConfig, type Tier } from './config';
import { b64u, fromB64u, HOST_ID, hostId, jwks, noiseBound, registrationSigned, signingKeys, signToken, smallOrder, type SigningKey } from './keys';

type C = Context<{ Bindings: Env }>;

/** How far a registration's clock may be from ours, in seconds. */
const CLOCK_SKEW = 300;
/**
 * A relay token's life, in seconds: the protocol's ceiling (exp - iat ≤
 * 21600). The token cannot stand in for the computer (the relay also checks
 * its key), so its life only bounds how long a removal or a tier change takes
 * to reach the relays; Codeg refreshes an hour ahead.
 */
const TOKEN_TTL = 6 * 60 * 60;
/** How long a client or cache may keep the regions, in seconds. */
const REGIONS_MAX_AGE = 60;
/**
 * A pairing ticket's life, in seconds: long enough to try every node of a
 * region and wait for the person at the computer to answer, short enough
 * that one taken from the app is of little use (it is also bound to the
 * device's key and used once).
 */
const TICKET_TTL = 5 * 60;
/**
 * Per account and minute: token requests (a computer asks about every five
 * hours), registrations, the mobile app's look at the account's computers,
 * and its pairing tickets (one each attempt).
 */
const TOKEN_LIMIT = 30;
const REGISTER_LIMIT = 10;
const LIST_LIMIT = 30;
const TICKET_LIMIT = 30;
/** A relay region's ID, as the computer reports the one it chose. */
const REGION_ID = /^[a-z0-9-]{1,32}$/;
/** A computer's name, as Codeg sends it. */
const NAME_MAX = 64;

const fromSite = (c: C) => c.req.header('origin') === new URL(c.env.SITE_URL).origin;
const browserOnly = (c: C) => !c.req.header('authorization');
const uuid = (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const rateError = (c: C) => c.json({ error: 'rate_limited' }, 429, { 'Retry-After': '60' });
const tokenFrom = (c: C) => /^Bearer ([A-Za-z0-9_-]{43})$/.exec(c.req.header('authorization') ?? '')?.[1];
const seconds = (iso: string) => Math.floor(Date.parse(iso) / 1000);

/** An account's tier and limits: its relay_plans row over its tier's numbers, free without one. */
export async function planFor(env: Env, userId: string): Promise<{ tier: Tier; limits: Limits }> {
  const row = await env.DB.prepare('SELECT tier, limits FROM relay_plans WHERE user_id = ?1').bind(userId).first<{ tier: Tier; limits: string | null }>();
  const tier: Tier = row?.tier === 'paid' ? 'paid' : 'free';
  let over: unknown = null;
  try {
    over = row?.limits ? JSON.parse(row.limits) : null;
  } catch {
    over = null;
  }
  return { tier, limits: withLimits(tiers(env.RELAY_TIERS)[tier], over) };
}

/** GET /.well-known/codeg-relay/jwks.json: every published key; 503 while the keys are not set up. */
export function relayJwks(env: Env): Response {
  const headers = { 'Content-Type': 'application/json', 'X-Content-Type-Options': 'nosniff' };
  let body: string;
  try {
    body = JSON.stringify(jwks(signingKeys(env.RELAY_SIGNING_KEYS)));
  } catch {
    // never an empty set: a relay keeps what it has rather than drop every key
    return new Response(JSON.stringify({ error: 'unavailable' }), { status: 503, headers: { ...headers, 'Cache-Control': 'no-store' } });
  }
  // relays keep it ten minutes; a key is published an hour before it signs
  return new Response(body, { headers: { ...headers, 'Cache-Control': 'public, max-age=300' } });
}

interface HostRow {
  id: string;
  user_id: string;
  host_id: string;
  name: string;
  created_at: string;
  removed_at: string | null;
}

export function relayRoutes(session: (c: C) => Promise<SessionUser | null>) {
  const app = new Hono<{ Bindings: Env }>();

  /**
   * Codeg's connection, from its Bearer token alone, holding the scope the
   * call needs: relay:host to host a computer, relay:pair (the mobile app)
   * to reach one. Neither does the other's work. Or the answer refusing it.
   */
  const connection = async (c: C, scope: string = RELAY_SCOPE): Promise<{ conn: Connection; error?: undefined } | { conn?: undefined; error: Response }> => {
    const token = tokenFrom(c);
    if (!token || c.req.header('cookie')) return { error: c.json({ error: 'invalid_token' }, 401) };
    const conn = await useConnection(c.env, token);
    if (!conn) return { error: c.json({ error: 'invalid_token' }, 401) };
    // signed in before relay hosting existed, or without asking for it: Codeg signs in again
    if (conn.scope !== scope) return { error: c.json({ error: 'insufficient_scope' }, 403) };
    return { conn };
  };

  const activeHosts = async (env: Env, userId: string) =>
    (
      await env.DB.prepare('SELECT host_id, name, created_at FROM relay_hosts WHERE user_id = ?1 AND removed_at IS NULL ORDER BY created_at').bind(userId)
        .all<{ host_id: string; name: string; created_at: string }>()
    ).results;

  // ------------------------------------------------------------ registration
  //
  // Only when the person turns SpaceRing's relay on in Codeg. The body proves
  // the computer holds its key, for this account, now; a host is created,
  // found (its name and connection refreshed) or restored. Each write that
  // can add a host carries the quota in its own condition, so registrations
  // racing each other cannot pass it.
  app.post('/client/v1/relay/hosts', async (c) => {
    const { conn, error } = await connection(c);
    if (error) return error;
    if (await limited(c.env, 'relay-register', conn.user_id, REGISTER_LIMIT)) return rateError(c);
    const b = await objectBody(c.req.raw, ['host_id', 'host_pk', 'name', 'ts', 'sig']);
    if (!b || typeof b.host_id !== 'string' || !HOST_ID.test(b.host_id) || !displayText(b.name, NAME_MAX) || !Number.isSafeInteger(b.ts)) {
      return c.json({ error: 'invalid_request' }, 400);
    }
    const publicKey = fromB64u(b.host_pk, 32);
    const signature = fromB64u(b.sig, 64);
    if (!publicKey || !signature) return c.json({ error: 'invalid_request' }, 400);
    const host = b.host_id;
    const name = b.name;
    const ts = b.ts as number;
    if ((await hostId(publicKey)) !== host) return c.json({ error: 'host_id_mismatch' }, 400);
    if (Math.abs(ts - Math.floor(Date.now() / 1000)) > CLOCK_SKEW) return c.json({ error: 'stale_timestamp' }, 400);
    if (!(await registrationSigned(publicKey, conn.number, host, ts, signature))) return c.json({ error: 'bad_signature' }, 400);

    const db = c.env.DB;
    const me = conn.user_id;
    const pk = b64u(publicKey);
    const { limits } = await planFor(c.env, me);
    const below = `(SELECT COUNT(*) FROM relay_hosts WHERE user_id = ?2 AND removed_at IS NULL) < ?3`;
    const done = (status: 'created' | 'existing' | 'restored') => {
      if (status !== 'existing') later(audit(c.env, status === 'created' ? 'relay.host_registered' : 'relay.host_restored', me, { host_id: host, name }, c.req.raw));
      return c.json({ host_id: host, status });
    };
    /** A write that would add a host changed nothing: over the quota, or the row changed under it (then look again). */
    const full = async () => {
      const hosts = await activeHosts(c.env, me);
      return hosts.length >= limits.hosts
        ? c.json({ error: 'host_limit', hosts: hosts.map((h) => ({ host_id: h.host_id, name: h.name, created_at: seconds(h.created_at) })) }, 403)
        : null;
    };

    // a write that loses a race reads the row again; three rounds settle any order
    for (let round = 0; round < 3; round++) {
      const row = await db.prepare('SELECT id, user_id, host_id, name, created_at, removed_at FROM relay_hosts WHERE host_id = ?1').bind(host).first<HostRow>();
      if (!row) {
        const result = await db.prepare(`INSERT INTO relay_hosts (id, user_id, host_id, host_pk, name, session_id, created_at)
          SELECT ?1, ?2, ?4, ?5, ?6, ?7, ${NOW} WHERE ${below} ON CONFLICT (host_id) DO NOTHING`)
          .bind(uuidv7(), me, limits.hosts, host, pk, name, conn.connection_id).run();
        if (result.meta.changes === 1) return done('created');
      } else if (row.user_id === me && row.removed_at === null) {
        const result = await db.prepare('UPDATE relay_hosts SET name = ?2, session_id = ?3, host_pk = ?4 WHERE id = ?1 AND removed_at IS NULL')
          .bind(row.id, name, conn.connection_id, pk).run();
        if (result.meta.changes === 1) return done('existing');
        continue;
      } else if (row.user_id === me) {
        // Removed in the console: only a Codeg signed in again since then may
        // bring it back, never the connection that was revoked with it.
        if (!(conn.created_at > row.removed_at!)) return c.json({ error: 'host_removed' }, 403);
        const result = await db.prepare(`UPDATE relay_hosts SET removed_at = NULL, name = ?4, session_id = ?5, host_pk = ?6
          WHERE id = ?1 AND user_id = ?2 AND removed_at IS NOT NULL AND removed_at < ?7 AND ${below}`)
          .bind(row.id, me, limits.hosts, name, conn.connection_id, pk, conn.created_at).run();
        if (result.meta.changes === 1) return done('restored');
      } else if (row.removed_at === null) {
        return c.json({ error: 'host_taken' }, 409);
      } else {
        // Removed by the account it was registered to: it proved it holds the
        // key, so it may now be registered to this one (a computer whose
        // Codeg changed accounts would otherwise be locked out for good).
        const result = await db.prepare(`UPDATE relay_hosts SET user_id = ?2, name = ?4, session_id = ?5, host_pk = ?6, created_at = ${NOW}, last_token_at = NULL, removed_at = NULL
          WHERE id = ?1 AND user_id = ?7 AND removed_at IS NOT NULL AND ${below}`)
          .bind(row.id, me, limits.hosts, name, conn.connection_id, pk, row.user_id).run();
        if (result.meta.changes === 1) return done('created');
      }
      const refused = await full();
      if (refused) return refused;
    }
    return c.json({ error: 'conflict' }, 409);
  });

  // ------------------------------------------------------------------ tokens
  //
  // A token for a computer registered to this account and not removed; never
  // a registration. It counts as a use of the connection (useConnection), and
  // records the connection as the one to revoke if the computer is removed.
  //
  // A Codeg that can be paired from the mobile app also reports its Noise
  // static key with the signature binding it to the computer's identity key,
  // and its relay region; they are stored with the token they came with, and
  // a request without them leaves the stored ones as they are (older Codeg).
  app.post('/client/v1/relay/token', async (c) => {
    const { conn, error } = await connection(c);
    if (error) return error;
    if (await limited(c.env, 'relay-token', conn.user_id, TOKEN_LIMIT)) return rateError(c);
    const b = await objectBody(c.req.raw, ['host_id', 'noise_pk', 'noise_sig', 'region']);
    if (!b || typeof b.host_id !== 'string' || !HOST_ID.test(b.host_id)) return c.json({ error: 'invalid_request' }, 400);
    const host = b.host_id;
    // the key and its signature come together; a small-order key would make
    // every handshake with the computer worthless, and the app refuses it
    const noiseKey = b.noise_pk === undefined ? null : fromB64u(b.noise_pk, 32);
    const noiseSig = b.noise_sig === undefined ? null : fromB64u(b.noise_sig, 64);
    if ((b.noise_pk === undefined) !== (b.noise_sig === undefined) || (b.noise_pk !== undefined && (!noiseKey || !noiseSig || smallOrder(noiseKey)))
      || (b.region !== undefined && (typeof b.region !== 'string' || !REGION_ID.test(b.region)))) {
      return c.json({ error: 'invalid_request' }, 400);
    }
    const region = b.region === undefined ? null : (b.region as string);
    let keys: SigningKey[];
    let config: RegionsConfig;
    try {
      keys = signingKeys(c.env.RELAY_SIGNING_KEYS);
      config = regions(c.env.RELAY_REGIONS, regionRules(c.env.SITE_URL));
    } catch {
      return c.json({ error: 'unavailable' }, 503);
    }
    if (noiseKey && noiseSig) {
      // Checked with the key the computer registered (its host_id is that
      // key's digest, so it cannot have changed). A computer that is not
      // there falls through to the answers below.
      const row = await c.env.DB.prepare('SELECT host_pk FROM relay_hosts WHERE host_id = ?1 AND user_id = ?2 AND removed_at IS NULL')
        .bind(host, conn.user_id).first<{ host_pk: string }>();
      const hostKey = row ? fromB64u(row.host_pk, 32) : null;
      if (row && !(hostKey && (await noiseBound(hostKey, noiseKey, noiseSig)))) return c.json({ error: 'bad_noise_binding' }, 400);
    }
    const result = await c.env.DB.prepare(`UPDATE relay_hosts SET last_token_at = ${NOW}, session_id = ?3,
        noise_pk = COALESCE(?4, noise_pk), noise_sig = COALESCE(?5, noise_sig), region = COALESCE(?6, region)
      WHERE host_id = ?1 AND user_id = ?2 AND removed_at IS NULL`)
      .bind(host, conn.user_id, conn.connection_id, noiseKey && b64u(noiseKey), noiseSig && b64u(noiseSig), region).run();
    if (result.meta.changes !== 1) {
      const row = await c.env.DB.prepare('SELECT removed_at FROM relay_hosts WHERE host_id = ?1 AND user_id = ?2').bind(host, conn.user_id).first<{ removed_at: string | null }>();
      return row ? c.json({ error: 'host_removed' }, 403) : c.json({ error: 'host_not_registered' }, 404);
    }
    const { tier, limits } = await planFor(c.env, conn.user_id);
    const iat = Math.floor(Date.now() / 1000);
    const exp = iat + TOKEN_TTL;
    const token = await signToken(keys, {
      iss: new URL(c.env.SITE_URL).origin,
      aud: 'codeg-relay',
      sub: String(conn.number),
      hid: host,
      tier,
      lim: limits,
      iat,
      exp,
      jti: b64u(crypto.getRandomValues(new Uint8Array(16))),
    });
    // The nodes come from the regions alone; the revision tells a Codeg whose
    // copy is older to fetch them again (within one token's life).
    return c.json({ token, expires_at: exp, tier, limits, regionsRev: config.rev });
  });

  // ------------------------------------------------------------- mobile app
  //
  // The Codeg mobile app (relay:pair) adds a computer of its account: it
  // lists them with what it needs to check each one itself (the identity
  // key the host ID is the digest of, the Noise key and the signature
  // binding the two), then asks for a ticket naming the computer and the
  // key it will pair with. The relay and the computer both check the ticket
  // (Codeg's relay protocol, section 8.5); the person at the computer still
  // approves the device, unless they chose to trust their own account.
  app.get('/client/v1/relay/hosts', async (c) => {
    const { conn, error } = await connection(c, PAIR_SCOPE);
    if (error) return error;
    if (await limited(c.env, 'relay-list', conn.user_id, LIST_LIMIT)) return rateError(c);
    const { results } = await c.env.DB.prepare(`SELECT host_id, host_pk, name, region, noise_pk, noise_sig, last_token_at FROM relay_hosts
      WHERE user_id = ?1 AND removed_at IS NULL ORDER BY created_at, id LIMIT 100`).bind(conn.user_id)
      .all<{ host_id: string; host_pk: string; name: string; region: string | null; noise_pk: string | null; noise_sig: string | null; last_token_at: string | null }>();
    // last seen: its last relay token, which a computer online asks for about every five hours
    const hosts = results.map(({ last_token_at, ...host }) => ({ ...host, last_seen_at: last_token_at }));
    return c.json({ hosts });
  });

  app.post('/client/v1/relay/pair-ticket', async (c) => {
    const { conn, error } = await connection(c, PAIR_SCOPE);
    if (error) return error;
    if (await limited(c.env, 'relay-ticket', conn.user_id, TICKET_LIMIT)) return rateError(c);
    const b = await objectBody(c.req.raw, ['host_id', 'device_pk']);
    const deviceKey = b ? fromB64u(b.device_pk, 32) : null;
    // the device's X25519 static key for this pairing; a small-order one
    // would make the handshake's secrets zero, so nobody pairs with it
    if (!b || typeof b.host_id !== 'string' || !HOST_ID.test(b.host_id) || !deviceKey || smallOrder(deviceKey)) return c.json({ error: 'invalid_request' }, 400);
    const host = b.host_id;
    let keys: SigningKey[];
    try {
      keys = signingKeys(c.env.RELAY_SIGNING_KEYS);
    } catch {
      return c.json({ error: 'unavailable' }, 503);
    }
    // someone else's computer is not found, exactly as one that does not exist
    const row = await c.env.DB.prepare('SELECT noise_pk FROM relay_hosts WHERE host_id = ?1 AND user_id = ?2 AND removed_at IS NULL')
      .bind(host, conn.user_id).first<{ noise_pk: string | null }>();
    if (!row) return c.json({ error: 'host_not_found' }, 404);
    // its Codeg has not reported a Noise key yet: too old to be paired this way
    if (!row.noise_pk) return c.json({ error: 'host_outdated' }, 409);
    const iat = Math.floor(Date.now() / 1000);
    const exp = iat + TICKET_TTL;
    const ticket = await signToken(keys, {
      iss: new URL(c.env.SITE_URL).origin,
      // not the relay token's audience, so neither passes for the other
      aud: 'codeg-relay-pair',
      sub: String(conn.number),
      hid: host,
      dpk: b64u(deviceKey),
      iat,
      exp,
      jti: b64u(crypto.getRandomValues(new Uint8Array(16))),
    });
    return c.json({ ticket, expires_at: exp });
  });

  // ----------------------------------------------------------------- regions
  //
  // The regions and their nodes, validated (relay/config.ts): no credentials,
  // the same for everyone, so caches may keep it. Codeg fetches it from its
  // region's api first, then here; relay nodes fetch it for their directory.
  app.get('/client/v1/relay/regions', (c) => {
    let config: RegionsConfig;
    try {
      config = regions(c.env.RELAY_REGIONS, regionRules(c.env.SITE_URL));
    } catch {
      return c.json({ error: 'unavailable' }, 503);
    }
    return c.json(config, 200, { 'Cache-Control': `public, max-age=${REGIONS_MAX_AGE}` });
  });

  // ----------------------------------------------------------------- console
  app.get('/me/relay/hosts', async (c) => {
    if (!browserOnly(c)) return c.json({ error: 'forbidden' }, 403);
    const user = await session(c);
    if (!user) return c.json({ error: 'signed_out' }, 401);
    const [{ tier, limits }, { results }] = await Promise.all([
      planFor(c.env, user.id),
      c.env.DB.prepare('SELECT id, host_id, name, created_at, last_token_at FROM relay_hosts WHERE user_id = ?1 AND removed_at IS NULL ORDER BY id DESC LIMIT 100')
        .bind(user.id)
        .all<{ id: string; host_id: string; name: string; created_at: string; last_token_at: string | null }>(),
    ]);
    return c.json({ account_srn: user.number, tier, limits, hosts: results });
  });

  // Removing a computer leaves a tombstone and revokes the Codeg connection
  // that registered it (or last got a token for it): that Codeg can neither
  // get a token nor register the computer again until it signs in anew. A
  // token already issued runs out within six hours (TOKEN_TTL).
  app.delete('/me/relay/hosts/:id', async (c) => {
    if (!fromSite(c) || !browserOnly(c)) return c.json({ error: 'forbidden' }, 403);
    const id = c.req.param('id');
    if (!uuid(id)) return c.json({ error: 'invalid_request' }, 400);
    const body = await objectBody(c.req.raw, ['expected_srn']);
    if (!body || !Number.isSafeInteger(body.expected_srn)) return c.json({ error: 'invalid_request' }, 400);
    const user = await session(c);
    if (!user) return c.json({ error: 'signed_out' }, 401);
    if (user.number !== body.expected_srn) return c.json({ error: 'account_changed' }, 409);
    const db = c.env.DB;
    const [removed, , named] = await db.batch([
      db.prepare(`UPDATE relay_hosts SET removed_at = ${NOW} WHERE id = ?1 AND user_id = ?2 AND removed_at IS NULL`).bind(id, user.id),
      db.prepare(`UPDATE client_sessions SET revoked_at = COALESCE(revoked_at, ${NOW})
        WHERE user_id = ?2 AND id = (SELECT session_id FROM relay_hosts WHERE id = ?1 AND user_id = ?2 AND removed_at IS NOT NULL)`).bind(id, user.id),
      db.prepare('SELECT host_id, name FROM relay_hosts WHERE id = ?1 AND user_id = ?2').bind(id, user.id),
    ]);
    if (!removed.meta.changes) return c.json({ error: 'not_found' }, 404);
    const host = named.results[0] as { host_id: string; name: string } | undefined;
    later(audit(c.env, 'relay.host_removed', user.id, host ? { host_id: host.host_id, name: host.name } : undefined, c.req.raw));
    return c.json({ ok: true });
  });

  // This boundary never logs request objects, URLs, credentials or SQL binds.
  app.onError((_err, c) => c.json({ error: 'server_error' }, 500));
  return app;
}
