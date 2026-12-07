import type { Advisory } from './schemas';

/**
 * Advisories (db/harness/0009_extensions.sql): what a maintainer tells the
 * clients that installed an item, for any kind. /resolve gives an item's
 * advisories with each answer that is out, and a version's install info
 * gives the ones that name its revision (or none). Codeg acts on them for
 * what it installed from Harness only ('disable' and 'remove' turn it off).
 * Written by scripts/harness-advisory.mjs; a withdrawn one is no longer
 * served.
 */

/** A row of the advisories table. */
export interface AdvisoryRow {
  id: string;
  item_id: string;
  severity: Advisory['severity'];
  action: Advisory['action'];
  /** JSON array of revisions; empty for all */
  revisions: string;
  summary_en: string | null;
  summary_zh: string | null;
  published_at: string;
  published_by: string;
  withdrawn_at: string | null;
  note: string | null;
}

/** An advisory as the API gives it. A revisions list that does not read as one names them all (the stricter reading). */
export function advisoryOf(row: AdvisoryRow): Advisory {
  let revisions: number[] = [];
  try {
    const parsed = JSON.parse(row.revisions) as unknown;
    if (Array.isArray(parsed)) revisions = parsed.filter((n): n is number => Number.isInteger(n) && n >= 1);
  } catch {}
  return {
    id: row.id,
    severity: row.severity,
    action: row.action,
    revisions,
    summary: { ...(row.summary_en ? { en: row.summary_en } : {}), ...(row.summary_zh ? { zh: row.summary_zh } : {}) },
    publishedAt: row.published_at,
  };
}

/** Whether an advisory names a revision: it lists it, or lists none (all). */
export function advisoryApplies(advisory: Advisory, revision: number): boolean {
  return advisory.revisions.length === 0 || advisory.revisions.includes(revision);
}

/**
 * The advisories in force for these items, newest first, by item id: one
 * statement for all of them (/resolve asks about up to a hundred). Withdrawn
 * ones are left out.
 */
export async function advisoriesFor(db: D1Database, itemIds: string[]): Promise<Map<string, Advisory[]>> {
  const out = new Map<string, Advisory[]>();
  const ids = [...new Set(itemIds)];
  if (!ids.length) return out;
  // the list as one JSON parameter, as /resolve asks: a statement takes at most a hundred parameters
  const { results } = await db
    .prepare(
      `SELECT id, item_id, severity, action, revisions, summary_en, summary_zh, published_at, published_by, withdrawn_at, note
         FROM advisories WHERE withdrawn_at IS NULL AND item_id IN (SELECT value FROM json_each(?1))
        ORDER BY published_at DESC, id DESC`,
    )
    .bind(JSON.stringify(ids))
    .all<AdvisoryRow>();
  for (const r of results) out.set(r.item_id, [...(out.get(r.item_id) ?? []), advisoryOf(r)]);
  return out;
}

/** The advisories in force that name a revision of an item, for its install info. */
export async function advisoriesForRevision(db: D1Database, itemId: string, revision: number): Promise<Advisory[]> {
  return ((await advisoriesFor(db, [itemId])).get(itemId) ?? []).filter((a) => advisoryApplies(a, revision));
}
