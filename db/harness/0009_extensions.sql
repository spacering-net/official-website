-- Harness data version 9: Codeg extensions (kind 'extension') and advisories.
--
-- An extension is a package Codeg loads into itself (codeg-extension.json at
-- its root): panels, settings, hooks, and for many a process, MCP servers,
-- agents or model tools. It is imported from GitHub by a maintainer and is
-- always hosted whole (a license that does not let us hand out copies keeps
-- it out). What Codeg checks before installing one:
--   items.extension_id: the manifest `id` (`<publisher>.<name>`) the item is
--     bound to when it is first imported. One item per id, never changed
--     afterwards (the trigger below); a later import whose manifest names
--     another id is refused. Null for every other kind, set for every
--     extension.
--   item_versions.content_sha256: for an extension, the package's tree hash
--     as Codeg computes it (codeg-tree-v1, which is api/harness/files.ts's
--     treeHash for any package Harness keeps: Harness takes no links). The
--     approval is bound to it, as a plugin's is: a code extension (one with
--     a process, iframe panels, MCP servers, agents or tools) is offered only
--     at a hash in exec_approvals; a declarative one needs none.
--   item_versions.grants: the grant set (what the user agrees to: its
--     capabilities, hooks, events, execution surfaces and the declarations of
--     its MCP servers, agents and tools), as the canonical JSON text the
--     consent fingerprint is computed over;
--   item_versions.consent_sha256: that fingerprint, SHA-256 of `grants` and,
--     for a code extension, of the tree hash after it. Both are null for
--     every other kind, set for every extension.
-- What else Codeg is told of an extension (its format, API and Codeg range,
-- what it contributes) is kept with the version as item_versions.metadata's
-- `extension`, as a plugin's is under `plugin`.
--
-- Advisories (H3, brought forward for extensions): what a maintainer tells
-- the clients that installed an item, read with /resolve and with a
-- version's install info. Written by scripts/harness-advisory.mjs.
--
-- Migrations here only add, but widening items.kind's CHECK rebuilds the
-- items subtree again, as 0008 did and for the same reason (SQLite cannot
-- alter a CHECK; rebuilding only the parent fails at COMMIT). Since 0008 two
-- more tables hang from it, plugin_components (from item_versions) and
-- releases (from items): they are rebuilt with it. exec_approvals,
-- moderation_events and the new advisories keep ids without a reference, so
-- they need no rebuild now or the next time. Rows are copied as they are (seq
-- and id unchanged: item_search's rowid is items.seq), old tables dropped
-- grandchildren first, new ones renamed into place, every index made again.

PRAGMA defer_foreign_keys = on;

CREATE TABLE items_new (
  seq               INTEGER PRIMARY KEY,
  id                TEXT    NOT NULL UNIQUE,
  publisher_id      TEXT    NOT NULL REFERENCES publishers (id),
  name              TEXT    NOT NULL,
  kind              TEXT    NOT NULL CHECK (kind IN ('skill', 'mcp', 'prompt', 'assistant', 'connector', 'plugin', 'extension')),
  status            TEXT    NOT NULL CHECK (status IN ('draft', 'pending', 'listed', 'public', 'retired', 'removed', 'deleted')),
  visibility        TEXT    NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'private')),
  featured          INTEGER NOT NULL DEFAULT 0 CHECK (featured IN (0, 1)),
  listed_reasons    TEXT    NOT NULL DEFAULT '[]',
  title_en          TEXT,
  title_zh          TEXT,
  summary_en        TEXT,
  summary_zh        TEXT,
  source            TEXT    NOT NULL CHECK (source IN ('registry', 'github', 'upload', 'form')),
  source_key        TEXT    UNIQUE,
  dedupe_key        TEXT,
  repository_url    TEXT,
  website_url       TEXT,
  license           TEXT,
  runtime           TEXT    NOT NULL DEFAULT 'none',
  risk              TEXT    NOT NULL DEFAULT 'low' CHECK (risk IN ('low', 'medium', 'high')),
  reviewed          INTEGER NOT NULL DEFAULT 0 CHECK (reviewed IN (0, 1)),
  latest_version_id TEXT,
  latest_revision   INTEGER NOT NULL DEFAULT 0,
  installs          INTEGER NOT NULL DEFAULT 0,
  installs_30d      INTEGER NOT NULL DEFAULT 0,
  stars             INTEGER NOT NULL DEFAULT 0,
  repo_stars        INTEGER,
  quality           REAL    NOT NULL DEFAULT 1,
  popularity        REAL    NOT NULL DEFAULT 0,
  created_at        TEXT    NOT NULL,
  updated_at        TEXT    NOT NULL,
  version_at        TEXT    NOT NULL,
  published_at      TEXT,
  card              TEXT,
  boost             REAL    NOT NULL DEFAULT 0,
  covered_by        TEXT,
  covered_status    TEXT    CHECK (covered_status IN ('public', 'listed')),
  extension_id      TEXT    UNIQUE,
  UNIQUE (publisher_id, name),
  CHECK ((kind = 'extension') = (extension_id IS NOT NULL))
) STRICT;

CREATE TABLE item_versions_new (
  id             TEXT    PRIMARY KEY,
  item_id        TEXT    NOT NULL REFERENCES items_new (id),
  revision       INTEGER NOT NULL,
  version        TEXT,
  status         TEXT    NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'yanked', 'blocked', 'staged')),
  risk           TEXT    NOT NULL DEFAULT 'low' CHECK (risk IN ('low', 'medium', 'high')),
  content_sha256 TEXT    NOT NULL,
  archive_sha256 TEXT,
  archive_size   INTEGER,
  file_count     INTEGER NOT NULL DEFAULT 0,
  files_size     INTEGER NOT NULL DEFAULT 0,
  hosted         INTEGER NOT NULL DEFAULT 1 CHECK (hosted IN (0, 1)),
  source_commit  TEXT,
  source_url     TEXT,
  metadata       TEXT    NOT NULL,
  permissions    TEXT    NOT NULL,
  checks         TEXT    NOT NULL,
  listing        TEXT    NOT NULL,
  packages       TEXT    NOT NULL DEFAULT '[]',
  connector      TEXT,
  tools          TEXT,
  review         TEXT,
  readme         TEXT,
  excerpt        TEXT,
  created_at     TEXT    NOT NULL,
  committed_at   TEXT,
  grants         TEXT,
  consent_sha256 TEXT,
  UNIQUE (item_id, revision),
  CHECK ((grants IS NULL) = (consent_sha256 IS NULL))
) STRICT;

CREATE TABLE version_files_new (
  version_id TEXT    NOT NULL REFERENCES item_versions_new (id),
  path       TEXT    NOT NULL,
  sha256     TEXT    NOT NULL,
  size       INTEGER NOT NULL,
  executable INTEGER NOT NULL DEFAULT 0 CHECK (executable IN (0, 1)),
  PRIMARY KEY (version_id, path)
) STRICT, WITHOUT ROWID;

CREATE TABLE item_tags_new (
  item_id TEXT NOT NULL REFERENCES items_new (id),
  tag_id  TEXT NOT NULL REFERENCES tags (id),
  PRIMARY KEY (item_id, tag_id)
) STRICT, WITHOUT ROWID;

CREATE TABLE plugin_components_new (
  version_id  TEXT NOT NULL REFERENCES item_versions_new (id),
  kind        TEXT NOT NULL CHECK (kind IN ('skill', 'assistant')),
  name        TEXT NOT NULL,
  path        TEXT NOT NULL,
  tree_sha256 TEXT NOT NULL,
  dedupe_key  TEXT,
  title       TEXT,
  summary     TEXT,
  PRIMARY KEY (version_id, kind, name)
) STRICT, WITHOUT ROWID;

CREATE TABLE releases_new (
  item_id       TEXT NOT NULL REFERENCES items_new (id),
  version       TEXT NOT NULL,
  tag           TEXT,
  url           TEXT,
  notes_key     TEXT,
  published_at  TEXT,
  source_commit TEXT,
  PRIMARY KEY (item_id, version)
) STRICT, WITHOUT ROWID;

INSERT INTO items_new (seq, id, publisher_id, name, kind, status, visibility, featured, listed_reasons,
    title_en, title_zh, summary_en, summary_zh, source, source_key, dedupe_key, repository_url, website_url,
    license, runtime, risk, reviewed, latest_version_id, latest_revision, installs, installs_30d, stars,
    repo_stars, quality, popularity, created_at, updated_at, version_at, published_at, card, boost,
    covered_by, covered_status)
  SELECT seq, id, publisher_id, name, kind, status, visibility, featured, listed_reasons,
    title_en, title_zh, summary_en, summary_zh, source, source_key, dedupe_key, repository_url, website_url,
    license, runtime, risk, reviewed, latest_version_id, latest_revision, installs, installs_30d, stars,
    repo_stars, quality, popularity, created_at, updated_at, version_at, published_at, card, boost,
    covered_by, covered_status
  FROM items;

INSERT INTO item_versions_new (id, item_id, revision, version, status, risk, content_sha256, archive_sha256,
    archive_size, file_count, files_size, hosted, source_commit, source_url, metadata, permissions, checks,
    listing, packages, connector, tools, review, readme, excerpt, created_at, committed_at)
  SELECT id, item_id, revision, version, status, risk, content_sha256, archive_sha256,
    archive_size, file_count, files_size, hosted, source_commit, source_url, metadata, permissions, checks,
    listing, packages, connector, tools, review, readme, excerpt, created_at, committed_at
  FROM item_versions;

INSERT INTO version_files_new (version_id, path, sha256, size, executable)
  SELECT version_id, path, sha256, size, executable FROM version_files;

INSERT INTO item_tags_new (item_id, tag_id) SELECT item_id, tag_id FROM item_tags;

INSERT INTO plugin_components_new (version_id, kind, name, path, tree_sha256, dedupe_key, title, summary)
  SELECT version_id, kind, name, path, tree_sha256, dedupe_key, title, summary FROM plugin_components;

INSERT INTO releases_new (item_id, version, tag, url, notes_key, published_at, source_commit)
  SELECT item_id, version, tag, url, notes_key, published_at, source_commit FROM releases;

DROP TABLE version_files;
DROP TABLE plugin_components;
DROP TABLE item_tags;
DROP TABLE releases;
DROP TABLE item_versions;
DROP TABLE items;

ALTER TABLE items_new RENAME TO items;
ALTER TABLE item_versions_new RENAME TO item_versions;
ALTER TABLE version_files_new RENAME TO version_files;
ALTER TABLE item_tags_new RENAME TO item_tags;
ALTER TABLE plugin_components_new RENAME TO plugin_components;
ALTER TABLE releases_new RENAME TO releases;

CREATE INDEX items_popular ON items (status, visibility, popularity DESC, id DESC);
CREATE INDEX items_popular_kind ON items (status, visibility, kind, popularity DESC, id DESC);
CREATE INDEX items_newest ON items (status, visibility, published_at DESC, id DESC);
CREATE INDEX items_newest_kind ON items (status, visibility, kind, published_at DESC, id DESC);
CREATE INDEX items_updated ON items (status, visibility, version_at DESC, id DESC);
CREATE INDEX items_updated_kind ON items (status, visibility, kind, version_at DESC, id DESC);
CREATE INDEX items_publisher ON items (publisher_id, status, popularity DESC, id DESC);
CREATE INDEX items_dedupe_key ON items (dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX items_name ON items (name);
CREATE INDEX items_covered_by ON items (covered_by) WHERE covered_by IS NOT NULL;
CREATE INDEX item_tags_tag_id ON item_tags (tag_id, item_id);
-- what a package's zip and files are served by: only those of a version that is out (not staged)
CREATE INDEX item_versions_archive ON item_versions (archive_sha256) WHERE archive_sha256 IS NOT NULL;
CREATE INDEX version_files_sha256 ON version_files (sha256);

-- An extension's id is bound once: set when the item is made (or when an
-- item first becomes an extension), never changed or cleared afterwards.
CREATE TRIGGER items_extension_id_fixed BEFORE UPDATE OF extension_id ON items
WHEN OLD.extension_id IS NOT NULL AND NEW.extension_id IS NOT OLD.extension_id
BEGIN SELECT RAISE(ABORT, 'extension id is bound'); END;

-- Advisories, per item (any kind). `revisions`: a JSON array of the
-- revisions it applies to, empty for all. `action`: what clients do with
-- installed copies ('notify': tell the user; 'disable': turn it off;
-- 'remove': turn it off and offer to uninstall). An advisory is published
-- once and never edited; a withdrawn one (`withdrawn_at`) is no longer
-- served. Like moderation_events, `item_id` has no reference, so the next
-- rebuild of items need not rebuild this.
CREATE TABLE advisories (
  id           TEXT    PRIMARY KEY,
  item_id      TEXT    NOT NULL,
  severity     TEXT    NOT NULL CHECK (severity IN ('low', 'medium', 'high')),
  action       TEXT    NOT NULL CHECK (action IN ('notify', 'disable', 'remove')),
  revisions    TEXT    NOT NULL DEFAULT '[]',
  summary_en   TEXT,
  summary_zh   TEXT,
  published_at TEXT    NOT NULL,
  published_by TEXT    NOT NULL,
  withdrawn_at TEXT,
  note         TEXT,
  CHECK (summary_en IS NOT NULL OR summary_zh IS NOT NULL)
) STRICT;
CREATE INDEX advisories_item ON advisories (item_id, published_at DESC) WHERE withdrawn_at IS NULL;
