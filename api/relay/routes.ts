/**
 * Relay hosting (Codeg's relay protocol, section 8): SpaceRing registers the
 * computers whose Codeg uses its relay, signs the tokens the relay nodes
 * admit them with, and publishes the regions those nodes belong to. SpaceRing
 * never learns which phones or browsers reach a computer; that stays between
 * the computer and its devices.
 *
 *   POST   /api/client/v1/relay/hosts   register this computer (Codeg's Bearer, relay:host)
 *   POST   /api/client/v1/relay/token   a relay token for a registered computer (the same)
 *   GET    /api/client/v1/relay/regions the regions and their relay nodes (public)
 *   GET    /api/me/relay/hosts          the account's computers, its tier and limits (website cookie)
 *   DELETE /api/me/relay/hosts/:id      remove one (cookie, the site's Origin, expected_srn)
 *   GET    /.well-known/codeg-relay/jwks.json   the public keys (relayJwks, served by api/index.ts)
 *
 * Mounted inside the client routes (api/clients/routes.ts), whose middleware
 * sets the no-store headers and limits requests per address, except these
 * three Codeg calls: they may arrive through a region's proxy
 * (`<region>.spacering.net` forwards `/api/client/v1/relay/*`), where the
 * address is the node's. Registration and tokens are limited per account
 * below; the regions are public and cached.
 */
import { Hono, type Context } from 'hono';
import { audit } from '../audit';
import { later } from '../context';
import { uuidv7 } from '../ids';
import type { SessionUser } from '../rings/routes';
import { useConnection, type Connection } from '../clients/connection';
import { displayText, limited, NOW, objectBody, RELAY_SCOPE } from '../clients/protocol';
import { regionRules, regions, tiers, withLimits, type Limits, type RegionsConfig, type Tier } from './config';
import { b64u, fromB64u, HOST_ID, hostId, jwks, registrationSigned, signingKeys, signToken, type SigningKey } from './keys';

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
/** Per account and minute: token requests (a computer asks about every five hours), registrations. */
const TOKEN_LIMIT = 30;
const REGISTER_LIMIT = 10;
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

  /** Codeg's connection, from its Bearer token alone, holding relay:host; or the answer refusing it. */
  const connection = async (c: C): Promise<{ conn: Connection; error?: undefined } | { conn?: undefined; error: Response }> => {
    const token = tokenFrom(c);
    if (!token || c.req.header('cookie')) return { error: c.json({ error: 'invalid_token' }, 401) };
    const conn = await useConnection(c.env, token);
    if (!conn) return { error: c.json({ error: 'invalid_token' }, 401) };
    // signed in before relay hosting existed, or without asking for it: Codeg signs in again
    if (conn.scope !== RELAY_SCOPE) return { error: c.json({ error: 'insufficient_scope' }, 403) };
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
  app.post('/client/v1/relay/token', async (c) => {
    const { conn, error } = await connection(c);
    if (error) return error;
    if (await limited(c.env, 'relay-token', conn.user_id, TOKEN_LIMIT)) return rateError(c);
    const b = await objectBody(c.req.raw, ['host_id']);
    if (!b || typeof b.host_id !== 'string' || !HOST_ID.test(b.host_id)) return c.json({ error: 'invalid_request' }, 400);
    const host = b.host_id;
    let keys: SigningKey[];
    let config: RegionsConfig;
    try {
      keys = signingKeys(c.env.RELAY_SIGNING_KEYS);
      config = regions(c.env.RELAY_REGIONS, regionRules(c.env.SITE_URL));
    } catch {
      return c.json({ error: 'unavailable' }, 503);
    }
    const result = await c.env.DB.prepare(`UPDATE relay_hosts SET last_token_at = ${NOW}, session_id = ?3 WHERE host_id = ?1 AND user_id = ?2 AND removed_at IS NULL`)
      .bind(host, conn.user_id, conn.connection_id).run();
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
