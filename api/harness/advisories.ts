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

/** An advisory as the API gives it. */
export function advisoryOf(row: AdvisoryRow): Advisory {
  // NOT_IMPLEMENTED(S1)
  throw new Error('NOT_IMPLEMENTED(S1)');
}

/** Whether an advisory names a revision: it lists it, or lists none (all). */
export function advisoryApplies(advisory: Advisory, revision: number): boolean {
  // NOT_IMPLEMENTED(S1)
  throw new Error('NOT_IMPLEMENTED(S1)');
}

/**
 * The advisories in force for these items, newest first, by item id: one
 * statement for all of them (/resolve asks about up to a hundred). Withdrawn
 * ones are left out.
 */
export async function advisoriesFor(db: D1Database, itemIds: string[]): Promise<Map<string, Advisory[]>> {
  // NOT_IMPLEMENTED(S1)
  throw new Error('NOT_IMPLEMENTED(S1)');
}

/** The advisories in force that name a revision of an item, for its install info. */
export async function advisoriesForRevision(db: D1Database, itemId: string, revision: number): Promise<Advisory[]> {
  // NOT_IMPLEMENTED(S1)
  throw new Error('NOT_IMPLEMENTED(S1)');
}
