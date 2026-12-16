-- Data version 4: Codeg relay hosting (see 0001 for the conventions).
--
-- 1. Codeg connections may also hold `relay:host`, which lets the Codeg that
--    holds one register its computer for SpaceRing's relay and get relay
--    tokens for it (api/relay/). Logins ask for `profile:read relay:host`;
--    connections made before keep `profile:read`.
-- 2. A third public client kind: `server`, for a codeg-server instance's own
--    account. Its callback is not registered ahead: any http or https origin
--    with the fixed path /srn-callback/, the code returned in the fragment.
--    The stored redirect_uri is that path alone (api/clients/protocol.ts).
-- 3. relay_hosts and relay_plans.
--
-- SQLite cannot change a CHECK constraint, so the three client tables are
-- rebuilt: a new table, the rows copied, the old one dropped, the new one
-- renamed, its indexes and trigger made again. Dropping client_registrations
-- leaves the rows of client_login_requests and client_sessions pointing at a
-- table that is gone until the rename; D1 runs a migration in one
-- transaction, and deferring foreign keys lets it pass through that moment
-- (nothing cascades: neither child declares ON DELETE for that key). The
-- pragma is set off again at the end, which drops the violations counted
-- while the parent was gone; every reference is whole again by then.
PRAGMA defer_foreign_keys = on;

CREATE TABLE client_registrations_v4 (
  client_id TEXT PRIMARY KEY,
  client_type TEXT NOT NULL CHECK (client_type IN ('desktop', 'web', 'server')),
  -- The maintainer of a Web instance. Deleting that account leaves the
  -- registration inactive (see api/clients/routes.ts) until it is reassigned.
  owner_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  revision INTEGER NOT NULL DEFAULT 1,
  secret_hash TEXT,
  secret_version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((client_type = 'desktop' AND secret_hash IS NULL AND client_id GLOB 'codeg-desktop*' AND redirect_uri GLOB 'http://127.0.0.1/*')
    OR (client_type = 'web' AND secret_hash IS NOT NULL AND client_id GLOB 'codeg-web-*' AND redirect_uri GLOB 'https://*/auth/srn/callback')
    OR (client_type = 'server' AND secret_hash IS NULL AND client_id = 'codeg-server' AND redirect_uri = '/srn-callback/'))
) STRICT;
INSERT INTO client_registrations_v4 (client_id, client_type, owner_user_id, name, redirect_uri, enabled, revision, secret_hash, secret_version, created_at, updated_at)
SELECT client_id, client_type, owner_user_id, name, redirect_uri, enabled, revision, secret_hash, secret_version, created_at, updated_at FROM client_registrations;
DROP TABLE client_registrations;
ALTER TABLE client_registrations_v4 RENAME TO client_registrations;
-- A Web registration is created with a maintainer; only a later account
-- deletion may leave it without one.
CREATE TRIGGER client_registrations_owner BEFORE INSERT ON client_registrations
WHEN NEW.client_type = 'web' AND NEW.owner_user_id IS NULL
BEGIN SELECT RAISE(ABORT, 'web registration requires an owner'); END;
INSERT INTO client_registrations (client_id, client_type, name, redirect_uri, created_at, updated_at)
VALUES ('codeg-server', 'server', 'Codeg Server', '/srn-callback/', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now'));

CREATE TABLE client_login_requests_v4 (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL UNIQUE,
  client_id TEXT NOT NULL REFERENCES client_registrations(client_id),
  registration_revision INTEGER NOT NULL,
  secret_version INTEGER NOT NULL,
  -- The registration's redirect when the request was made; redirect_uri is
  -- the exact address used (for desktop, with the loopback port; for server,
  -- the instance's origin with /srn-callback/).
  registration_redirect_uri TEXT NOT NULL,
  grant_kind TEXT NOT NULL CHECK (grant_kind IN ('srn-desktop-code-v1', 'srn-web-code-v1', 'srn-server-code-v1')),
  scope TEXT NOT NULL CHECK (scope IN ('profile:read', 'profile:read relay:host')),
  redirect_uri TEXT NOT NULL,
  state TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  challenge_method TEXT NOT NULL CHECK (challenge_method = 'S256'),
  installation_id TEXT NOT NULL,
  platform TEXT NOT NULL,
  device_name TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'authorized', 'denied', 'consumed')),
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT UNIQUE,
  code_expires_at TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  decided_at TEXT,
  consumed_at TEXT
) STRICT;
INSERT INTO client_login_requests_v4 (id, request_id, client_id, registration_revision, secret_version, registration_redirect_uri, grant_kind, scope, redirect_uri, state,
  code_challenge, challenge_method, installation_id, platform, device_name, status, user_id, code_hash, code_expires_at, expires_at, created_at, decided_at, consumed_at)
SELECT id, request_id, client_id, registration_revision, secret_version, registration_redirect_uri, grant_kind, scope, redirect_uri, state,
  code_challenge, challenge_method, installation_id, platform, device_name, status, user_id, code_hash, code_expires_at, expires_at, created_at, decided_at, consumed_at
FROM client_login_requests;
DROP TABLE client_login_requests;
ALTER TABLE client_login_requests_v4 RENAME TO client_login_requests;
CREATE INDEX client_login_requests_expiry ON client_login_requests(expires_at);

CREATE TABLE client_sessions_v4 (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL REFERENCES client_registrations(client_id),
  grant_kind TEXT NOT NULL CHECK (grant_kind IN ('srn-desktop-code-v1', 'srn-web-code-v1', 'srn-server-code-v1')),
  scope TEXT NOT NULL CHECK (scope IN ('profile:read', 'profile:read relay:host')),
  installation_id TEXT NOT NULL,
  platform TEXT NOT NULL,
  device_name TEXT,
  -- A server connection's instance (the origin it returned to), so the
  -- console can name it; null for the other kinds.
  client_origin TEXT,
  token_hash TEXT NOT NULL UNIQUE,
  -- Retained as an immutable one-time uniqueness guard, even after request cleanup.
  source_request_id TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  last_used_at TEXT NOT NULL,
  renewed_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
) STRICT;
INSERT INTO client_sessions_v4 (id, user_id, client_id, grant_kind, scope, installation_id, platform, device_name, client_origin, token_hash, source_request_id,
  created_at, last_used_at, renewed_at, expires_at, revoked_at)
SELECT id, user_id, client_id, grant_kind, scope, installation_id, platform, device_name, NULL, token_hash, source_request_id,
  created_at, last_used_at, renewed_at, expires_at, revoked_at
FROM client_sessions;
DROP TABLE client_sessions;
ALTER TABLE client_sessions_v4 RENAME TO client_sessions;
CREATE INDEX client_sessions_user ON client_sessions(user_id, id);
CREATE INDEX client_sessions_expiry ON client_sessions(expires_at);

PRAGMA defer_foreign_keys = off;

-- A computer whose Codeg uses SpaceRing's relay. host_id is derived from the
-- computer's Ed25519 key (base32 of the first 16 bytes of its SHA-256), which
-- it proved it holds when it registered. removed_at is a tombstone: a host
-- removed in the console stays here, so the Codeg that registered it cannot
-- quietly register it again (api/relay/routes.ts). session_id is the Codeg
-- connection that registered it or last got a token for it, revoked when the
-- host is removed. It is deliberately not a foreign key: connections are
-- deleted by the daily cleanup, and the tombstone must outlive them.
CREATE TABLE relay_hosts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  host_id TEXT NOT NULL UNIQUE CHECK (length(host_id) = 26),
  host_pk TEXT NOT NULL,
  name TEXT NOT NULL,
  session_id TEXT,
  created_at TEXT NOT NULL,
  last_token_at TEXT,
  removed_at TEXT
) STRICT;
CREATE INDEX relay_hosts_user ON relay_hosts(user_id, removed_at);

-- The relay tier of an account; no row means free. `limits` may override
-- some of the tier's numbers (JSON: hosts, devices, conns, bps). Set by
-- operators only (scripts/relay-plan.mjs).
CREATE TABLE relay_plans (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  tier TEXT NOT NULL CHECK (tier IN ('free', 'paid')),
  limits TEXT CHECK (limits IS NULL OR json_valid(limits)),
  updated_at TEXT NOT NULL
) STRICT;
