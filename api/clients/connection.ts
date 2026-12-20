import { hash, NOW, PAIR_SCOPE, SCOPES_SQL } from './protocol';

/**
 * Codeg connections (client_sessions) as their Bearer tokens prove them: the
 * login routes (api/clients/routes.ts) and relay hosting (api/relay/routes.ts)
 * both check them the same way.
 */

/** A Codeg connection in use, with the account it belongs to (useConnection). */
export interface Connection {
  connection_id: string;
  user_id: string;
  /** when it was made: relay hosting compares it with a removal */
  created_at: string;
  expires_at: string;
  scope: string;
  number: number;
  name: string;
  image: string | null;
}

// Enabled, and for Web still with a maintainer (deleting that account leaves it inactive).
export const registrationActive = `r.enabled = 1 AND (r.client_type IN ('desktop', 'server', 'mobile') OR r.owner_user_id IS NOT NULL)`;
// Each kind of client with its own kind of grant, so none can use another's;
// and relay:pair with the mobile app's grant only, both ways (as the schema
// also insists).
export const grantMatches = (alias: string) => `(((r.client_type = 'desktop' AND ${alias}.grant_kind = 'srn-desktop-code-v1')
  OR (r.client_type = 'web' AND ${alias}.grant_kind = 'srn-web-code-v1')
  OR (r.client_type = 'server' AND ${alias}.grant_kind = 'srn-server-code-v1')
  OR (r.client_type = 'mobile' AND ${alias}.grant_kind = 'srn-mobile-code-v1'))
  AND ((r.client_type = 'mobile') = (${alias}.scope = '${PAIR_SCOPE}')))`;
const sessionValid = `s.revoked_at IS NULL AND s.expires_at > ${NOW} AND s.scope IN ${SCOPES_SQL} AND ${registrationActive} AND ${grantMatches('s')}`;

/**
 * The connection a client's Bearer token belongs to, if it is still valid,
 * counted as used: use is recorded hourly and the expiry renewed at most
 * daily, so most checks are reads. The write repeats the validity test: it
 * cannot revive a connection revoked or expired in the meantime.
 */
export async function useConnection(env: Env, token: string): Promise<Connection | null> {
  const tokenHash = await hash(token);
  const read = () =>
    env.DB.prepare(`SELECT s.id AS connection_id, s.user_id, s.created_at, s.expires_at, s.scope, u.number, u.name, u.image,
        (s.last_used_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 hour') OR s.renewed_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now','-24 hours')) AS due
      FROM client_sessions s JOIN client_registrations r ON r.client_id = s.client_id JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?1 AND ${sessionValid}`).bind(tokenHash).first<Connection & { due: number }>();
  const row = await read();
  if (!row?.due) return row;
  await env.DB.prepare(`UPDATE client_sessions SET last_used_at = ${NOW},
    expires_at = CASE WHEN renewed_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now','-24 hours') THEN MAX(expires_at, strftime('%Y-%m-%dT%H:%M:%fZ','now','+30 days')) ELSE expires_at END,
    renewed_at = CASE WHEN renewed_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now','-24 hours') THEN ${NOW} ELSE renewed_at END
    WHERE id IN (SELECT s.id FROM client_sessions s JOIN client_registrations r ON r.client_id = s.client_id WHERE s.token_hash = ?1 AND ${sessionValid})`).bind(tokenHash).run();
  return read();
}
