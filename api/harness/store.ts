import { uuidv7 } from '../ids';
import { buildZip, putArchive, putBlob, sha256, type PackageFile } from './files';
import { renderMarkdown } from './markdown';
import type { Checks, ItemKind, ItemStatus, Listing, PinnedPackage, Risk } from './model';
import type { PluginComponent } from './plugin';
import type { PermissionProfile } from './scan/permissions';
import { docsFor, searchDoc, searchStatements, type SearchDoc } from './search';
import { loadTags } from './tags';

/** Who an imported item is published under, as its source names them. */
export interface PublisherRef {
  handle: string;
  kind: 'github' | 'domain';
  name: string;
  githubLogin?: string;
  githubId?: number;
  domain?: string;
  /** a new publisher already known to publish in bulk (registry imports count ahead) */
  bulk?: boolean;
}

/** One imported (or, from H2, uploaded) version of an item, checked and ready to keep. */
export interface VersionInput {
  /** where it came from, stable across imports: 'registry:<server name>', 'github:<owner>/<repo>:<path>' */
  sourceKey: string;
  source: 'registry' | 'github';
  publisher: PublisherRef;
  /** the item's name under its publisher (text.ts NAME_RE); another is chosen if it is taken */
  name: string;
  kind: ItemKind;
  listing: Listing;
  repositoryUrl?: string | null;
  websiteUrl?: string | null;
  license?: string | null;
  runtime: string;
  /** what it installs; copies of the same thing published again under other names stay listed */
  dedupeKey?: string | null;
  /** the publisher owns what it installs (its repository is theirs): wins over a copy in the same import */
  owns?: boolean;
  version?: string | null;
  contentSha256: string;
  sourceCommit?: string | null;
  sourceUrl?: string | null;
  files: PackageFile[];
  /** the license lets us keep and hand out the files */
  hosted: boolean;
  metadata: unknown;
  permissions: PermissionProfile;
  checks: Checks;
  packages: PinnedPackage[];
  /** the description, as Markdown */
  readme?: string | null;
  excerpt?: string | null;
  /** when the source published this version */
  versionAt: string;
  risk: Risk;
  repoStars?: number | null;
  /** what its card shows besides the title and summary (items.card), by kind: a prompt's StoredPromptCard */
  card?: unknown;
  /** what its own signals add to its popularity (items.boost): a prompt's results */
  boost?: number;
  /** where it stands among its collection's items of its kind, from 1 (rankInputs): its share of their stars */
  rank?: number;
  /** names to try, in turn, when `name` is taken (a plugin's `<name>-plugin`); numbered after the last */
  altNames?: string[];
  /**
   * a plugin's version (docs/harness-plugins.md, section 4): saved as 'staged',
   * seen by no reader, and its item left as it is (a new one as a draft) until
   * the reconcile of the complete import makes it current
   */
  staged?: boolean;
  /** a plugin's skills and assistants, kept with a staged version (plugin_components) */
  components?: PluginComponent[];
  /**
   * a member of a plugin used whole, while plugins take their members off the
   * shelves: a new one is made deleted, and a deleted one stays deleted; which
   * are on the shelves is the reconcile's to change
   */
  member?: boolean;
  /**
   * an extension's (kind 'extension', api/harness/extension.ts): the
   * manifest id the item is bound to (items.extension_id, set when the item
   * is made, never changed: an existing item keeps the id it has, and the
   * import refuses a manifest that names another), and the version's grant
   * set as canonical JSON with its consent fingerprint (item_versions.grants,
   * .consent_sha256).
   */
  extension?: { id: string; grants: string; consentSha256: string };
}

export interface SaveResult {
  created: number;
  updated: number;
  unchanged: number;
  /** inputs not reached before the deadline, left for the next run */
  remaining: number;
  /**
   * source keys not saved because they would change what an extension item is
   * (a version of another kind for it, or one bound to another id; an
   * extension's version for an item of another kind): an item's kind and its
   * extension id never change
   */
  refused?: string[];
  /** new versions, by source key; for staged inputs, the version each stands for, new or not */
  versions: Map<string, string>;
}

/**
 * Where an item belongs. High risk waits for a person (pending); any reason
 * against the shelves keeps it listed; otherwise it is public. Removed items
 * stay removed: only a person brings one back.
 */
export function decideStatus(current: ItemStatus | undefined, risk: Risk, reasons: string[]): ItemStatus {
  if (current === 'removed') return 'removed';
  if (risk === 'high') return 'pending';
  return reasons.length ? 'listed' : 'public';
}

/**
 * log10(1 + stars), with what the item's own signals add (`boost`), lowered for stuffed descriptions; installs join in H3.
 * A repository's stars are its items' together: the r-th of a collection (`rank`) counts a 1/r share of them, the
 * way attention to a collection's items usually falls off, so a collection of hundreds does not fill the shelves.
 */
export const popularityOf = (quality: number, repoStars: number | null | undefined, featured = false, boost = 0, rank = 1) =>
  Math.round(quality * (Math.log10(1 + Math.max(0, repoStars ?? 0) / Math.max(1, rank)) + boost + (featured ? 2 : 0)) * 1000) / 1000;

/** FNV-1a: an order of their own for items nothing else tells apart, the same on every run. */
const fnv = (text: string) => {
  let hash = 2166136261;
  for (const ch of text) hash = Math.imul(hash ^ ch.codePointAt(0)!, 16777619) >>> 0;
  return hash;
};

/**
 * Rank the items of one collection (a repository's import), kind by kind
 * (VersionInput.rank): by the popularity their own signals give them (a
 * careful description, a prompt's results), those kept off the shelves last,
 * ties in an order of their own. Until Harness has installs, nothing else
 * says which of a collection's items its stars are for.
 */
export function rankInputs(inputs: VersionInput[]): void {
  const off = (i: VersionInput) => i.risk === 'high' || i.checks.quality.reasons.length > 0 || i.checks.secrets.length > 0 || i.checks.format.errors.length > 0;
  const kinds = new Map<string, VersionInput[]>();
  for (const i of inputs) kinds.set(i.kind, [...(kinds.get(i.kind) ?? []), i]);
  for (const list of kinds.values()) {
    list
      .map((i) => ({ i, off: off(i), base: popularityOf(i.checks.quality.score, i.repoStars, false, i.boost ?? 0), tie: fnv(i.sourceKey) }))
      .sort((a, b) => Number(a.off) - Number(b.off) || b.base - a.base || a.tie - b.tie)
      .forEach((x, n) => (x.i.rank = n + 1));
  }
}

const json = (v: unknown) => JSON.stringify(v);
const unique = <T>(xs: T[]) => [...new Set(xs)];
const marks = (n: number, from = 1) => Array.from({ length: n }, (_, i) => `?${i + from}`).join(', ');

/** Run statements in batches of at most ~90, never splitting a group: each group is one item's change, all or nothing. */
export async function runGroups(db: D1Database, groups: D1PreparedStatement[][]): Promise<void> {
  let batch: D1PreparedStatement[] = [];
  for (const g of groups) {
    if (batch.length && batch.length + g.length > 90) {
      await db.batch(batch);
      batch = [];
    }
    batch.push(...g);
  }
  if (batch.length) await db.batch(batch);
}

interface ItemRow {
  id: string;
  kind: string;
  latest_version_id: string | null;
  covered_by: string | null;
  publisher_id: string;
  name: string;
  status: ItemStatus;
  listed_reasons: string;
  latest_revision: number;
  source_key: string;
  published_at: string | null;
  quality: number;
  repo_stars: number | null;
  popularity: number;
  featured: number;
  card: string | null;
  boost: number;
  dedupe_key: string | null;
  content_sha256: string | null;
  extension_id: string | null;
}

/**
 * Keep a set of versions: publishers and items created as needed, a new
 * revision only where the content changed, files and the package zip stored
 * in R2 by hash (when the license allows), then the search index brought up
 * to date. Each item's rows are written together or not at all. With a
 * deadline (a time in ms), no chunk is started after it: what is left is
 * counted in `remaining`, for a later run (where what was saved is unchanged).
 *
 * `collection`: the source-key prefix of a source whose importer already
 * keeps its items' dedupe keys apart (a prompt collection merges copies of a
 * prompt into one item). Its own items saved before do not count as holding
 * a key, since in this same import they may be changing or leaving: an entry
 * that takes over another's prompt is not a copy of it.
 */
export async function saveVersions(env: Env, inputs: VersionInput[], until?: number, collection?: string): Promise<SaveResult> {
  const result: SaveResult = { created: 0, updated: 0, unchanged: 0, remaining: 0, versions: new Map() };
  for (let i = 0; i < inputs.length; i += 40) {
    if (until !== undefined && Date.now() >= until) {
      result.remaining = inputs.length - i;
      break;
    }
    await saveChunk(env, inputs.slice(i, i + 40), result, collection);
  }
  return result;
}

/** Run these, at most `limit` at a time (a Worker has six connections open at once). */
async function inParallel(tasks: Iterable<() => Promise<unknown>>, limit = 6): Promise<void> {
  const queue = [...tasks];
  const worker = async () => {
    for (let task = queue.shift(); task; task = queue.shift()) await task();
  };
  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, worker));
}

async function saveChunk(env: Env, inputs: VersionInput[], result: SaveResult, collection?: string): Promise<void> {
  const db = env.HARNESS_DB;
  const now = new Date().toISOString();

  // what already exists: publishers, the items themselves, names in use, and holders of the same dedupe keys
  const handles = unique(inputs.map((i) => i.publisher.handle));
  const { results: pubRows } = await db
    .prepare(`SELECT id, handle, bulk, bulk_exempt FROM publishers WHERE handle IN (${marks(handles.length)})`)
    .bind(...handles)
    .all<{ id: string; handle: string; bulk: number; bulk_exempt: number }>();
  const publishers = new Map(pubRows.map((p) => [p.handle, p]));

  const keys = inputs.map((i) => i.sourceKey);
  const { results: itemRows } = await db
    .prepare(
      `SELECT i.id, i.kind, i.latest_version_id, i.covered_by, i.publisher_id, i.name, i.status, i.listed_reasons, i.latest_revision, i.source_key, i.published_at,
              i.quality, i.repo_stars, i.popularity, i.featured, i.card, i.boost, i.dedupe_key, v.content_sha256, i.extension_id
         FROM items i LEFT JOIN item_versions v ON v.id = i.latest_version_id
        WHERE i.source_key IN (${marks(keys.length)})`,
    )
    .bind(...keys)
    .all<ItemRow>();
  const existing = new Map(itemRows.map((r) => [r.source_key, r]));

  // names already used under these publishers (a cross product, filtered below)
  const pubIds = unique(pubRows.map((p) => p.id));
  const names = unique(inputs.map((i) => i.name));
  const taken = new Set<string>();
  if (pubIds.length) {
    const { results } = await db
      .prepare(`SELECT publisher_id, name FROM items WHERE publisher_id IN (${marks(pubIds.length)}) AND name IN (${marks(names.length, pubIds.length + 1)})`)
      .bind(...pubIds, ...names)
      .all<{ publisher_id: string; name: string }>();
    for (const r of results) taken.add(`${r.publisher_id}/${r.name}`);
  }
  /**
   * a free name under the publisher: the one asked for, else the first free of
   * `alts`, else the last of them with -2, -3, ... (cut short enough for the
   * number, never on a hyphen). Deleted items keep their names: they may come back.
   */
  const freeName = async (pubId: string, asked: string, alts: string[] = []) => {
    const all = [asked, ...alts];
    if (alts.length) {
      const { results } = await db
        .prepare(`SELECT name FROM items WHERE publisher_id = ?1 AND name IN (${marks(alts.length, 2)})`)
        .bind(pubId, ...alts)
        .all<{ name: string }>();
      for (const r of results) taken.add(`${pubId}/${r.name}`);
    }
    const free = all.find((n) => !taken.has(`${pubId}/${n}`));
    if (free) return free;
    const name = all[all.length - 1];
    const stem = (n: number) => name.slice(0, 63 - String(n).length).replace(/-+$/, '');
    const { results } = await db
      .prepare("SELECT name FROM items WHERE publisher_id = ?1 AND name LIKE ?2 || '%'")
      .bind(pubId, stem(99999))
      .all<{ name: string }>();
    for (const r of results) taken.add(`${pubId}/${r.name}`);
    let n = 2;
    while (taken.has(`${pubId}/${stem(n)}-${n}`)) n++;
    return `${stem(n)}-${n}`;
  };

  // Who holds each dedupe key: an item already on the shelves (or waiting for review) keeps it.
  // Among new ones in this set, an owner beats a copy; otherwise the first one wins.
  const dedupe = unique(inputs.map((i) => i.dedupeKey).filter((k): k is string => !!k));
  const holders = new Map<string, string>();
  const keptByDb = new Set<string>();
  if (dedupe.length) {
    const { results } = await db
      // a plugin's member that was public when the plugin took it keeps its key (docs/harness-plugins.md, section 4)
      .prepare(
        `SELECT dedupe_key, source_key FROM items WHERE dedupe_key IN (${marks(dedupe.length)})
            AND (status IN ('public', 'pending') OR (status = 'deleted' AND covered_by IS NOT NULL AND covered_status = 'public')) ORDER BY seq`,
      )
      .bind(...dedupe)
      .all<{ dedupe_key: string; source_key: string }>();
    for (const r of results) {
      if (holders.has(r.dedupe_key) || (collection && r.source_key.startsWith(collection))) continue;
      holders.set(r.dedupe_key, r.source_key);
      keptByDb.add(r.dedupe_key);
    }
  }
  for (const i of inputs) {
    if (!i.dedupeKey || keptByDb.has(i.dedupeKey) || i.staged || (i.member && !existing.has(i.sourceKey))) continue;
    const held = holders.get(i.dedupeKey);
    if (!held) holders.set(i.dedupeKey, i.sourceKey);
    else if (i.owns && !inputs.find((x) => x.sourceKey === held)?.owns) holders.set(i.dedupeKey, i.sourceKey);
  }
  const tagNames = new Map((await loadTags(db)).map((t) => [t.id, t]));

  // a staged input's item: its newest version, staged or not (revisions only grow)
  const newest = new Map<string, { id: string; revision: number; status: string; content_sha256: string; source_commit: string | null }>();
  const stagedIds = inputs.filter((i) => i.staged).map((i) => existing.get(i.sourceKey)?.id).filter((x): x is string => !!x);
  if (stagedIds.length) {
    const { results } = await db
      .prepare(`SELECT item_id, id, revision, status, content_sha256, source_commit FROM item_versions WHERE item_id IN (${marks(stagedIds.length)}) ORDER BY revision`)
      .bind(...stagedIds)
      .all<{ item_id: string; id: string; revision: number; status: string; content_sha256: string; source_commit: string | null }>();
    for (const r of results) newest.set(r.item_id, r);
  }

  const groups: D1PreparedStatement[][] = [];
  /** unchanged items coming on or off the shelves, whose search rows are written from what is stored of them */
  const restore: { group: D1PreparedStatement[]; id: string; version: string; fallback: SearchDoc }[] = [];
  /** R2 writes for the new versions, each object once (many skills share a file) */
  const writes = new Map<string, () => Promise<unknown>>();
  /** the bytes of the zips in `writes` */
  const queued = { bytes: 0 };

  for (const input of inputs) {
    const group: D1PreparedStatement[] = [];
    let pub = publishers.get(input.publisher.handle);
    if (!pub) {
      const p = input.publisher;
      pub = { id: uuidv7(), handle: p.handle, bulk: p.bulk ? 1 : 0, bulk_exempt: 0 };
      publishers.set(pub.handle, pub);
      group.push(
        db
          .prepare(
            `INSERT INTO publishers (id, handle, kind, github_id, github_login, domain, name, bulk, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9) ON CONFLICT (handle) DO NOTHING`,
          )
          .bind(pub.id, p.handle, p.kind, p.githubId ?? null, p.githubLogin ?? null, p.domain ?? null, p.name, pub.bulk, now),
      );
    } else if (input.publisher.githubId) {
      group.push(db.prepare('UPDATE OR IGNORE publishers SET github_id = ?1, updated_at = ?2 WHERE id = ?3 AND github_id IS NULL').bind(input.publisher.githubId, now, pub.id));
    }

    const old = existing.get(input.sourceKey);
    // an extension item stays what it is, bound to its id: no version of another kind (or another id) goes in
    // under it, and an extension's version never goes in under an item of another kind
    if (old && (old.kind === 'extension' || input.kind === 'extension') && (old.kind !== input.kind || (input.extension?.id ?? null) !== old.extension_id)) {
      (result.refused ??= []).push(input.sourceKey);
      if (group.length) groups.push(group);
      continue;
    }
    if (input.staged) {
      // a plugin's version: compared with the one readers see, and with the newest staged one (the same
      // import, run again after a deadline), never with an older one; it goes in as the next revision
      const last = old ? newest.get(old.id) : undefined;
      // (the newest staged one only from the same commit: this import's own, saved before a deadline cut it short)
      const same =
        old?.content_sha256 === input.contentSha256
          ? old.latest_version_id
          : last?.status === 'staged' && last.content_sha256 === input.contentSha256 && last.source_commit === (input.sourceCommit ?? null)
            ? last.id
            : null;
      if (same) {
        result.unchanged++;
        result.versions.set(input.sourceKey, same);
        if (group.length) groups.push(group);
        continue;
      }
      const versionId = uuidv7();
      const fileRows = await fileRowsOf(env, input, writes);
      const archive = await archiveOf(env, input, writes, queued);
      let itemId = old?.id;
      if (!itemId) {
        itemId = uuidv7();
        const name = await freeName(pub.id, input.name, input.altNames);
        taken.add(`${pub.id}/${name}`);
        group.push(
          db
            .prepare(
              `INSERT INTO items (id, publisher_id, name, kind, status, listed_reasons, title_en, title_zh, summary_en, summary_zh,
                                  source, source_key, repository_url, website_url, license, runtime, risk, latest_version_id, latest_revision,
                                  repo_stars, quality, popularity, created_at, updated_at, version_at, extension_id)
               VALUES (?1, ?2, ?3, ?4, 'draft', '[]', ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, NULL, 0, ?16, ?17, 0, ?18, ?18, ?19, ?20)`,
            )
            .bind(
              itemId, pub.id, name, input.kind, input.listing.title.en ?? null, input.listing.title.zh ?? null, input.listing.summary.en ?? null,
              input.listing.summary.zh ?? null, input.source, input.sourceKey, input.repositoryUrl ?? null, input.websiteUrl ?? null,
              input.license ?? null, input.runtime, input.risk, input.repoStars ?? null, input.checks.quality.score, now, input.versionAt,
              input.extension?.id ?? null,
            ),
        );
        result.created++;
      } else result.updated++;
      const revision = Math.max(last?.revision ?? 0, old?.latest_revision ?? 0) + 1;
      // its description, as any version's (served once the reconcile makes it current)
      let readmeKey: string | null = null;
      if (input.hosted && input.readme?.trim()) {
        const key = `readme/${versionId}.html`;
        const html = renderMarkdown(input.readme);
        readmeKey = key;
        writes.set(key, () => env.HARNESS_FILES.put(key, html, { httpMetadata: { contentType: 'text/html; charset=utf-8' } }));
      }
      group.push(versionStatement(db, input, versionId, itemId, revision, 'staged', fileRows, archive, readmeKey, input.hosted ? (input.excerpt ?? null) : null, now));
      group.push(...fileStatements(db, versionId, fileRows));
      for (const c of input.components ?? []) {
        group.push(
          db
            .prepare(
              `INSERT INTO plugin_components (version_id, kind, name, path, tree_sha256, dedupe_key, title, summary) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
               ON CONFLICT DO NOTHING`,
            )
            .bind(versionId, c.kind, c.name, c.path, c.treeSha256, null, c.title, c.summary),
        );
      }
      groups.push(group);
      result.versions.set(input.sourceKey, versionId);
      continue;
    }
    const reasons = [...input.checks.quality.reasons];
    if (input.checks.secrets.length) reasons.push('secrets');
    if (input.checks.format.errors.length) reasons.push('format');
    if (input.dedupeKey && holders.get(input.dedupeKey) !== input.sourceKey) reasons.push('duplicate');
    if (pub.bulk && !pub.bulk_exempt) reasons.push('bulk_publisher');
    let status = decideStatus(old?.status, input.risk, reasons);
    let reasonsJson = json(reasons);
    // A plugin's member stays deleted: the reconcile alone takes it off the shelves or brings it back. One
    // gone from its repository and back on its own, held by no plugin, comes back now, as any item would;
    // back as a member (or still held), it is a member again, for the reconcile to place. A new member is
    // made deleted, for the reconcile to place.
    const gone = old?.status === 'deleted' && (JSON.parse(old.listed_reasons) as string[]).includes('gone');
    const revive = gone && !old!.covered_by && !input.member;
    if (old?.status === 'deleted' && !revive) {
      status = 'deleted';
      reasonsJson = gone ? json(['in_plugin']) : old.listed_reasons;
    } else if (!old && input.member) {
      status = 'deleted';
      reasonsJson = json(['in_plugin']);
    }
    // What is written goes by the row as it is then, not as it was read: a reconcile may have moved it in
    // between. A row deleted then stays deleted (unless it is the gone one coming back, as read), and one
    // this save meant to keep deleted keeps whatever the reconcile made of it.
    const keep = status === 'deleted' && old?.status === 'deleted';
    const held = `(status = 'deleted' AND NOT (covered_by IS NULL AND listed_reasons LIKE '%"gone"%' AND ${revive ? 1 : 0}))`;
    const statusSql = keep ? 'status' : `CASE WHEN ${held} THEN status ELSE ?1 END`;
    const reasonsSql = keep
      ? gone
        ? `CASE WHEN status = 'deleted' AND listed_reasons LIKE '%"gone"%' THEN '["in_plugin"]' ELSE listed_reasons END`
        : 'listed_reasons'
      : `CASE WHEN ${held} THEN listed_reasons ELSE ?2 END`;
    const quality = input.checks.quality.score;
    const repoStars = input.repoStars ?? old?.repo_stars ?? null;
    const boost = input.boost ?? 0;
    const popularity = popularityOf(quality, repoStars, !!old?.featured, boost, input.rank);
    const card = input.card === undefined || input.card === null ? null : json(input.card);
    const { title, summary, tags } = input.listing;
    // files, and anything read from them, are kept only when the license allows it
    const excerpt = input.hosted ? (input.excerpt ?? null) : null;
    const doc = (name: string) =>
      searchDoc({
        name,
        handle: input.publisher.handle,
        kind: input.kind,
        runtime: input.runtime,
        title,
        summary,
        excerpt,
        tags: tags.map((t) => tagNames.get(t)).filter((t): t is NonNullable<typeof t> => !!t),
      });

    if (old && old.content_sha256 === input.contentSha256) {
      // same content: only where it stands may have changed (a source's status, a publisher found to publish in bulk),
      // what its card shows (the pictures it picks from, as they are found), whether it stands for its copies, and
      // where it ranks among its collection's items; its search row changes only with whether it is on the shelves
      result.unchanged++;
      const dedupeKey = input.dedupeKey ?? null;
      if (
        old.status !== status ||
        old.listed_reasons !== reasonsJson ||
        old.repo_stars !== repoStars ||
        old.card !== card ||
        old.boost !== boost ||
        old.dedupe_key !== dedupeKey
      ) {
        group.push(
          db
            .prepare(
              `UPDATE items SET status = ${statusSql}, listed_reasons = ${reasonsSql}, repo_stars = ?3, popularity = ?4, updated_at = ?5, card = ?7, boost = ?8,
                      dedupe_key = ?9, published_at = COALESCE(published_at, CASE WHEN ?1 = 'public' THEN version_at END)
                WHERE id = ?6`,
            )
            .bind(status, reasonsJson, repoStars, popularity, now, old.id, card, boost, dedupeKey),
        );
        if (old.status !== status) {
          group.push(event(db, old.id, null, status, old.status, now));
          // on or off the shelves, its search row comes or goes (added to the group below)
          restore.push({ group, id: old.id, version: old.latest_version_id!, fallback: doc(old.name) });
        }
      } else if (old.popularity !== popularity) {
        group.push(db.prepare('UPDATE items SET popularity = ?1 WHERE id = ?2').bind(popularity, old.id));
      }
      if (group.length) groups.push(group);
      continue;
    }

    // a new version: files and the zip go into R2 before any row refers to them (by hash; a failed
    // write leaves the rows unwritten and only unreferenced objects behind)
    const versionId = uuidv7();
    const fileRows = await fileRowsOf(env, input, writes);
    const archive = await archiveOf(env, input, writes, queued);
    let readmeKey: string | null = null;
    if (input.hosted && input.readme?.trim()) {
      const key = `readme/${versionId}.html`;
      const html = renderMarkdown(input.readme);
      readmeKey = key;
      writes.set(key, () => env.HARNESS_FILES.put(key, html, { httpMetadata: { contentType: 'text/html; charset=utf-8' } }));
    }

    let itemId: string;
    let name: string;
    const revision = (old?.latest_revision ?? 0) + 1;
    if (!old) {
      itemId = uuidv7();
      name = await freeName(pub.id, input.name, input.altNames);
      taken.add(`${pub.id}/${name}`);
      group.push(
        db
          .prepare(
            `INSERT INTO items (id, publisher_id, name, kind, status, listed_reasons, title_en, title_zh, summary_en, summary_zh,
                                source, source_key, dedupe_key, repository_url, website_url, license, runtime, risk, latest_version_id,
                                latest_revision, repo_stars, quality, popularity, created_at, updated_at, version_at, published_at, card, boost, extension_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?24, ?25,
                     CASE WHEN ?5 = 'public' THEN ?25 END, ?26, ?27, ?28)`,
          )
          .bind(
            itemId, pub.id, name, input.kind, status, reasonsJson, title.en ?? null, title.zh ?? null, summary.en ?? null, summary.zh ?? null,
            input.source, input.sourceKey, input.dedupeKey ?? null, input.repositoryUrl ?? null, input.websiteUrl ?? null, input.license ?? null,
            input.runtime, input.risk, versionId, revision, repoStars, quality, popularity, now, input.versionAt, card, boost, input.extension?.id ?? null,
          ),
      );
      if (status === 'pending') group.push(event(db, itemId, versionId, status, null, now));
      result.created++;
    } else {
      itemId = old.id;
      name = old.name;
      group.push(
        db
          .prepare(
            `UPDATE items SET status = ${statusSql}, listed_reasons = ${reasonsSql}, title_en = ?3, title_zh = ?4, summary_en = ?5, summary_zh = ?6,
                    dedupe_key = ?7, repository_url = ?8, website_url = ?9, license = ?10, runtime = ?11, risk = ?12,
                    latest_version_id = ?13, latest_revision = ?14, repo_stars = ?15, quality = ?16, popularity = ?17,
                    updated_at = ?18, version_at = ?19, published_at = COALESCE(published_at, CASE WHEN ?1 = 'public' THEN ?19 END),
                    card = ?21, boost = ?22
              WHERE id = ?20`,
          )
          .bind(
            status, reasonsJson, title.en ?? null, title.zh ?? null, summary.en ?? null, summary.zh ?? null, input.dedupeKey ?? null,
            input.repositoryUrl ?? null, input.websiteUrl ?? null, input.license ?? null, input.runtime, input.risk, versionId, revision,
            repoStars, quality, popularity, now, input.versionAt, itemId, card, boost,
          ),
      );
      if (old.status !== status) group.push(event(db, itemId, versionId, status, old.status, now));
      result.updated++;
    }

    group.push(versionStatement(db, input, versionId, itemId, revision, 'ok', fileRows, archive, readmeKey, excerpt, now));
    group.push(...fileStatements(db, versionId, fileRows));
    group.push(db.prepare('DELETE FROM item_tags WHERE item_id = ?1').bind(itemId));
    for (const tag of tags) group.push(db.prepare('INSERT OR IGNORE INTO item_tags (item_id, tag_id) VALUES (?1, ?2)').bind(itemId, tag));
    // the search row changes with the item, in the same batch
    group.push(...searchStatements(db, itemId, versionId, doc(name)));

    groups.push(group);
    result.versions.set(input.sourceKey, versionId);
  }

  // each one is a round trip, so they overlap
  // what is stored of a version, not what the import would make of it now (its tags or excerpt by newer rules,
  // say): the same text repairs and rescans write, read for all these items at once
  if (restore.length) {
    const docs = await docsFor(db, restore.map((r) => r.id));
    for (const r of restore) r.group.push(...searchStatements(db, r.id, r.version, docs.get(r.id)?.doc ?? r.fallback));
  }
  await inParallel(writes.values());
  await runGroups(db, groups);
}

type FileRow = { path: string; sha: string; size: number; executable: boolean };

/** A version's files, hashed, each queued for R2 once when the license lets us keep it. */
async function fileRowsOf(env: Env, input: VersionInput, writes: Map<string, () => Promise<unknown>>): Promise<FileRow[]> {
  const rows: FileRow[] = [];
  for (const f of input.files) {
    const sha = await sha256(f.data);
    if (input.hosted) writes.set(`blob:${sha}`, () => putBlob(env.HARNESS_FILES, sha, f.data));
    rows.push({ path: f.path, sha, size: f.data.length, executable: f.executable });
  }
  return rows;
}

/** Zips queued for R2 at most this much together: a bigger one is written at once, so a chunk of whole packages never holds them all. */
const QUEUED_ZIP_BYTES = 8 * 1024 * 1024;

/** The package as one zip, queued for R2 (or written at once past QUEUED_ZIP_BYTES), when the license lets us hand it out. */
async function archiveOf(
  env: Env,
  input: VersionInput,
  writes: Map<string, () => Promise<unknown>>,
  queued: { bytes: number },
): Promise<{ sha: string; size: number } | null> {
  if (!input.hosted || !input.files.length) return null;
  const zip = buildZip(input.files);
  const sha = await sha256(zip);
  // still before any row refers to it: the rows are written after this chunk's writes
  if (queued.bytes + zip.length > QUEUED_ZIP_BYTES) await putArchive(env.HARNESS_FILES, sha, zip);
  else {
    queued.bytes += zip.length;
    writes.set(`archive:${sha}`, () => putArchive(env.HARNESS_FILES, sha, zip));
  }
  return { sha, size: zip.length };
}

function versionStatement(
  db: D1Database,
  input: VersionInput,
  versionId: string,
  itemId: string,
  revision: number,
  status: 'ok' | 'staged',
  fileRows: FileRow[],
  archive: { sha: string; size: number } | null,
  readmeKey: string | null,
  excerpt: string | null,
  now: string,
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO item_versions (id, item_id, revision, version, status, risk, content_sha256, archive_sha256, archive_size, file_count, files_size,
                                  hosted, source_commit, source_url, metadata, permissions, checks, listing, packages, readme, excerpt, created_at, committed_at,
                                  grants, consent_sha256)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25)`,
    )
    .bind(
      versionId, itemId, revision, input.version ?? null, status, input.risk, input.contentSha256, archive?.sha ?? null, archive?.size ?? null,
      fileRows.length, fileRows.reduce((n, f) => n + f.size, 0), input.hosted ? 1 : 0, input.sourceCommit ?? null, input.sourceUrl ?? null,
      json(input.metadata), json(input.permissions), json(input.checks), json(input.listing), json(input.packages), readmeKey,
      excerpt, now, input.versionAt, input.extension?.grants ?? null, input.extension?.consentSha256 ?? null,
    );
}

function fileStatements(db: D1Database, versionId: string, fileRows: FileRow[]): D1PreparedStatement[] {
  return fileRows.map((f) =>
    db.prepare('INSERT INTO version_files (version_id, path, sha256, size, executable) VALUES (?1, ?2, ?3, ?4, ?5)').bind(versionId, f.path, f.sha, f.size, f.executable ? 1 : 0),
  );
}

/** An entry in the moderation log: an item moved from one status to another. */
function event(db: D1Database, itemId: string, versionId: string | null, to: ItemStatus, from: ItemStatus | null, now: string) {
  return db
    // only when the item did move there (a reconcile in between may have kept it where it was)
    .prepare(
      `INSERT INTO moderation_events (id, item_id, version_id, actor, action, data, created_at)
       SELECT ?1, ?2, ?3, 'system', 'status', ?4, ?5 WHERE EXISTS (SELECT 1 FROM items WHERE id = ?2 AND status = ?6)`,
    )
    .bind(uuidv7(), itemId, versionId, json({ from, to }), now, to);
}

/** Retire items their source no longer has (deleted from the registry, gone from a repository), search rows and all. */
export async function retireItems(db: D1Database, sourceKeys: string[]): Promise<number> {
  if (!sourceKeys.length) return 0;
  const now = new Date().toISOString();
  let retired = 0;
  for (let i = 0; i < sourceKeys.length; i += 90) {
    const keys = sourceKeys.slice(i, i + 90);
    const [updated] = await db.batch([
      // a deleted one (a plugin's member) is the reconcile's
      db
        .prepare(`UPDATE items SET status = 'retired', updated_at = ?1 WHERE source_key IN (${marks(keys.length, 2)}) AND status NOT IN ('retired', 'removed', 'deleted')`)
        .bind(now, ...keys),
      db.prepare(`DELETE FROM item_search WHERE rowid IN (SELECT seq FROM items WHERE source_key IN (${marks(keys.length)}) AND status != 'public')`).bind(...keys),
    ]);
    retired += updated.meta.changes ?? 0;
  }
  return retired;
}
