# Codeg relay hosting operations

SpaceRing's side of Codeg's relay (Codeg's `docs/relay-protocol.md`, section 8):
it registers the computers whose Codeg uses SpaceRing's relay, signs the
tokens the relay admits them with, publishes the keys that check those
tokens, and publishes the regions and their relay nodes. Each node
(`jp-1.relay.codeg.app` …) is Codeg's `codeg-relay` program on its own
machine (Codeg's `docs/relay-hosting.md`). It also lets the Codeg mobile app
add a computer of its own account without a QR code: it lists the account's
computers and signs a short pairing ticket for one (below). SpaceRing never
learns which phones or browsers end up reaching a computer.

Relay nodes and the computers' pages (`<hostId>.jp.relay.codeg.app`) live
under `relay.codeg.app`, a domain apart from `spacering.net`, so a page a
relay serves is never same-site with this site: it cannot set cookies for
it or ride on its sign-in. Only the API origins (`spacering.net` and a
region's `<region>.spacering.net`) stay here.

## First deployment

1. Apply `db/migrations/0004_relay.sql` (`pnpm db:migrate:remote`). It rebuilds
   the three Codeg client tables to widen their checks (scope
   `profile:read relay:host`, client kind `server`), registers the public
   `codeg-server` client, and creates `relay_hosts` and `relay_plans`.
2. Make the signing keys and upload them (below): without them the JWKS and
   relay tokens answer 503, and registrations still work.
3. Check `RELAY_REGIONS` and `RELAY_TIERS` in `wrangler.jsonc`, then deploy.
4. Check `https://spacering.net/.well-known/codeg-relay/jwks.json` lists the
   key, then start the relay with
   `--auth srn --jwks-url https://spacering.net/.well-known/codeg-relay/jwks.json --issuer https://spacering.net`.
5. Check that Cloudflare bot protection does not challenge
   `/api/client/v1/relay/*` or `/.well-known/codeg-relay/*`: Codeg and the
   relay call them from Rust, not a browser, and through a region's proxy
   (below) they come from a relay node's address.

## Pairing from the mobile app

1. Apply `db/migrations/0005_mobile_pair.sql` (`pnpm db:migrate:remote`)
   **before** deploying the code: it adds the `mobile` client kind and the
   scope `profile:read relay:pair`, registers the public `codeg-mobile`
   client (`api/clients/README.md`), and adds `noise_pk`, `noise_sig` and
   `region` to `relay_hosts`, which the new code reads and writes. Take a D1
   bookmark first (`wrangler d1 time-travel info DB`), as for any migration.
2. Deploy. Everything is additive: older Codeg sends none of the new token
   fields and is answered as before; until a computer's Codeg reports its
   Noise key, the app shows it as needing an update (`409 host_outdated`).
3. Pairing tickets are signed with the relay signing keys (below) and
   checked with the same JWKS, so there is nothing more to set up. A relay
   accepts them from `codeg-relay` 0.1.4 on.

## Signing keys

`RELAY_SIGNING_KEYS` is a Worker secret: a JSON array of Ed25519 private JWKs,
each with a `kid` and a `status`: `active` (signs; exactly one), `next`
(published, not yet signing) or `retiring` (published, no longer signing).
The JWKS publishes the public half of all of them. A set that is not whole
(no active key, two, a repeated kid, a malformed key) publishes nothing and
signs nothing (503), rather than wipe the relay's cached keys.

Keep the file on a secure machine only; it is never committed. The script
writes it (mode 0600), never prints a private key, and never touches the Worker:

```sh
node scripts/relay-signing-key.mjs new --file /secure/relay-keys.json   # first key: active
npx wrangler secret put RELAY_SIGNING_KEYS < /secure/relay-keys.json
```

### Rotation

The relay caches the JWKS for ten minutes (it refetches on an unknown `kid`,
at most once a minute); a token lives six hours.

1. `node scripts/relay-signing-key.mjs new --file …` adds a `next` key. Upload.
2. Wait at least one hour, so every relay has the new public key.
3. `… promote --file … --kid <next kid>`: it signs from now on, and the old
   active key becomes `retiring`. Upload.
4. Keep the retiring key published until its last token has expired plus five
   minutes: at least 6 hours 5 minutes after step 3's upload. Then
   `… drop --file … --kid <retiring kid>` and upload.

If a private key may have leaked, skip the waiting: add and promote a new key,
drop the leaked one, upload once. What happens then:

- New logins: a relay refuses tokens signed by the leaked key once its cached
  JWKS no longer lists that `kid`, at its next refresh (at most ten minutes;
  a token naming an unknown `kid` makes it refetch at once, but the leaked
  `kid` is not unknown to it until then).
- Sessions already open: a relay checks a token only when a computer logs
  in, so a session is not ended by the key leaving the JWKS by itself.
  Relays from 0.1.2 on close the sessions that logged in with a `kid` their
  refreshed JWKS no longer lists, at that same refresh. With an older relay,
  restart every node once the JWKS has changed.
- Either way the computers reconnect, ask for a new token, and get one
  signed by the new key.

## Settings

- `RELAY_REGIONS` (var, JSON): the regions and their relay nodes, served as
  they are at `GET /api/client/v1/relay/regions` (below) and the same format
  Codeg builds in:

  ```json
  { "v": 1, "rev": 1, "regions": [{
      "id": "jp", "name": "Japan", "names": { "zh-CN": "日本", "ja": "日本" },
      "api": "https://spacering.net", "shellDomain": "jp.relay.codeg.app",
      "nodes": [{ "id": "jp-1", "url": "https://jp-1.relay.codeg.app", "weight": 1 }],
      "retired": false }] }
  ```

  `name` is English, `names` its translations by Codeg's locale codes. `api`
  is the origin Codeg calls the three relay endpoints on first (falling back
  to `https://spacering.net`). `shellDomain` is the region's entry and the
  suffix of each computer's page domain (`<hostId>.<shellDomain>`). `weight`
  (1–100, default 1) sets a node's share of computers. `retired: true` keeps
  the region working but offers it to nobody new.

  Raise `rev` with every change: Codeg adopts a configuration only when its
  `rev` is not lower than the one it has, and learns of a new one from the
  token response's `regionsRev` (so within one token's life, six hours).
  The whole configuration is refused (the regions and relay tokens answer
  `503 unavailable`) when any of these fails, as Codeg refuses it:

  - `v` is 1, `rev` an integer ≥ 1; 1–16 regions, 1–32 nodes each, at most
    64 nodes in all; at most 64 KiB as served.
  - Region and node IDs match `[a-z][a-z0-9-]{0,15}`, are not 26 base32
    characters (a host ID's shape), and are all different, regions and
    nodes together.
  - A node `url` is an `https://` origin (no path or user info; a port only
    when it is not 443) under any domain but `spacering.net`, never an IP
    address; no two nodes share one.
  - `api` is `https://spacering.net` or an `https://` origin whose host ends
    with `.spacering.net` (never a relay host).
  - `shellDomain` is a lowercase domain name, any but `spacering.net` or one
    under it, different for each region; no node host is a `shellDomain` or
    lies under one.
  - `name` and each `names` entry are non-empty text; `retired` is a boolean.

  Codeg up to 0.60.0, Codeg Mobile up to 2.3.0 and `codeg-relay` up to 0.1.6
  accept only hosts under `.relay.codeg.app`, without a port, and drop the
  whole configuration for the one they had when it names another. Before
  listing another domain, update every relay node, and expect older apps to
  stay on the last configuration they took.

  With `SITE_URL` on this machine (`wrangler dev`), a node or `api` may also
  be a plain http origin on loopback (`127.0.0.1`, `localhost`, `[::1]`, any
  port), outside the domain rules; never in production.

  Retiring a node: take it out, raise `rev`, deploy, and wait at least six
  hours (each computer moves off it at its next token), or have the node
  send `drain`; then stop it. Retiring a region: mark it `retired` first,
  remove it later; keep its page domains pointing at a running node.
- `RELAY_TIERS` (var): what each tier allows, `{ "free": {…}, "paid": {…} }`
  with `hosts` (computers per account), `devices` and `conns` (per computer:
  paired devices, concurrent connections) and `bps` (per computer, 0: no
  limit). Missing numbers take the built-in defaults (free 3/5/5/5 MiB/s,
  paid 10/16/16/unlimited). A lower limit applies to new tokens: within six
  hours everywhere.
- An account's tier: free unless `relay_plans` says otherwise. There is no
  payment flow yet:

  ```sh
  node scripts/relay-plan.mjs --srn 10000 --tier paid            # prints the SQL
  node scripts/relay-plan.mjs --srn 10000 --tier paid --apply    # runs it on production
  node scripts/relay-plan.mjs --srn 10000 --tier free --apply    # back to the default
  node scripts/relay-plan.mjs --srn 10000 --tier paid --limits '{"hosts":20}' --apply
  ```

  Lowering a tier leaves computers registered beyond the new quota in place;
  new ones are refused until the account is back under it.

## Region proxies

Where `spacering.net` (on Cloudflare) may be out of reach, a region's `api`
names its own origin, `<region>.spacering.net`, whose DNS points at the
region's nodes. Their reverse proxy forwards **only**
`/api/client/v1/relay/*` to `https://spacering.net` (`Host: spacering.net`)
and answers 404 for anything else; it logs neither bodies nor the
`Authorization` header (the SpaceRing sign-in token passes through it).
Codeg's relay setup (`docs/relay-hosting.md`) has the proxy configuration.

Requests through a proxy reach the Worker from the node's address, shared by
every computer in the region, so registration (`POST relay/hosts`),
`relay/token` and `relay/regions` skip the per-address `CLIENT_LIMIT`
(`api/clients/routes.ts`): the first two are limited per account, the regions
are public and cached. The mobile app's `GET relay/hosts` and
`relay/pair-ticket` keep the per-address limit (the app calls SpaceRing
itself) on top of their per-account one.

## API

All bodies are flat JSON (unknown or repeated names are refused). Codeg's
calls take its connection's Bearer token (no cookie) and need the scope
`profile:read relay:host`; one without it gets `403 insufficient_scope`, and
Codeg asks the person to sign in again. The mobile app's two calls (the list
and tickets, below) need `profile:read relay:pair` instead, which only the
mobile app can hold; neither scope does the other's work. An invalid,
expired or revoked token gets `401 invalid_token`.

- `POST /api/client/v1/relay/hosts`, `{ host_id, host_pk, name, ts, sig }`:
  `host_pk` the computer's Ed25519 public key (base64url, 32 bytes), `host_id`
  = base32lower(SHA-256(host_pk)[0..16]), `name` up to 64 characters, `ts`
  Unix seconds within 300 of now, `sig` (base64url, 64 bytes) over
  `"codeg-relay/register\n" + SRN + "\n" + host_id + "\n" + ts`. Answers
  `200 { host_id, status: "created" | "existing" | "restored" }`;
  `400 invalid_request | host_id_mismatch | stale_timestamp | bad_signature`;
  `409 host_taken` (another account's); `403 host_removed`;
  `403 { error: "host_limit", hosts: [{ host_id, name, created_at }] }`
  (`created_at` in Unix seconds); `429` (10 a minute per account).
  A computer another account removed may be registered to this one.
- `POST /api/client/v1/relay/token`, `{ host_id, noise_pk?, noise_sig?, region? }`:
  `200 { token, expires_at,
  tier, limits: { hosts, devices, conns, bps }, regionsRev }` (`expires_at` in
  Unix seconds; `regionsRev` the `rev` of `RELAY_REGIONS`: a Codeg holding an
  older one fetches the regions again); `404 host_not_registered`;
  `403 host_removed`; `429` (30 a minute per account); `503 unavailable`
  while the keys or the regions are not set up. Never registers. Counts as a
  use of the connection (renewed at most daily, as `/me` is). The token is
  good on every node; Codeg sends it only to nodes of the regions.
  A Codeg that can be paired from the app adds `noise_pk` (its X25519 Noise
  static key, base64url, 32 bytes, not of small order) and `noise_sig` (base64url,
  64 bytes: its identity key's Ed25519 signature over
  `"codeg-relay/noise\n"` followed by the raw key, the protocol's section
  9.2), always together, and `region` (`[a-z0-9-]{1,32}`, the region it
  chose). A signature that does not verify with the computer's registered
  `host_pk` gets `400 bad_noise_binding` and no token; a field malformed, or
  one of the pair alone, `400 invalid_request`. They are stored only with a
  token issued; a field left out leaves the stored value as it is.
- `GET /api/client/v1/relay/hosts` (the mobile app, `relay:pair`):
  `200 { hosts: [{ host_id, host_pk, name, region, noise_pk, noise_sig,
  last_seen_at }] }`, the account's computers not removed, oldest first;
  `region`, `noise_pk`, `noise_sig` are null until its Codeg reports them,
  `last_seen_at` is its last relay token (ISO, or null). The app checks each
  itself (`host_id` is the digest of `host_pk`, `noise_sig` binds `noise_pk`
  to it) before using it. `429` (30 a minute per account).
- `POST /api/client/v1/relay/pair-ticket` (the mobile app, `relay:pair`),
  `{ host_id, device_pk }`: `device_pk` the device's X25519 static key for
  this pairing (base64url, 32 bytes, not of small order). `200 { ticket,
  expires_at }` (Unix seconds); `404 host_not_found` (also for another
  account's computer, or a removed one); `409 host_outdated` (its Codeg has
  not reported a Noise key); `400 invalid_request`; `429` (30 a minute per
  account); `503 unavailable` while the keys are not set up. The app asks
  for a new ticket for every attempt; the relay and the computer each accept
  a ticket once.
- `GET /api/client/v1/relay/regions` (no credentials): `200` with the
  validated `RELAY_REGIONS` (above), `Cache-Control: public, max-age=60`;
  `503 unavailable` while it is missing or invalid. Codeg fetches it from its
  region's `api` first; relay nodes fetch it for their directory.
- The token: a compact JWS, header `{ alg: "EdDSA", kid, typ: "JWT" }`, claims
  `iss` (the site's origin), `aud: "codeg-relay"`, `sub` (the SRN, decimal),
  `hid`, `tier`, `lim`, `iat`, `exp` (`iat` + 21600, six hours: the
  protocol's ceiling), `jti`.
- The pairing ticket: the same kind of JWS by the same active key, claims
  `iss`, `aud: "codeg-relay-pair"` (so neither passes for the other), `sub`
  (the SRN of the app's account), `hid`, `dpk` (the `device_pk` asked for),
  `iat`, `exp` (`iat` + 300, five minutes), `jti` (16 random bytes,
  base64url). The relay checks it, and that `sub` is the account the
  computer logged in with; the computer checks it again, and that `dpk` is
  the key the device's handshake used (Codeg's relay protocol, section 8.5).
- `GET /api/me/relay/hosts` (website cookie): `{ account_srn, tier, limits,
  hosts: [{ id, host_id, name, created_at, last_token_at }] }`, removed ones left out.
- `DELETE /api/me/relay/hosts/:id` (cookie, the site's exact Origin, JSON
  `{ expected_srn }`, as the other console changes): marks the computer
  removed and revokes the Codeg connection that registered it (or last got a
  token for it). That Codeg can neither get a token nor register the computer
  again; signing in anew lets it restore it, within the quota. A relay
  session already open lasts until its token expires: at most six hours.
- `GET /.well-known/codeg-relay/jwks.json`: `{ keys: [{ kty: "OKP", crv: "Ed25519", x, kid, alg: "EdDSA", use: "sig" }] }`,
  cached five minutes.

The audit log records registrations, restorations and removals only, never
token requests, lists or tickets. Deleting an account deletes its computers and its plan.
