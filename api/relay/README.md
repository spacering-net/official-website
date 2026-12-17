# Codeg relay hosting operations

SpaceRing's side of Codeg's relay (Codeg's `docs/relay-protocol.md`, section 8):
it registers the computers whose Codeg uses SpaceRing's relay, signs the
tokens the relay admits them with, publishes the keys that check those
tokens, and publishes the regions and their relay nodes. Each node
(`jp-1.relay.codeg.app` …) is Codeg's `codeg-relay` program on its own
machine (Codeg's `docs/relay-hosting.md`). SpaceRing never learns which
phones or browsers reach a computer.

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
  - A node `url` is an `https://` origin (no port, path or user info) whose
    host ends with `.relay.codeg.app`; no two nodes share one.
  - `api` is `https://spacering.net` or an `https://` origin whose host ends
    with `.spacering.net` (never a relay host).
  - `shellDomain` is a lowercase host ending with `.relay.codeg.app`,
    different for each region; no node host is a `shellDomain` or lies
    under one.
  - Every `shellDomain` less its first label is the same parent
    (`relay.codeg.app`), and every node host lies under it.
  - `name` and each `names` entry are non-empty text; `retired` is a boolean.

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
  limit). Missing numbers take the built-in defaults (free 2/4/4/2 MiB/s,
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
every computer in the region, so `relay/hosts`, `relay/token` and
`relay/regions` skip the per-address `CLIENT_LIMIT`
(`api/clients/routes.ts`): the first two are limited per account, the third
is public and cached.

## API

All bodies are flat JSON (unknown or repeated names are refused). Codeg's
calls take its connection's Bearer token (no cookie) and need the scope
`profile:read relay:host`; one without it gets `403 insufficient_scope`, and
Codeg asks the person to sign in again. An invalid, expired or revoked token
gets `401 invalid_token`.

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
- `POST /api/client/v1/relay/token`, `{ host_id }`: `200 { token, expires_at,
  tier, limits: { hosts, devices, conns, bps }, regionsRev }` (`expires_at` in
  Unix seconds; `regionsRev` the `rev` of `RELAY_REGIONS`: a Codeg holding an
  older one fetches the regions again); `404 host_not_registered`;
  `403 host_removed`; `429` (30 a minute per account); `503 unavailable`
  while the keys or the regions are not set up. Never registers. Counts as a
  use of the connection (renewed at most daily, as `/me` is). The token is
  good on every node; Codeg sends it only to nodes of the regions.
- `GET /api/client/v1/relay/regions` (no credentials): `200` with the
  validated `RELAY_REGIONS` (above), `Cache-Control: public, max-age=60`;
  `503 unavailable` while it is missing or invalid. Codeg fetches it from its
  region's `api` first; relay nodes fetch it for their directory.
- The token: a compact JWS, header `{ alg: "EdDSA", kid, typ: "JWT" }`, claims
  `iss` (the site's origin), `aud: "codeg-relay"`, `sub` (the SRN, decimal),
  `hid`, `tier`, `lim`, `iat`, `exp` (`iat` + 21600, six hours: the
  protocol's ceiling), `jti`.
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
token requests. Deleting an account deletes its computers and its plan.
