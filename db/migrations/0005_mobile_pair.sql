-- Data version 5: the Codeg mobile app adds computers from its SpaceRing
-- account (see 0001 for the conventions).
--
-- 1. A fourth public client kind: `mobile`, for the Codeg phone and tablet
--    app. Its one callback is the HTTPS address the app has claimed
--    (universal link / verified app link), https://codeg.app/srn/callback,
--    the code returned in the fragment; its grant is `srn-mobile-code-v1`.
-- 2. A third scope, `profile:read relay:pair`: list the account's relay
--    computers and get pairing tickets for them (api/relay/). It belongs to
--    the mobile app alone, and the mobile app may hold nothing else: a row
--    whose grant is the mobile one holds that scope, and no other row does.
-- 3. relay_hosts records each computer's Noise static key, the signature
--    binding it to the computer's identity key, and its relay region, which
--    the computer reports when it asks for a relay token.
--
-- The three client tables are rebuilt exactly as in 0004 (SQLite cannot
-- change a CHECK constraint): a new table, every row copied unchanged, the
-- old one dropped, the new one renamed, its indexes and trigger made again.
-- Deferring foreign keys lets the children point at a parent that is gone
-- until the rename; every reference is whole again by the end.
PRAGMA defer_foreign_keys = on;

CREATE TABLE client_registrations_v5 (
  client_id TEXT PRIMARY KEY,
  client_type TEXT NOT NULL CHECK (client_type IN ('desktop', 'web', 'server', 'mobile')),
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
    OR (client_type = 'server' AND secret_hash IS NULL AND client_id = 'codeg-server' AND redirect_uri = '/srn-callback/')
    OR (client_type = 'mobile' AND secret_hash IS NULL AND client_id GLOB 'codeg-mobile*' AND redirect_uri = 'https://codeg.app/srn/callback'))
) STRICT;
INSERT INTO client_registrations_v5 (client_id, client_type, owner_user_id, name, redirect_uri, enabled, revision, secret_hash, secret_version, created_at, updated_at)
SELECT client_id, client_type, owner_user_id, name, redirect_uri, enabled, revision, secret_hash, secret_version, created_at, updated_at FROM client_registrations;
DROP TABLE client_registrations;
ALTER TABLE client_registrations_v5 RENAME TO client_registrations;
-- A Web registration is created with a maintainer; only a later account
-- deletion may leave it without one.
CREATE TRIGGER client_registrations_owner BEFORE INSERT ON client_registrations
WHEN NEW.client_type = 'web' AND NEW.owner_user_id IS NULL
BEGIN SELECT RAISE(ABORT, 'web registration requires an owner'); END;
INSERT INTO client_registrations (client_id, client_type, name, redirect_uri, created_at, updated_at)
VALUES ('codeg-mobile', 'mobile', 'Codeg Mobile', 'https://codeg.app/srn/callback', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now'));

CREATE TABLE client_login_requests_v5 (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL UNIQUE,
  client_id TEXT NOT NULL REFERENCES client_registrations(client_id),
  registration_revision INTEGER NOT NULL,
  secret_version INTEGER NOT NULL,
  -- The registration's redirect when the request was made; redirect_uri is
  -- the exact address used (for desktop, with the loopback port; for server,
  -- the instance's origin with /srn-callback/).
  registration_redirect_uri TEXT NOT NULL,
  grant_kind TEXT NOT NULL CHECK (grant_kind IN ('srn-desktop-code-v1', 'srn-web-code-v1', 'srn-server-code-v1', 'srn-mobile-code-v1')),
  scope TEXT NOT NULL CHECK (scope IN ('profile:read', 'profile:read relay:host', 'profile:read relay:pair')),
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
  consumed_at TEXT,
  -- relay:pair is the mobile app's, and the mobile app's only
  CHECK ((grant_kind = 'srn-mobile-code-v1') = (scope = 'profile:read relay:pair'))
) STRICT;
INSERT INTO client_login_requests_v5 (id, request_id, client_id, registration_revision, secret_version, registration_redirect_uri, grant_kind, scope, redirect_uri, state,
  code_challenge, challenge_method, installation_id, platform, device_name, status, user_id, code_hash, code_expires_at, expires_at, created_at, decided_at, consumed_at)
SELECT id, request_id, client_id, registration_revision, secret_version, registration_redirect_uri, grant_kind, scope, redirect_uri, state,
  code_challenge, challenge_method, installation_id, platform, device_name, status, user_id, code_hash, code_expires_at, expires_at, created_at, decided_at, consumed_at
FROM client_login_requests;
DROP TABLE client_login_requests;
ALTER TABLE client_login_requests_v5 RENAME TO client_login_requests;
CREATE INDEX client_login_requests_expiry ON client_login_requests(expires_at);

CREATE TABLE client_sessions_v5 (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL REFERENCES client_registrations(client_id),
  grant_kind TEXT NOT NULL CHECK (grant_kind IN ('srn-desktop-code-v1', 'srn-web-code-v1', 'srn-server-code-v1', 'srn-mobile-code-v1')),
  scope TEXT NOT NULL CHECK (scope IN ('profile:read', 'profile:read relay:host', 'profile:read relay:pair')),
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
  revoked_at TEXT,
  -- relay:pair is the mobile app's, and the mobile app's only
  CHECK ((grant_kind = 'srn-mobile-code-v1') = (scope = 'profile:read relay:pair'))
) STRICT;
INSERT INTO client_sessions_v5 (id, user_id, client_id, grant_kind, scope, installation_id, platform, device_name, client_origin, token_hash, source_request_id,
  created_at, last_used_at, renewed_at, expires_at, revoked_at)
SELECT id, user_id, client_id, grant_kind, scope, installation_id, platform, device_name, client_origin, token_hash, source_request_id,
  created_at, last_used_at, renewed_at, expires_at, revoked_at
FROM client_sessions;
DROP TABLE client_sessions;
ALTER TABLE client_sessions_v5 RENAME TO client_sessions;
CREATE INDEX client_sessions_user ON client_sessions(user_id, id);
CREATE INDEX client_sessions_expiry ON client_sessions(expires_at);

PRAGMA defer_foreign_keys = off;

-- What the mobile app needs to reach a computer, reported by the computer
-- with each relay token request (POST /api/client/v1/relay/token) and null
-- until a Codeg that knows them asks: noise_pk, its X25519 Noise static key
-- (base64url, 32 bytes); noise_sig, the Ed25519 signature by its identity key
-- (host_pk) over "codeg-relay/noise\n" || that key (base64url, 64 bytes),
-- checked before it is stored and checked again by the app; region, the
-- relay region it has chosen. The key and its signature are written together.
ALTER TABLE relay_hosts ADD COLUMN noise_pk TEXT;
ALTER TABLE relay_hosts ADD COLUMN noise_sig TEXT;
ALTER TABLE relay_hosts ADD COLUMN region TEXT;
