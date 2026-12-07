import type { PackageFile } from './files';
import type { Repo } from './importers/github';
import type { RawFile } from './package';
import type { Rule } from './scan/rules';
import type { ExtensionContributions, ExtensionGrants, ExtensionInfo, ExtensionLimits, ExtensionState, ExtensionsConfig } from './schemas';
import type { PublisherRef, VersionInput } from './store';
import type { loadTags } from './tags';

/**
 * Codeg extensions (kind 'extension'): packages Codeg loads into itself, with
 * `codeg-extension.json` at their root. Harness is their official channel
 * (Codeg's plan, section 10.2): a maintainer imports one from GitHub, always
 * hosted whole; the import binds the item to the manifest's `id` once,
 * checks the manifest as Codeg does, and works out what Codeg checks again
 * before installing it: the tree hash (`contentSha256`), the grant set and
 * the consent fingerprint (`consentSha256`). A code extension (one that runs
 * code: a process, iframe panels, MCP servers, agents or model tools) is
 * offered only once a maintainer has approved its revision's tree hash
 * (exec_approvals, as for plugins); a declarative one needs no approval.
 *
 * The shapes and the algorithms are Codeg's (crate codeg-extension:
 * src/install/srn.rs, src/grants.rs, src/tree_hash.rs). Its test data is
 * copied under tests/harness/fixtures/codeg-extension/, and every value here
 * must come out the same as it does there.
 *
 * Pure functions over a package's files, like plugin.ts; the database reads
 * are at the end. Wired in by catalog.ts (install info, /resolve), routes.ts
 * (/config) and importers/github.ts (the import).
 */

/** The manifest, at the package root. A folder that has one is an extension's package. */
export const EXTENSION_MANIFEST = 'codeg-extension.json';
/** The grant set format Codeg writes and reads (grants.rs GRANTS_FORMAT). */
export const GRANTS_FORMAT = 1;
/** The tree hash algorithm (tree_hash.rs TREE_HASH_ALGORITHM): for a package without links, files.ts's treeHash. */
export const TREE_HASH_ALGORITHM = 'codeg-tree-v1';
/** The manifest formats and Codeg extension API majors this site takes; any other is refused (Codeg would refuse it too). */
export const MANIFEST_FORMATS: readonly number[] = [1];
export const EXTENSION_APIS: readonly number[] = [1];

/** The manifest, as far as Harness reads it. Validated as a whole against Codeg's manifest schema; the rest is kept as written. */
export interface ExtensionManifest {
  format: number;
  /** `<publisher>.<name>`: lowercase letters, digits and hyphens */
  id: string;
  version: string;
  /** the Codeg versions it runs on, as a range (`>=0.53.0`) */
  codeg: string;
  api: number;
  /** by Codeg locale ('en', 'zh-CN', ...) */
  title: Record<string, string>;
  description?: Record<string, string>;
  icon?: string;
  runtime?: { node?: string; main?: string; binary?: Record<string, string> };
  capabilities?: string[];
  contributes?: Record<string, unknown>;
  recommends?: { ref: string }[];
}

/** Why an extension's package is not taken. */
export interface ExtensionProblem {
  /**
   * manifest_missing, manifest_unreadable, manifest_invalid (with `detail`:
   * what Codeg's validation says), format_unknown, api_unknown,
   * id_publisher (the id's publisher is not the item's), id_changed (the item
   * is bound to another id), id_taken (another item is bound to this id),
   * too_large, too_many_files, runtime_too_large, panel_too_large, link,
   * not_hosted
   */
  code: string;
  path?: string;
  detail?: string;
}

/** What an extension version keeps of its manifest (item_versions.metadata.extension). Its grants and fingerprint are columns. */
export interface ExtensionDescriptor {
  id: string;
  version: string;
  format: number;
  api: number;
  codeg: string;
  title: Record<string, string>;
  description: Record<string, string> | null;
  contributes: ExtensionContributions;
  /** its folder in the repository ('' for the root) */
  root: string;
}

/** An extension package, read and checked: what the import saves, or why it does not. */
export interface ExtensionRead {
  descriptor: ExtensionDescriptor | null;
  grants: ExtensionGrants | null;
  /** the grant set's canonical JSON (item_versions.grants): what consentSha256 is computed over */
  grantsJson: string | null;
  contentSha256: string | null;
  consentSha256: string | null;
  problems: ExtensionProblem[];
}

/**
 * One entry of a package, as the tree hash takes it (tree_hash.rs TreeEntry;
 * the vectors' entry types). Harness keeps no links; the vectors have some. A
 * directory adds no line, but an entry below a file or a link makes the
 * package invalid.
 */
export type TreeEntry =
  | { type: 'file'; path: string; data: Uint8Array; executable: boolean }
  | { type: 'symlink'; path: string; target: string }
  | { type: 'dir'; path: string };

/** What the install dialog calls out (grants.rs HighImpact). */
export type ExtensionHighImpact = 'runsCode' | 'answersPermissions' | 'rewritesPrompts' | 'addsAgentTools';

/** What an extension's page shows of what it may do. */
export interface ExtensionPage {
  info: ExtensionInfo;
  /** this revision may be installed (approved, or runs no code) */
  approved: boolean;
  runsCode: boolean;
  highImpact: ExtensionHighImpact[];
  /** one line per grant, for people: 'hooks:prompt', 'MCP · linear · node mcp/server.js', 'agent · claude-x · npx @acme/x@1.2.3' */
  grantLines: string[];
}

// ---------------------------------------------------------------------------
// finding and reading packages

/** The folders of a repository that are extensions' packages, by the paths its tree lists: those with a manifest at their root. */
export function extensionRoots(paths: Set<string>): string[] {
  // NOT_IMPLEMENTED(S1)
  throw new Error('NOT_IMPLEMENTED(S1)');
}

/**
 * An extension's files in normal form (package.ts normalizePackage's rules:
 * NFC paths, no links, clutter and personal files dropped), checked against
 * the extension limits instead of the general ones: the whole package, the
 * number of files, one platform's runtime binary, one panel spec.
 */
export function normalizeExtensionPackage(input: RawFile[], limits: ExtensionLimits): { files: PackageFile[]; dropped: { path: string; reason: 'clutter' | 'personal' }[]; problems: ExtensionProblem[] } {
  // NOT_IMPLEMENTED(S1)
  throw new Error('NOT_IMPLEMENTED(S1)');
}

/** The manifest in a package's files, checked against Codeg's manifest schema and rules; null with the problems when it is not one. */
export function validateManifest(value: unknown): { manifest: ExtensionManifest | null; problems: ExtensionProblem[] } {
  // NOT_IMPLEMENTED(S1)
  throw new Error('NOT_IMPLEMENTED(S1)');
}

/** The size limits a checked manifest's package goes over (runtime binaries and panel specs by the paths the manifest names). */
export function extensionLimitProblems(files: PackageFile[], manifest: ExtensionManifest, limits: ExtensionLimits): ExtensionProblem[] {
  // NOT_IMPLEMENTED(S1)
  throw new Error('NOT_IMPLEMENTED(S1)');
}

/**
 * Whether the manifest's id may be this item's: its publisher part is the
 * item's publisher (`publisher.handle`), and the item, if it is bound
 * already (`bound`), is bound to this same id. Another item bound to the id
 * is the store's to find (items.extension_id is unique).
 */
export function extensionIdProblem(manifestId: string, publisher: PublisherRef, bound: string | null): ExtensionProblem | null {
  // NOT_IMPLEMENTED(S1)
  throw new Error('NOT_IMPLEMENTED(S1)');
}

/** How many of each contribution the manifest declares (contributes.rs ContributionCounts; settings: fields). */
export function contributionCounts(manifest: ExtensionManifest): ExtensionContributions {
  // NOT_IMPLEMENTED(S1)
  throw new Error('NOT_IMPLEMENTED(S1)');
}

/**
 * A package read whole: manifest, binding, limits, tree hash, grants and
 * fingerprint. `root` is the package's folder in the repository; `bound`,
 * the id the item is bound to, if it exists.
 */
export async function readExtension(root: string, files: PackageFile[], publisher: PublisherRef, bound: string | null, limits: ExtensionLimits): Promise<ExtensionRead> {
  // NOT_IMPLEMENTED(S1)
  throw new Error('NOT_IMPLEMENTED(S1)');
}

// ---------------------------------------------------------------------------
// tree hash, grants and fingerprint (Codeg's specifications, in tree_hash.rs and grants.rs)

/**
 * contentSha256 (codeg-tree-v1): entries sorted by path in UTF-16 code unit
 * order, one line each (`<x|-> <sha256> <path>` for a file, `l <sha256 of the
 * target> <path>` for a link), joined with '\n', SHA-256 in lowercase hex.
 * For files only, the same as files.ts's treeHash. Throws for a package
 * Codeg calls invalid (repeated or case-folded paths, a link out of the
 * package, an entry below a file).
 */
export async function codegTreeHash(entries: TreeEntry[]): Promise<string> {
  // NOT_IMPLEMENTED(S1)
  throw new Error('NOT_IMPLEMENTED(S1)');
}

/** The grant set of a checked manifest (grants.rs GrantSet::from_manifest): sorted, each list left out when empty. */
export function grantSetOf(manifest: ExtensionManifest): ExtensionGrants {
  // NOT_IMPLEMENTED(S1)
  throw new Error('NOT_IMPLEMENTED(S1)');
}

/** JSON as grants.rs canonical_json writes it (RFC 8785): object keys in UTF-16 code unit order, no spaces. */
export function canonicalJson(value: unknown): string {
  // NOT_IMPLEMENTED(S1)
  throw new Error('NOT_IMPLEMENTED(S1)');
}

/** A code extension's grants: any execution surface. */
export function isCodeExtension(grants: ExtensionGrants): boolean {
  // NOT_IMPLEMENTED(S1)
  throw new Error('NOT_IMPLEMENTED(S1)');
}

/** consentSha256 = SHA-256(canonical grants ‖ contentSha256) for a code extension, SHA-256(canonical grants) for a declarative one; lowercase hex. */
export async function consentSha256(grants: ExtensionGrants, contentSha256: string): Promise<string> {
  // NOT_IMPLEMENTED(S1)
  throw new Error('NOT_IMPLEMENTED(S1)');
}

/** What the install dialog calls out (grants.rs GrantSet::high_impact), in that order. */
export function highImpactOf(grants: ExtensionGrants): ExtensionHighImpact[] {
  // NOT_IMPLEMENTED(S1)
  throw new Error('NOT_IMPLEMENTED(S1)');
}

/** The grants as lines for people, for the detail page and the permissions (Permissions.runsCode, .hooks, .code). */
export function extensionPermissionLines(grants: ExtensionGrants): { grants: string[]; runsCode: string[]; hooks: string[]; code: string[] } {
  // NOT_IMPLEMENTED(S1)
  throw new Error('NOT_IMPLEMENTED(S1)');
}

// ---------------------------------------------------------------------------
// the import

/** What the import of an extension needs from its repository's run (as importers/github.ts's PluginContext). */
export interface ExtensionContext {
  rules: Rule[];
  hash: string;
  tags: Awaited<ReturnType<typeof loadTags>>;
  repoLicense: string | null;
  publisher: PublisherRef;
  /** its source key, 'github:<owner>/<repo>:<root>' */
  key: string;
  db: D1Database;
}

/**
 * An extension's version, to be saved: the whole folder as one package,
 * always hosted (null when its license does not let us hand out copies, or a
 * credential was found in it: it is then not imported at all). The version's
 * contentSha256 is the read's; its metadata keeps the descriptor under
 * `extension`, and `extension` carries what goes into the columns.
 */
export async function extensionInput(repo: Repo, sha: string, committedAt: string, read: ExtensionRead, files: PackageFile[], ctx: ExtensionContext): Promise<VersionInput | null> {
  // NOT_IMPLEMENTED(S1)
  throw new Error('NOT_IMPLEMENTED(S1)');
}

// ---------------------------------------------------------------------------
// what is read back

/** A version row's extension columns and metadata, as catalog.ts reads them. */
export interface ExtensionVersionRow {
  id: string;
  revision: number;
  content_sha256: string;
  grants: string | null;
  consent_sha256: string | null;
  metadata: string | null;
  file_count: number;
  files_size: number;
}

/** InstallInfo.extension for a version of an extension. */
export function extensionInfoOf(v: ExtensionVersionRow): ExtensionInfo {
  // NOT_IMPLEMENTED(S1)
  throw new Error('NOT_IMPLEMENTED(S1)');
}

/**
 * The revisions of an extension that may be installed: a code extension's
 * once its tree hash is in exec_approvals, a declarative one's always (as
 * catalog.ts's wholeOf does for plugins). Staged versions are not counted.
 */
export async function extensionApprovals(db: D1Database, itemId: string): Promise<Set<number>> {
  // NOT_IMPLEMENTED(S1)
  throw new Error('NOT_IMPLEMENTED(S1)');
}

/** VersionState.extension for a revision: its fingerprint and whether it may be installed. Part of stateSha256. */
export async function extensionStateOf(db: D1Database, itemId: string, v: ExtensionVersionRow): Promise<ExtensionState> {
  // NOT_IMPLEMENTED(S1)
  throw new Error('NOT_IMPLEMENTED(S1)');
}

/** /config's `extensions`: the limits (limits.ts EXTENSION_LIMITS) while extensions are on, undefined while they are off. */
export function extensionsConfig(env: Env): ExtensionsConfig | undefined {
  // NOT_IMPLEMENTED(S1)
  throw new Error('NOT_IMPLEMENTED(S1)');
}

/** What an extension's page shows, from its install info. */
export async function extensionPage(db: D1Database, itemId: string, info: ExtensionInfo, revision: number): Promise<ExtensionPage> {
  // NOT_IMPLEMENTED(S1)
  throw new Error('NOT_IMPLEMENTED(S1)');
}
