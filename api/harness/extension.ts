import { Validator, type OutputUnit, type Schema } from '@cfworker/json-schema';
import { asText, buildZip, sha256, type PackageFile } from './files';
import type { Repo } from './importers/github';
import { licenseFromText, REDISTRIBUTABLE, SERVED_EXTENSION_LIMITS } from './limits';
import { MANIFEST_SCHEMA } from './manifest-schema';
import { readSerdeJson, type SerdeJson } from './serde-json';
import { excerpt } from './markdown';
import { listingOf, type Checks } from './model';
import { normalizePackage, type RawFile } from './package';
import { riskOf, scanStructure } from './scan/content';
import { skillPermissions } from './scan/permissions';
import { applyRules, type Rule } from './scan/rules';
import { scanSecrets } from './scan/secrets';
import type { ExtensionContributions, ExtensionGrants, ExtensionInfo, ExtensionLimits, ExtensionState, ExtensionsConfig } from './schemas';
import type { PublisherRef, VersionInput } from './store';
import { autoTags, type loadTags } from './tags';
import { descriptionQuality, toName, type Localized } from './text';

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
  /** API 1.6: its pages stay mounted while another page is shown, unless the user chose otherwise */
  keepPagesAlive?: boolean;
  recommends?: { ref: string }[];
}

/** Why an extension's package is not taken. */
export interface ExtensionProblem {
  /**
   * manifest_missing, manifest_unreadable, manifest_invalid (with `detail`:
   * what Codeg's validation says), format_unknown, api_unknown,
   * capability_unknown, hook_unknown, event_unknown, contribution_unknown,
   * platform_unknown (each: a name only a newer Codeg knows), and the rules
   * Codeg checks a manifest against beyond its schema (requires_runtime,
   * missing_capability, duplicate_id, no_placements, duplicate_placement,
   * nav_without_page, multiple_nav_panels, keep_pages_alive_without_page,
   * too_many_panel_actions,
   * duplicate_panel_action, panel_actions_without_page,
   * panel_action_without_command, unknown_reference (a command or panel
   * an action or a mount point names that contributes does not declare),
   * frame_entry_invalid, declarative_entry_not_json, hook_cannot_deny,
   * hook_timeout_out_of_range, too_many_status_bar_items,
   * settings_version_not_positive, invalid_setting_field,
   * tool_schema_not_object, invalid_mcp_server, invalid_agent, empty_theme,
   * invalid_cron, invalid_recommendation, and the phase-two mount points'
   * too_many_contributions, panel_not_frame, panel_not_placeable and
   * invalid_mount (with MountIssue's name in `detail`));
   * file_missing, not_a_file (a file the manifest names); invalid_tree
   * (with the tree hash's error code as `detail`);
   * id_publisher (the id's publisher is not the item's, or is a prefix
   * EXTENSION_ID_PREFIXES gives another publisher), publisher_domain (a
   * publisher named by a domain cannot publish extensions yet), id_changed
   * (the item is bound to another id), id_taken (another item is bound to
   * this id), not_extension (the folder is another kind of item here);
   * too_large, too_many_files, runtime_too_large, panel_too_large, link,
   * not_hosted; and the format rules of package.ts (unsafe_path,
   * special_file, duplicate_path, not_utf8, empty, ...)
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
// the manifest's parts, as the checks and the grant set read them (a manifest that passed the schema)

/** a `{locale: text}` */
type Text = Record<string, string>;
interface SettingFieldPart {
  key: string;
  type: 'string' | 'number' | 'integer' | 'boolean';
  title?: Text;
  description?: Text | null;
  placeholder?: Text | null;
  default?: unknown;
  enum?: unknown[] | null;
  enumTitles?: unknown[] | null;
  secret?: boolean;
  multiline?: boolean;
  min?: number | null;
  max?: number | null;
}
interface PanelPart {
  id: string;
  title?: Text;
  placements: string[];
  nav?: { badge?: boolean } | null;
  ui: 'declarative' | 'frame';
  entry?: string | null;
  icon?: string | null;
  /** Page header actions (API 1.3). */
  actions?: PanelActionPart[];
}
interface PanelActionPart {
  id: string;
  title?: Text;
  icon: string;
  command?: string | null;
}
interface HookPart {
  event: string;
  onError?: 'pass' | 'deny';
  timeoutMs?: number | null;
}
interface McpPart {
  id: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
  agents?: 'all' | string[];
}
interface PackagePart {
  package: string;
  args?: string[];
  env?: Record<string, string>;
  cmd?: string | null;
}
interface ArtifactPart {
  archive: string;
  /** what Codeg also reads as `archive` (grant vectors write it; a checked manifest has `archive`) */
  url?: string;
  sha256: string;
  cmd: string;
  args?: string[];
  env?: Record<string, string>;
}
interface BundledPart {
  node?: string | null;
  binary?: Record<string, string>;
  args?: string[];
  env?: Record<string, string>;
}
interface DistributionPart {
  npx?: PackagePart;
  uvx?: PackagePart;
  binary?: Record<string, ArtifactPart>;
  bundled?: BundledPart;
}
interface AgentPart {
  id: string;
  name: string;
  icon?: string | null;
  distribution: DistributionPart;
}
interface ToolPart {
  id: string;
  description: Record<string, string>;
  input: unknown;
  output?: unknown;
}
interface ThemePart {
  id: string;
  title?: Text;
  light?: Record<string, string>;
  dark?: Record<string, string>;
  /** looks for the whole interface (API 1.7); `art` names the files of its drawings */
  decor?: { art?: Record<string, string> } | null;
}
interface TemplatePart {
  id: string;
  title?: Text;
  description?: Text | null;
  trigger: 'schedule' | 'manual';
  cron?: string | null;
  icon?: string | null;
}
// the phase-two mount points (manifest/mounts.rs)
/** What a button or menu item does (MountAction): exactly one of command, panel and insertText. */
interface MountActionPart {
  command?: string | null;
  args?: unknown;
  panel?: string | null;
  insertText?: string | null;
}
interface TimelineItemPart {
  id: string;
  title: Text;
  spec?: string | null;
  panel?: string | null;
}
interface ToolRendererPart {
  id: string;
  tools?: string[];
  kinds?: string[];
}
interface SlashCommandPart {
  id: string;
  name: string;
  title: Text;
  description?: Text | null;
}
interface AttachmentSourcePart {
  id: string;
  title: Text;
  icon?: string | null;
  placeholder?: Text | null;
}
interface ComposerActionPart {
  id: string;
  title: Text;
  icon?: string | null;
  action?: MountActionPart | null;
  menu?: { id: string; title: Text; action: MountActionPart }[];
}
interface ActionMountPart {
  id: string;
  title: Text;
  icon?: string | null;
  action: MountActionPart;
}
interface FileViewerPart {
  id: string;
  title: Text;
  patterns: string[];
  panel: string;
}
interface SidebarViewPart {
  id: string;
  title: Text;
  icon?: string | null;
  panel: string;
}
interface NewWorkspaceItemPart {
  id: string;
  title: Text;
  description?: Text | null;
}
interface ContributesPart {
  settings?: { version: number; migrate?: boolean; fields?: SettingFieldPart[] } | null;
  tools?: ToolPart[];
  commands?: { id: string; title?: Text; keybinding?: string | null }[];
  panels?: PanelPart[];
  statusBar?: { id: string; popover?: string | null }[];
  hooks?: HookPart[];
  events?: string[];
  mcp?: McpPart[];
  agents?: AgentPart[];
  themes?: ThemePart[];
  terminalThemes?: ThemePart[];
  quickMessages?: { id: string; title?: Text }[];
  automationTemplates?: TemplatePart[];
  timelineItems?: TimelineItemPart[];
  toolRenderers?: ToolRendererPart[];
  slashCommands?: SlashCommandPart[];
  attachmentSources?: AttachmentSourcePart[];
  composerActions?: ComposerActionPart[];
  sessionActions?: ActionMountPart[];
  workspaceActions?: ActionMountPart[];
  workspaceBadges?: { id: string; title: Text }[];
  fileViewers?: FileViewerPart[];
  sidebarViews?: SidebarViewPart[];
  newWorkspaceItems?: NewWorkspaceItemPart[];
  usageSources?: { id: string; title: Text; icon?: string | null }[];
}

const contributesOf = (m: ExtensionManifest): ContributesPart => (m.contributes ?? {}) as ContributesPart;

/** Strings in UTF-16 code unit order (JavaScript's `<`): the order of every sorted list Codeg writes. */
const byCodeUnits = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const sortedUnique = (items: Iterable<string>) => [...new Set(items)].sort(byCodeUnits);
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const enc = new TextEncoder();

// ---------------------------------------------------------------------------
// what this Codeg knows, from its manifest schema (the one source: D74)

const DEFS = MANIFEST_SCHEMA['$defs'] as Record<string, { oneOf?: { const?: unknown }[]; properties?: Record<string, unknown> }>;
const constsOf = (name: string): Set<string> => new Set((DEFS[name]?.oneOf ?? []).map((o) => o.const).filter((c): c is string => typeof c === 'string'));
/** capabilities, hooks and events Codeg knows (capability.rs) */
export const KNOWN_CAPABILITIES = constsOf('Capability');
export const KNOWN_HOOKS = constsOf('HookEvent');
export const KNOWN_EVENTS = constsOf('EventName');
/** the keys of `contributes` (contributes.rs CONTRIBUTION_KEYS) */
export const KNOWN_CONTRIBUTIONS = new Set(Object.keys(DEFS.Contributes?.properties ?? {}));
/** platform keys (platform_key.rs PlatformKey) */
export const PLATFORM_KEYS: ReadonlySet<string> = new Set(['darwin-aarch64', 'darwin-x86_64', 'linux-aarch64', 'linux-x86_64', 'windows-aarch64', 'windows-x86_64']);

/**
 * The capability a hook or an event needs (capability.rs required_capability):
 * `hooks:<first part>`, `events:<first part>`, except the workspace ones.
 */
const HOOK_CAPABILITIES: Readonly<Record<string, string>> = {
  'worktree.create.before': 'hooks:workspace',
  'workspace.open.before': 'hooks:workspace',
  'conversation.create.before': 'hooks:workspace',
};
const EVENT_CAPABILITIES: Readonly<Record<string, string>> = {
  'workspace.opened': 'events:workspace',
  'workspace.closed': 'events:workspace',
  'workspace.archived': 'events:workspace',
  'worktree.created': 'events:workspace',
  'worktree.archived': 'events:workspace',
  'conversation.created': 'events:workspace',
};
const hookCapability = (event: string) => (Object.hasOwn(HOOK_CAPABILITIES, event) ? HOOK_CAPABILITIES[event] : `hooks:${event.split('.')[0]}`);
const eventCapability = (event: string) => (Object.hasOwn(EVENT_CAPABILITIES, event) ? EVENT_CAPABILITIES[event] : `events:${event.split('.')[0]}`);

const MAX_HOOK_TIMEOUT_MS = 10_000;
const MAX_STATUS_BAR_ITEMS = 3;
const MAX_PANEL_ACTIONS = 3;
const MAX_EXTENSION_AGENT_ID_LEN = 64;
/** The phase-two mount points: each kind's limit per extension (manifest/mounts.rs MAX_*), and the kind as ManifestProblem names it (ContributionKind). */
const MOUNT_KINDS: readonly (readonly [key: string, max: number, kind: string])[] = [
  ['timelineItems', 16, 'timelineItem'],
  ['toolRenderers', 16, 'toolRenderer'],
  ['slashCommands', 16, 'slashCommand'],
  ['attachmentSources', 4, 'attachmentSource'],
  ['composerActions', 4, 'composerAction'],
  ['sessionActions', 8, 'sessionAction'],
  ['workspaceActions', 4, 'workspaceAction'],
  ['workspaceBadges', 1, 'workspaceBadge'],
  ['fileViewers', 8, 'fileViewer'],
  ['sidebarViews', 2, 'sidebarView'],
  ['newWorkspaceItems', 4, 'newWorkspaceItem'],
  ['usageSources', 4, 'usageSource'],
];
/** The mount points the process answers or writes (validate.rs check_runtime_only, phase two), with RuntimeOnly's words. */
const RUNTIME_MOUNTS: readonly (readonly [key: string, what: string])[] = [
  ['timelineItems', 'timeline items'],
  ['toolRenderers', 'tool renderers'],
  ['slashCommands', 'slash commands'],
  ['attachmentSources', 'attachment sources'],
  ['workspaceBadges', 'workspace badges'],
  ['newWorkspaceItems', 'new-workspace form items'],
  ['usageSources', 'usage sources'],
];
const MAX_COMPOSER_MENU_ITEMS = 16;
const MAX_TOOL_RENDERER_MATCHES = 16;
const MAX_FILE_VIEWER_PATTERNS = 16;
const MAX_FILE_VIEWER_PATTERN_BYTES = 256;
const U32_MAX = 4_294_967_295;

let validator: Validator | null = null;
/** Codeg's manifest schema, compiled once per isolate; every error reported, not only the first. */
const schemaValidator = () => (validator ??= new Validator(MANIFEST_SCHEMA as unknown as Schema, '2020-12', false));

// ---------------------------------------------------------------------------
// finding and reading packages

/** The folders of a repository that are extensions' packages, by the paths its tree lists: those with a manifest at their root. */
export function extensionRoots(paths: Set<string>): string[] {
  const roots = new Set<string>();
  for (const p of paths) {
    if (p === EXTENSION_MANIFEST) roots.add('');
    else if (p.endsWith(`/${EXTENSION_MANIFEST}`)) roots.add(p.slice(0, -EXTENSION_MANIFEST.length - 1));
  }
  return [...roots].sort(byCodeUnits);
}

/** the format rules of package.ts that are about LIMITS, which an extension's package is not held to (D24) */
const GENERAL_LIMITS = new Set(['too_many_files', 'too_large', 'file_too_large', 'too_deep', 'path_too_long']);

/**
 * An extension's files in normal form (package.ts normalizePackage's rules:
 * no links, clutter and personal files dropped), checked against
 * the extension limits instead of the general ones: here the whole package
 * and the number of files; one platform's runtime binary and one panel spec
 * by extensionLimitProblems, once the manifest says which files they are.
 */
export function normalizeExtensionPackage(input: RawFile[], limits: ExtensionLimits): { files: PackageFile[]; dropped: { path: string; reason: 'clutter' | 'personal' }[]; problems: ExtensionProblem[] } {
  // paths as they are, not in NFC: Codeg keeps an archive's names (unpack.rs), finds what the manifest names by them
  // and hashes them, so a name in another normal form than the manifest's reference would be missing after install
  const n = normalizePackage(input, { stripWrapper: false, nfc: false });
  const problems: ExtensionProblem[] = n.errors.filter((e) => !GENERAL_LIMITS.has(e.code)).map((e) => (e.path === undefined ? { code: e.code } : { code: e.code, path: e.path }));
  const bytes = n.files.reduce((s, f) => s + f.data.length, 0);
  if (bytes > limits.packageBytes) problems.push({ code: 'too_large', detail: `${bytes} bytes; the limit is ${limits.packageBytes}` });
  if (n.files.length > limits.files) problems.push({ code: 'too_many_files', detail: `${n.files.length} files; the limit is ${limits.files}` });
  return { files: n.files, dropped: n.dropped, problems };
}

/** A JSON Pointer segment (`~` → `~0`, `/` → `~1`). */
const seg = (s: string) => s.replace(/~/g, '~0').replace(/\//g, '~1');

/**
 * The names only a newer Codeg knows (validate.rs forward_compat_issues),
 * found on the manifest as written, before its shape is checked: they win
 * over any other problem, so the message is "needs a newer Codeg".
 */
function newerCodeg(m: Record<string, unknown>, floats: ReadonlySet<string>): ExtensionProblem[] {
  const out: ExtensionProblem[] = [];
  // Value::as_u64: an integer written as one (`2`, not `2.0`)
  const u64 = (v: unknown, at: string): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && !floats.has(at);
  if (u64(m.format, '/format') && !MANIFEST_FORMATS.includes(m.format) && m.format > Math.max(...MANIFEST_FORMATS)) {
    // a newer format may change everything else: only this is told
    return [{ code: 'format_unknown', path: '/format', detail: `needs a newer Codeg: manifest format ${m.format}` }];
  }
  if (u64(m.api, '/api') && m.api > Math.max(...EXTENSION_APIS)) out.push({ code: 'api_unknown', path: '/api', detail: `needs a newer Codeg: extension API ${m.api}` });
  if (Array.isArray(m.capabilities)) {
    m.capabilities.forEach((c, i) => {
      if (typeof c === 'string' && !KNOWN_CAPABILITIES.has(c)) out.push({ code: 'capability_unknown', path: `/capabilities/${i}`, detail: `needs a newer Codeg: capability ${c}` });
    });
  }
  const platforms = (map: unknown, at: string) => {
    if (!isObject(map)) return;
    for (const k of Object.keys(map)) if (!PLATFORM_KEYS.has(k)) out.push({ code: 'platform_unknown', path: `${at}/${seg(k)}`, detail: `needs a newer Codeg: platform ${k}` });
  };
  if (isObject(m.runtime)) platforms(m.runtime.binary, '/runtime/binary');
  if (isObject(m.contributes)) {
    const c = m.contributes;
    for (const k of Object.keys(c)) if (!KNOWN_CONTRIBUTIONS.has(k)) out.push({ code: 'contribution_unknown', path: `/contributes/${seg(k)}`, detail: `needs a newer Codeg: contribution ${k}` });
    if (Array.isArray(c.hooks)) {
      c.hooks.forEach((h, i) => {
        const event = isObject(h) ? h.event : undefined;
        if (typeof event === 'string' && !KNOWN_HOOKS.has(event)) out.push({ code: 'hook_unknown', path: `/contributes/hooks/${i}/event`, detail: `needs a newer Codeg: hook ${event}` });
      });
    }
    if (Array.isArray(c.events)) {
      c.events.forEach((e, i) => {
        if (typeof e === 'string' && !KNOWN_EVENTS.has(e)) out.push({ code: 'event_unknown', path: `/contributes/events/${i}`, detail: `needs a newer Codeg: event ${e}` });
      });
    }
    if (Array.isArray(c.agents)) {
      c.agents.forEach((a, i) => {
        const d = isObject(a) && isObject(a.distribution) ? a.distribution : null;
        if (!d) return;
        platforms(d.binary, `/contributes/agents/${i}/distribution/binary`);
        if (isObject(d.bundled)) platforms(d.bundled.binary, `/contributes/agents/${i}/distribution/bundled/binary`);
      });
    }
  }
  return out;
}

/**
 * The manifest as Codeg reads it, where its schema says less than Codeg
 * takes (CCR S1-1): an agent archive's `url` is read as `archive`
 * (contributes.rs BinaryArtifact's alias), and the capabilities and an MCP
 * server's agent list may name one twice (Codeg reads the first into a set
 * and takes any list; the grant set has each once). A copy; the value is
 * left as it is.
 */
function withAliases(m: Record<string, unknown>): Record<string, unknown> {
  const copy = structuredClone(m);
  if (Array.isArray(copy.capabilities)) copy.capabilities = [...new Set(copy.capabilities)];
  const servers = isObject(copy.contributes) ? copy.contributes.mcp : undefined;
  if (Array.isArray(servers)) {
    for (const server of servers) if (isObject(server) && Array.isArray(server.agents)) server.agents = [...new Set(server.agents)];
  }
  const agents = isObject(copy.contributes) ? copy.contributes.agents : undefined;
  if (!Array.isArray(agents)) return copy;
  for (const a of agents) {
    const binary = isObject(a) && isObject(a.distribution) ? a.distribution.binary : undefined;
    if (!isObject(binary)) continue;
    for (const artifact of Object.values(binary)) {
      if (isObject(artifact) && 'url' in artifact && !('archive' in artifact)) {
        artifact.archive = artifact.url;
        delete artifact.url;
      }
    }
  }
  return copy;
}

/** The innermost of the schema's complaints: the one that says best where the manifest went wrong. */
function schemaProblem(errors: OutputUnit[]): ExtensionProblem {
  const depth = (e: OutputUnit) => e.instanceLocation.split('/').length;
  const worst = errors.reduce((a, b) => (depth(b) > depth(a) ? b : a), errors[0]);
  const path = worst.instanceLocation.replace(/^#/, '');
  return { code: 'manifest_invalid', path, detail: worst.error };
}

// --- what the schema cannot say (the typed parsing of manifest/mod.rs and validate.rs's rules)

/** Why a path is not a portable package path (tree_hash.rs check_package_path; the codes of PackagePathError), or null. */
export function packagePathProblem(path: string): string | null {
  if (path === '') return 'empty';
  if (enc.encode(path).length > 1024) return 'tooLong';
  if (path.startsWith('/')) return 'absolute';
  if (path.includes('\\')) return 'backslash';
  for (const s of path.split('/')) {
    if (s === '') return 'emptySegment';
    if (s === '.' || s === '..') return 'dotSegment';
    if (enc.encode(s).length > 255) return 'segmentTooLong';
    if (/[:*?"<>|\u0000-\u001f\u007f-\u009f]/.test(s)) return 'forbiddenCharacter';
    if (s.endsWith('.') || s.endsWith(' ')) return 'trailingDotOrSpace';
    if (DEVICE_NAMES.has(s.split('.')[0].toUpperCase())) return 'reservedName';
  }
  return null;
}
const DEVICE_NAMES = new Set(['CON', 'PRN', 'AUX', 'NUL', ...Array.from({ length: 10 }, (_, i) => `COM${i}`), ...Array.from({ length: 10 }, (_, i) => `LPT${i}`)]);

/** SemVer 2.0 (the semver crate's Version::parse) */
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
/** one comparator of a Cargo-style requirement (the semver crate's VersionReq::parse): an operator and a full or partial version */
const COMPARATOR = /^(?:=|>=|<=|>|<|~|\^)?\s*(?:0|[1-9]\d*|[*xX])(?:\.(?:0|[1-9]\d*|[*xX])(?:\.(?:0|[1-9]\d*|[*xX])(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)?)?$/;
const isVersionRange = (text: string) => {
  const t = text.trim();
  return !!t && t.split(',').every((part) => COMPARATOR.test(part.trim()));
};

const ICON_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'];
/** an icon that names a file (it has `/` or `.`), not a Lucide icon name */
const iconFile = (icon: string | null | undefined): string | null => (icon && (icon.includes('/') || icon.includes('.')) ? icon : null);
/** the extension of a path's last segment, lowercased (manifest/mod.rs PackagePath::extension) */
function extensionOf(path: string): string | null {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return null;
  return name.slice(dot + 1).toLowerCase();
}
function iconProblem(icon: string): string | null {
  if (iconFile(icon)) {
    if (packagePathProblem(icon)) return 'an icon file must be a valid package path';
    return ICON_EXTENSIONS.includes(extensionOf(icon) ?? '') ? null : 'an icon file must be a png, jpg, jpeg, webp, gif or svg image';
  }
  const ok = icon.length <= 64 && icon.split('-').every((w) => /^[a-z0-9]+$/.test(w));
  return ok ? null : 'an icon name is lowercase letters and digits in `-`-separated words';
}

const MODIFIERS = new Set(['shift', 'meta', 'control', 'ctrl', 'alt', 'option', 'mod', 'cmd', 'command']);
const NAMED_KEYS = new Set(['space', 'spacebar', 'enter', 'return', 'escape', 'esc', 'tab', 'backspace', 'delete', 'arrowup', 'up', 'arrowdown', 'down', 'arrowleft', 'left', 'arrowright', 'right']);
function isKey(raw: string): boolean {
  const key = raw.trim();
  if (!key) return false;
  if ([...key].length === 1) return /^[\x21-\x7e]$/.test(key);
  if (key.startsWith('f') && /^f[1-9]\d?$/.test(key)) return Number(key.slice(1)) <= 24;
  return NAMED_KEYS.has(key);
}
/** Why a shortcut does not follow Codeg's grammar (manifest/keybinding.rs), or null. */
export function keybindingProblem(text: string): string | null {
  const lowered = text.trim().replace(/[A-Z]/g, (c) => c.toLowerCase());
  if (!lowered) return 'it is empty';
  let prefix = '';
  let key = lowered;
  if (lowered === '+') key = '+';
  else if (lowered.endsWith('++')) {
    prefix = lowered.slice(0, -2);
    key = '+';
  } else if (lowered.includes('+')) {
    const at = lowered.lastIndexOf('+');
    prefix = lowered.slice(0, at);
    key = lowered.slice(at + 1);
  }
  if (MODIFIERS.has(key.trim())) return 'the last part must be a key, not a modifier';
  if (!isKey(key)) return 'unknown key';
  let mod = false;
  let alt = false;
  for (const part of prefix.split('+').map((p) => p.trim()).filter(Boolean)) {
    if (['mod', 'cmd', 'command', 'meta', 'ctrl', 'control'].includes(part)) mod = true;
    else if (part === 'alt' || part === 'option') alt = true;
    else if (part !== 'shift') return 'unknown modifier';
  }
  return mod || alt ? null : "an extension's shortcut needs Mod or Alt";
}

const HEX_COLOR = /^#(?:[0-9A-Fa-f]{3}|[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$/;
/** a theme token's value (manifest/theme.rs check_theme_value): `radius` a length, any other a color literal */
function themeValueOk(token: string, value: string): boolean {
  if (token === 'radius') return /^\d+(?:\.\d+)?(?:rem|px)$/.test(value);
  if (value.length > 64) return false;
  if (HEX_COLOR.test(value)) return true;
  const inner = /^(?:rgb|hsl|oklch)\((.*)\)$/s.exec(value)?.[1];
  if (inner === undefined) return false;
  const bare = inner.replace(/deg/g, '');
  return /\d/.test(bare) && /^[\d.%/ ]*$/.test(bare);
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SETTING_KEY = /^[A-Za-z0-9_.-]{1,128}$/;
/** The setting keys a value names with `${setting:<key>}`; null when a `${` is anything else (settings.rs setting_references). */
function settingReferences(value: string): string[] | null {
  const prefix = '${setting:';
  const keys: string[] = [];
  let from = 0;
  for (;;) {
    const at = value.indexOf('${', from);
    if (at < 0) return keys;
    if (!value.startsWith(prefix, at)) return null;
    const close = value.indexOf('}', at + prefix.length);
    if (close < 0) return null;
    const key = value.slice(at + prefix.length, close);
    if (!SETTING_KEY.test(key)) return null;
    keys.push(key);
    from = close + 1;
  }
}

/** JSON values equal, numbers by value (validate.rs json_values_equal). */
const sameValue = (a: unknown, b: unknown) => (typeof a === 'number' && typeof b === 'number' ? a === b : JSON.stringify(a) === JSON.stringify(b));
const hasType = (type: SettingFieldPart['type'], v: unknown) =>
  type === 'string' ? typeof v === 'string' : type === 'number' ? typeof v === 'number' : type === 'integer' ? Number.isInteger(v) : typeof v === 'boolean';

/** Setting keys Codeg's interface cannot carry (settings.rs RESERVED_SETTING_KEYS): compared exactly. */
const RESERVED_SETTING_KEYS = new Set(['__proto__', 'constructor', 'prototype', '__TAURI_TO_IPC_KEY__']);

/** What is inconsistent about a setting field (validate.rs setting_field_issues), as SettingFieldIssue's names. */
function settingFieldIssues(f: SettingFieldPart): string[] {
  const issues: string[] = [];
  if (RESERVED_SETTING_KEYS.has(f.key)) issues.push('keyReserved');
  const numeric = f.type === 'number' || f.type === 'integer';
  const allowed = f.enum ?? null;
  const hasDefault = f.default !== undefined && f.default !== null;
  if (f.secret) {
    if (f.type !== 'string') issues.push('secretNotString');
    if (hasDefault) issues.push('secretWithDefault');
    if (allowed) issues.push('secretWithEnum');
  }
  if (f.multiline && f.type !== 'string') issues.push('multilineNotString');
  const min = f.min ?? null;
  const max = f.max ?? null;
  if (min !== null || max !== null) {
    if (!numeric) issues.push('rangeNotNumeric');
    else {
      if (f.type === 'integer' && ![min, max].every((n) => n === null || Number.isInteger(n))) issues.push('boundNotInteger');
      if (min !== null && max !== null && min > max) issues.push('minAboveMax');
    }
  }
  if (allowed) {
    if (!allowed.length) issues.push('emptyEnum');
    if (!allowed.every((v) => hasType(f.type, v))) issues.push('enumValueWrongType');
    if (allowed.some((v, i) => allowed.slice(0, i).some((w) => sameValue(v, w)))) issues.push('duplicateEnumValue');
  }
  const titles = f.enumTitles ?? null;
  if (titles && (!allowed || allowed.length !== titles.length)) issues.push('enumTitlesMismatch');
  if (hasDefault && !f.secret) {
    const v = f.default;
    if (!hasType(f.type, v)) issues.push('defaultWrongType');
    else if (allowed && !allowed.some((a) => sameValue(a, v))) issues.push('defaultNotAllowed');
    else if (typeof v === 'number' && ((min !== null && v < min) || (max !== null && v > max))) issues.push('defaultOutOfRange');
  }
  return issues;
}

const isHarnessRef = (ref: string) => /^[a-z0-9][a-z0-9.-]{0,252}\/[a-z0-9-]{1,64}$/.test(ref);
const isCron = (cron: string) => {
  const fields = cron.trim().split(/\s+/);
  return fields.length === 5 && fields.every((f) => /^[A-Za-z0-9*,/?-]+$/.test(f));
};

/** Every `{locale: text}` of a manifest, where it is (validate.rs check_texts' list, with the title and description). */
function localizedTexts(m: ExtensionManifest): [string, Text][] {
  const c = contributesOf(m);
  const out: [string, Text | null | undefined][] = [
    ['/title', m.title],
    ['/description', m.description],
  ];
  (c.settings?.fields ?? []).forEach((f, i) => {
    const at = `/contributes/settings/fields/${i}`;
    out.push([`${at}/title`, f.title], [`${at}/description`, f.description], [`${at}/placeholder`, f.placeholder]);
    (f.enumTitles ?? []).forEach((t, j) => out.push([`${at}/enumTitles/${j}`, isObject(t) ? (t as Text) : null]));
  });
  (c.tools ?? []).forEach((t, i) => out.push([`/contributes/tools/${i}/description`, t.description]));
  const titled = (list: { title?: Text }[] | undefined, at: string) => (list ?? []).forEach((x, i) => out.push([`/contributes/${at}/${i}/title`, x.title]));
  titled(c.commands, 'commands');
  titled(c.panels, 'panels');
  (c.panels ?? []).forEach((p, i) => titled(p.actions, `panels/${i}/actions`));
  titled(c.themes, 'themes');
  titled(c.terminalThemes, 'terminalThemes');
  titled(c.quickMessages, 'quickMessages');
  (c.automationTemplates ?? []).forEach((t, i) => out.push([`/contributes/automationTemplates/${i}/title`, t.title], [`/contributes/automationTemplates/${i}/description`, t.description]));
  // the phase-two mount points' texts (manifest/mounts.rs: every LocalizedText)
  titled(c.timelineItems, 'timelineItems');
  titled(c.slashCommands, 'slashCommands');
  (c.slashCommands ?? []).forEach((x, i) => out.push([`/contributes/slashCommands/${i}/description`, x.description]));
  titled(c.attachmentSources, 'attachmentSources');
  (c.attachmentSources ?? []).forEach((x, i) => out.push([`/contributes/attachmentSources/${i}/placeholder`, x.placeholder]));
  titled(c.composerActions, 'composerActions');
  (c.composerActions ?? []).forEach((x, i) => titled(x.menu, `composerActions/${i}/menu`));
  titled(c.sessionActions, 'sessionActions');
  titled(c.workspaceActions, 'workspaceActions');
  titled(c.workspaceBadges, 'workspaceBadges');
  titled(c.fileViewers, 'fileViewers');
  titled(c.sidebarViews, 'sidebarViews');
  titled(c.newWorkspaceItems, 'newWorkspaceItems');
  (c.newWorkspaceItems ?? []).forEach((x, i) => out.push([`/contributes/newWorkspaceItems/${i}/description`, x.description]));
  titled(c.usageSources, 'usageSources');
  return out.filter((x): x is [string, Text] => isObject(x[1]));
}

/** What Codeg's LocalizedText refuses beyond the schema (text.rs): a locale tag over 35 bytes, or one locale twice (`zh-CN`, `zh_cn`). */
function localizedProblem(text: Text): string | null {
  const seen = new Set<string>();
  for (const locale of Object.keys(text)) {
    if (locale.length > 35) return `invalid locale tag ${JSON.stringify(locale)}`;
    const folded = locale.replace(/_/g, '-').toLowerCase();
    if (seen.has(folded)) return `locale ${JSON.stringify(locale)} appears more than once`;
    seen.add(folded);
  }
  return null;
}

/** The rules a manifest that has the schema's shape must also keep (manifest/mod.rs's typed parsing and validate.rs validate_manifest). */
function manifestRules(m: ExtensionManifest): ExtensionProblem[] {
  const out: ExtensionProblem[] = [];
  const bad = (code: string, path: string, detail: string) => out.push({ code, path, detail });
  const c = contributesOf(m);

  // what serde's typed parsing refuses
  if (!MANIFEST_FORMATS.includes(m.format)) bad('manifest_invalid', '/format', `format must be ${MANIFEST_FORMATS.join(' or ')}`);
  if (!EXTENSION_APIS.includes(m.api)) bad('manifest_invalid', '/api', `api must be ${EXTENSION_APIS.join(' or ')}`);
  if (['con', 'prn', 'aux', 'nul', ...Array.from({ length: 10 }, (_, i) => `com${i}`), ...Array.from({ length: 10 }, (_, i) => `lpt${i}`)].includes(m.id.split('.')[0])) {
    bad('manifest_invalid', '/id', 'the publisher is a reserved device name on Windows');
  }
  if (!SEMVER.test(m.version)) bad('manifest_invalid', '/version', `invalid version ${JSON.stringify(m.version)}: not SemVer 2.0`);
  if (!isVersionRange(m.codeg)) bad('manifest_invalid', '/codeg', `invalid version range ${JSON.stringify(m.codeg)}`);
  for (const [at, text] of localizedTexts(m)) {
    const why = localizedProblem(text);
    if (why) bad('manifest_invalid', at, why);
  }
  const path = (at: string, p: string | null | undefined) => {
    const why = p === null || p === undefined ? null : packagePathProblem(p);
    if (why) bad('manifest_invalid', at, `invalid package path ${JSON.stringify(p)}: ${why}`);
  };
  const icon = (at: string, value: string | null | undefined) => {
    const why = value ? iconProblem(value) : null;
    if (why) bad('manifest_invalid', at, why);
  };
  icon('/icon', m.icon);
  const rt = m.runtime ?? null;
  if (rt) {
    const node = rt.node ?? null;
    const main = rt.main ?? null;
    const binary = rt.binary ?? null;
    if (binary && (node !== null || main !== null)) bad('manifest_invalid', '/runtime', '`runtime` is either `node` with `main`, or `binary`, not both');
    else if (binary && !Object.keys(binary).length) bad('manifest_invalid', '/runtime/binary', '`runtime.binary` must list at least one platform');
    else if (!binary && (node === null || main === null)) bad('manifest_invalid', '/runtime', 'a Node.js runtime needs both `node` (the version range) and `main` (the entry script)');
    if (node !== null && !isVersionRange(node)) bad('manifest_invalid', '/runtime/node', `invalid version range ${JSON.stringify(node)}`);
    path('/runtime/main', main);
    for (const [k, p] of Object.entries(binary ?? {})) path(`/runtime/binary/${k}`, p);
  }
  (c.commands ?? []).forEach((cmd, i) => {
    const why = cmd.keybinding ? keybindingProblem(cmd.keybinding) : null;
    if (why) bad('manifest_invalid', `/contributes/commands/${i}/keybinding`, `invalid keybinding ${JSON.stringify(cmd.keybinding)}: ${why}`);
  });
  (c.panels ?? []).forEach((p, i) => {
    path(`/contributes/panels/${i}/entry`, p.entry);
    icon(`/contributes/panels/${i}/icon`, p.icon);
    (p.actions ?? []).forEach((a, j) => icon(`/contributes/panels/${i}/actions/${j}/icon`, a.icon));
  });
  (c.mcp ?? []).forEach((s, i) => {
    if (s.command !== 'node') path(`/contributes/mcp/${i}/command`, s.command);
  });
  (c.agents ?? []).forEach((a, i) => {
    icon(`/contributes/agents/${i}/icon`, a.icon);
    const b = a.distribution.bundled;
    if (b) {
      path(`/contributes/agents/${i}/distribution/bundled/node`, b.node);
      for (const [k, p] of Object.entries(b.binary ?? {})) path(`/contributes/agents/${i}/distribution/bundled/binary/${k}`, p);
    }
  });
  // (a terminal color's keys and hex values are the schema's to check)
  (c.themes ?? []).forEach((t, i) => {
    for (const mode of ['light', 'dark'] as const) {
      for (const [token, value] of Object.entries(t[mode] ?? {})) {
        if (!themeValueOk(token, value)) bad('manifest_invalid', `/contributes/themes/${i}/${mode}/${seg(token)}`, `${JSON.stringify(token)}: not a value a theme may set`);
      }
    }
    for (const [name, file] of Object.entries(t.decor?.art ?? {})) path(`/contributes/themes/${i}/decor/art/${seg(name)}`, file);
  });
  (c.automationTemplates ?? []).forEach((t, i) => icon(`/contributes/automationTemplates/${i}/icon`, t.icon));
  (c.timelineItems ?? []).forEach((t, i) => path(`/contributes/timelineItems/${i}/spec`, t.spec));
  for (const [key, list] of mountIcons(c)) list.forEach((x, i) => icon(`/contributes/${key}/${i}/icon`, x.icon));
  if (c.settings && c.settings.version > U32_MAX) bad('manifest_invalid', '/contributes/settings/version', 'settings.version is too large');

  // validate.rs check_runtime_only
  if (!rt) {
    const needs = (at: string, what: string) => bad('requires_runtime', at, `${what} need the extension to have a runtime`);
    if (c.hooks?.length) needs('/contributes/hooks', 'hooks');
    if (c.events?.length) needs('/contributes/events', 'events');
    if (c.commands?.length) needs('/contributes/commands', 'commands');
    if (c.tools?.length) needs('/contributes/tools', 'tools');
    if (c.statusBar?.length) needs('/contributes/statusBar', 'status bar items');
    (c.panels ?? []).forEach((p, i) => {
      if (p.nav?.badge) needs(`/contributes/panels/${i}/nav/badge`, 'a navigation badge');
      if (p.ui === 'declarative' && !p.entry) needs(`/contributes/panels/${i}`, 'a panel without an entry file');
    });
    if (c.settings?.migrate) needs('/contributes/settings/migrate', 'settings migration');
    // phase two: the mount points the process answers or writes
    for (const [key, what] of RUNTIME_MOUNTS) if ((c[key as keyof ContributesPart] as unknown[] | undefined)?.length) needs(`/contributes/${key}`, what);
  }

  // check_capabilities (an unused hooks:*/events:* capability is only a warning in Codeg: not told here)
  const declared = new Set(m.capabilities ?? []);
  (c.hooks ?? []).forEach((h, i) => {
    const need = hookCapability(h.event);
    if (!declared.has(need)) bad('missing_capability', `/contributes/hooks/${i}/event`, `needs the ${need} capability`);
  });
  (c.events ?? []).forEach((e, i) => {
    const need = eventCapability(e);
    if (!declared.has(need)) bad('missing_capability', `/contributes/events/${i}`, `needs the ${need} capability`);
  });
  if (c.timelineItems?.length && !declared.has('timeline:write')) bad('missing_capability', '/contributes/timelineItems', 'needs the timeline:write capability');

  // check_ids
  const duplicates = (kind: string, base: string, field: string, ids: string[]) => {
    const seen = new Set<string>();
    ids.forEach((id, i) => {
      if (seen.has(id)) bad('duplicate_id', `${base}/${i}${field}`, `${kind} id ${JSON.stringify(id)} is used twice`);
      seen.add(id);
    });
  };
  duplicates('setting', '/contributes/settings/fields', '/key', (c.settings?.fields ?? []).map((f) => f.key));
  duplicates('tool', '/contributes/tools', '/id', (c.tools ?? []).map((x) => x.id));
  duplicates('command', '/contributes/commands', '/id', (c.commands ?? []).map((x) => x.id));
  duplicates('panel', '/contributes/panels', '/id', (c.panels ?? []).map((x) => x.id));
  duplicates('statusBar', '/contributes/statusBar', '/id', (c.statusBar ?? []).map((x) => x.id));
  duplicates('hook', '/contributes/hooks', '/event', (c.hooks ?? []).map((x) => x.event));
  duplicates('event', '/contributes/events', '', c.events ?? []);
  duplicates('mcp', '/contributes/mcp', '/id', (c.mcp ?? []).map((x) => x.id));
  duplicates('agent', '/contributes/agents', '/id', (c.agents ?? []).map((x) => x.id));
  duplicates('theme', '/contributes/themes', '/id', (c.themes ?? []).map((x) => x.id));
  duplicates('terminalTheme', '/contributes/terminalThemes', '/id', (c.terminalThemes ?? []).map((x) => x.id));
  duplicates('quickMessage', '/contributes/quickMessages', '/id', (c.quickMessages ?? []).map((x) => x.id));
  duplicates('automationTemplate', '/contributes/automationTemplates', '/id', (c.automationTemplates ?? []).map((x) => x.id));
  // phase two
  duplicates('timelineItem', '/contributes/timelineItems', '/id', (c.timelineItems ?? []).map((x) => x.id));
  duplicates('toolRenderer', '/contributes/toolRenderers', '/id', (c.toolRenderers ?? []).map((x) => x.id));
  duplicates('slashCommand', '/contributes/slashCommands', '/id', (c.slashCommands ?? []).map((x) => x.id));
  duplicates('slashCommand', '/contributes/slashCommands', '/name', (c.slashCommands ?? []).map((x) => x.name));
  duplicates('attachmentSource', '/contributes/attachmentSources', '/id', (c.attachmentSources ?? []).map((x) => x.id));
  duplicates('composerAction', '/contributes/composerActions', '/id', (c.composerActions ?? []).map((x) => x.id));
  (c.composerActions ?? []).forEach((a, i) => duplicates('composerAction', `/contributes/composerActions/${i}/menu`, '/id', (a.menu ?? []).map((x) => x.id)));
  duplicates('sessionAction', '/contributes/sessionActions', '/id', (c.sessionActions ?? []).map((x) => x.id));
  duplicates('workspaceAction', '/contributes/workspaceActions', '/id', (c.workspaceActions ?? []).map((x) => x.id));
  duplicates('workspaceBadge', '/contributes/workspaceBadges', '/id', (c.workspaceBadges ?? []).map((x) => x.id));
  duplicates('fileViewer', '/contributes/fileViewers', '/id', (c.fileViewers ?? []).map((x) => x.id));
  duplicates('sidebarView', '/contributes/sidebarViews', '/id', (c.sidebarViews ?? []).map((x) => x.id));
  duplicates('newWorkspaceItem', '/contributes/newWorkspaceItems', '/id', (c.newWorkspaceItems ?? []).map((x) => x.id));
  duplicates('usageSource', '/contributes/usageSources', '/id', (c.usageSources ?? []).map((x) => x.id));

  // check_panels: a panel only a phase-two mount point shows needs no placement of its own (mounted_panels)
  const panels = c.panels ?? [];
  const mounted = mountedPanels(c);
  panels.forEach((p, i) => {
    const base = `/contributes/panels/${i}`;
    if (!p.placements.length && !mounted.has(p.id)) bad('no_placements', `${base}/placements`, 'a panel needs at least one placement');
    if (new Set(p.placements).size !== p.placements.length) bad('duplicate_placement', `${base}/placements`, 'a placement is listed twice');
    if (p.nav && !p.placements.includes('page')) bad('nav_without_page', `${base}/nav`, '`nav` needs the `page` placement');
    if (p.ui === 'frame') {
      if (!(p.entry && p.entry.startsWith('ui/') && extensionOf(p.entry) === 'html')) bad('frame_entry_invalid', `${base}/entry`, 'a frame panel needs an `.html` entry under `ui/`');
    } else if (p.entry && extensionOf(p.entry) !== 'json') bad('declarative_entry_not_json', `${base}/entry`, "a declarative panel's entry must be a `.json` spec");
    // check_panel_actions (API 1.3)
    const actions = p.actions ?? [];
    if (actions.length) {
      if (actions.length > MAX_PANEL_ACTIONS) bad('too_many_panel_actions', `${base}/actions`, `${actions.length} page actions; at most ${MAX_PANEL_ACTIONS}`);
      if (!p.placements.includes('page')) bad('panel_actions_without_page', `${base}/actions`, '`actions` needs the `page` placement');
      const commands = new Set((c.commands ?? []).map((x) => x.id));
      const seen = new Set<string>();
      actions.forEach((a, j) => {
        const at = `${base}/actions/${j}`;
        if (seen.has(a.id)) bad('duplicate_panel_action', `${at}/id`, `action id ${JSON.stringify(a.id)} is used twice in the panel`);
        seen.add(a.id);
        if (a.command != null) {
          if (!commands.has(a.command)) bad('unknown_reference', `${at}/command`, `unknown command ${JSON.stringify(a.command)}`);
        } else if (p.ui !== 'frame') bad('panel_action_without_command', at, 'an action without `command` needs a frame panel (`ui: "frame"`)');
      });
    }
  });
  const withNav = panels.filter((p) => !!p.nav).map((p) => p.id);
  if (withNav.length > 1) bad('multiple_nav_panels', '/contributes/panels', `only one panel may declare \`nav\`; these do: ${withNav.join(', ')}`);
  if (m.keepPagesAlive && !panels.some((p) => p.placements.includes('page'))) bad('keep_pages_alive_without_page', '/keepPagesAlive', '`keepPagesAlive` needs a panel with the `page` placement');
  // a status bar item's popover (API 1.5) names one of the panels
  const panelIds = new Set(panels.map((p) => p.id));
  (c.statusBar ?? []).forEach((item, i) => {
    if (item.popover != null && !panelIds.has(item.popover)) bad('unknown_reference', `/contributes/statusBar/${i}/popover`, `no panel with id ${JSON.stringify(item.popover)}`);
  });
  if ((c.statusBar ?? []).length > MAX_STATUS_BAR_ITEMS) bad('too_many_status_bar_items', '/contributes/statusBar', `${c.statusBar!.length} status bar items; at most ${MAX_STATUS_BAR_ITEMS}`);

  // check_hooks
  (c.hooks ?? []).forEach((h, i) => {
    // the title hook keeps or replaces a title: there is nothing to refuse, so a failure cannot deny either
    if (h.event === 'conversation.create.before' && h.onError === 'deny') bad('hook_cannot_deny', `/contributes/hooks/${i}/onError`, `the ${h.event} hook cannot deny, so \`onError: "deny"\` is not allowed`);
    const t = h.timeoutMs ?? null;
    if (t !== null && (t === 0 || t > MAX_HOOK_TIMEOUT_MS)) bad('hook_timeout_out_of_range', `/contributes/hooks/${i}/timeoutMs`, `hook timeout ${t} ms is outside 1–${MAX_HOOK_TIMEOUT_MS} ms`);
  });

  // check_settings
  if (c.settings) {
    if (c.settings.version === 0) bad('settings_version_not_positive', '/contributes/settings/version', 'settings.version must be a positive integer');
    (c.settings.fields ?? []).forEach((f, i) => {
      for (const reason of settingFieldIssues(f)) bad('invalid_setting_field', `/contributes/settings/fields/${i}`, `setting ${JSON.stringify(f.key)}: ${reason}`);
    });
  }

  // check_tools
  const objectSchema = (s: unknown) => isObject(s) && s.type === 'object';
  (c.tools ?? []).forEach((t, i) => {
    if (!objectSchema(t.input)) bad('tool_schema_not_object', `/contributes/tools/${i}/input`, "the tool's input must be an object schema");
    if (t.output !== undefined && t.output !== null && !objectSchema(t.output)) bad('tool_schema_not_object', `/contributes/tools/${i}/output`, "the tool's output must be an object schema");
  });

  // check_mcp
  const settingKeys = new Set((c.settings?.fields ?? []).map((f) => f.key));
  (c.mcp ?? []).forEach((s, i) => {
    const base = `/contributes/mcp/${i}`;
    const issue = (at: string, why: string) => bad('invalid_mcp_server', at, `MCP server ${JSON.stringify(s.id)}: ${why}`);
    for (const [name, value] of Object.entries(s.env ?? {})) {
      const at = `${base}/env/${seg(name)}`;
      // (a `CODEG_` name is a name like any other)
      if (!ENV_NAME.test(name)) issue(at, `invalid environment variable name ${JSON.stringify(name)}`);
      const keys = settingReferences(value);
      if (keys === null) issue(at, `environment variable ${JSON.stringify(name)} has a malformed \`\${setting:…}\` reference`);
      else for (const key of keys) if (!settingKeys.has(key)) issue(at, `environment variable ${JSON.stringify(name)} refers to undeclared setting ${JSON.stringify(key)}`);
    }
    if (Array.isArray(s.agents) && !s.agents.length) issue(`${base}/agents`, 'the list of agents is empty');
  });

  // check_agents
  (c.agents ?? []).forEach((a, i) => {
    const base = `/contributes/agents/${i}`;
    const issue = (at: string, why: string) => bad('invalid_agent', at, `agent ${JSON.stringify(a.id)}: ${why}`);
    if (!(a.id && !a.id.startsWith('.') && /^[A-Za-z0-9._-]+$/.test(a.id))) issue(`${base}/id`, 'the agent id may only have letters, digits, `.`, `_` and `-`, and not start with `.`');
    else {
      const length = 4 + m.id.length + 1 + a.id.length;
      if (length > MAX_EXTENSION_AGENT_ID_LEN) issue(`${base}/id`, `\`ext~<extension id>~<agent id>\` is ${length} characters, more than ${MAX_EXTENSION_AGENT_ID_LEN}`);
    }
    if (!a.name.trim()) issue(`${base}/name`, 'the agent name is empty');
    const dist = `${base}/distribution`;
    const d = a.distribution;
    const envs: [string, Record<string, string> | undefined][] = [];
    if (d.npx) {
      const at = d.npx.package.lastIndexOf('@');
      const version = at > 0 ? d.npx.package.slice(at + 1) : '';
      if (!(at > 0 && version && SEMVER.test(version))) issue(`${dist}/npx/package`, `npx package ${JSON.stringify(d.npx.package)} must name an exact version, like \`@scope/name@1.2.3\``);
      envs.push([`${dist}/npx/env`, d.npx.env]);
    } else if (d.uvx) {
      const [name, version] = d.uvx.package.split(/==(.*)/s);
      const bare = name.includes('[') ? (name.endsWith(']') && name.indexOf('[') > 0 ? name.slice(0, name.indexOf('[')) : '') : name;
      const ok = version !== undefined && /^[A-Za-z0-9._-]+$/.test(bare) && /^[A-Za-z0-9.+!-]+$/.test(version);
      if (!ok) issue(`${dist}/uvx/package`, `uvx package ${JSON.stringify(d.uvx.package)} must name an exact version, like \`name==1.2.3\``);
      envs.push([`${dist}/uvx/env`, d.uvx.env]);
    } else if (d.binary) {
      if (!Object.keys(d.binary).length) issue(`${dist}/binary`, 'the binary distribution lists no platform');
      for (const [platform, artifact] of Object.entries(d.binary)) {
        const at = `${dist}/binary/${platform}`;
        if (!/^[0-9A-Fa-f]{64}$/.test(artifact.sha256)) issue(`${at}/sha256`, `the ${platform} archive's sha256 is not 64 hex digits`);
        if (!/^https?:\/\//.test(artifact.archive)) issue(`${at}/archive`, `the ${platform} archive URL must be http or https`);
        if (!artifact.cmd.trim()) issue(`${at}/cmd`, `the ${platform} archive has no \`cmd\``);
        envs.push([`${at}/env`, artifact.env]);
      }
    } else if (d.bundled) {
      const node = d.bundled.node ?? null;
      const binaries = Object.keys(d.bundled.binary ?? {}).length;
      if ((node !== null) === binaries > 0) issue(`${dist}/bundled`, 'a bundled distribution has exactly one of `node` and `binary`');
      envs.push([`${dist}/bundled/env`, d.bundled.env]);
    }
    for (const [at, vars] of envs) for (const name of Object.keys(vars ?? {})) if (!ENV_NAME.test(name)) issue(`${at}/${seg(name)}`, `invalid environment variable name ${JSON.stringify(name)}`);
  });

  // check_themes
  for (const [list, at] of [
    [c.themes, 'themes'],
    [c.terminalThemes, 'terminalThemes'],
  ] as const) {
    (list ?? []).forEach((t, i) => {
      if (!Object.keys(t.light ?? {}).length && !Object.keys(t.dark ?? {}).length && !t.decor) bad('empty_theme', `/contributes/${at}/${i}`, `theme ${JSON.stringify(t.id)} sets no value`);
    });
  }

  // check_automation_templates
  (c.automationTemplates ?? []).forEach((t, i) => {
    const cron = t.cron ?? null;
    const ok = cron !== null ? isCron(cron) : t.trigger === 'manual';
    if (!ok) bad('invalid_cron', `/contributes/automationTemplates/${i}/cron`, `automation template ${JSON.stringify(t.id)} needs a valid five-field cron expression`);
  });

  // check_recommendations
  (m.recommends ?? []).forEach((r, i) => {
    if (!isHarnessRef(r.ref)) bad('invalid_recommendation', `/recommends/${i}/ref`, `recommendation ${JSON.stringify(r.ref)} is not \`<publisher>/<name>\``);
  });

  out.push(...mountProblems(c));
  return out;
}

/** The ids of the panels a phase-two mount point shows in a place of its own: a timeline item's, a file viewer's, a sidebar view's, a status bar item's popover (validate.rs mounted_panels). An action's panel is not one: it opens as a workspace tab or a page. */
function mountedPanels(c: ContributesPart): Set<string> {
  const ids = new Set<string>();
  for (const t of c.timelineItems ?? []) if (t.panel != null) ids.add(t.panel);
  for (const v of c.fileViewers ?? []) ids.add(v.panel);
  for (const v of c.sidebarViews ?? []) ids.add(v.panel);
  for (const s of c.statusBar ?? []) if (s.popover != null) ids.add(s.popover);
  return ids;
}

/** The phase-two mount points with an icon, by their key (validate.rs validate_package's list). */
const mountIcons = (c: ContributesPart): [string, { icon?: string | null }[]][] => [
  ['attachmentSources', c.attachmentSources ?? []],
  ['composerActions', c.composerActions ?? []],
  ['sessionActions', c.sessionActions ?? []],
  ['workspaceActions', c.workspaceActions ?? []],
  ['sidebarViews', c.sidebarViews ?? []],
  ['usageSources', c.usageSources ?? []],
];

/** A slash command name: 1–32 lowercase ASCII letters, digits or `-`, starting with a letter or digit (validate.rs is_slash_command_name). */
const isSlashCommandName = (name: string) => /^[a-z0-9][a-z0-9-]{0,31}$/.test(name);

/**
 * The phase-two mount point rules (validate.rs check_mounts): each kind's
 * limit, actions with exactly one target, references to declared commands
 * and panels, frame panels where a frame is drawn, and each kind's shape.
 * (The locale checks there only warn.)
 */
function mountProblems(c: ContributesPart): ExtensionProblem[] {
  const out: ExtensionProblem[] = [];
  const bad = (code: string, path: string, detail: string) => out.push({ code, path, detail });
  for (const [key, max, kind] of MOUNT_KINDS) {
    const count = (c[key as keyof ContributesPart] as unknown[] | undefined)?.length ?? 0;
    if (count > max) bad('too_many_contributions', `/contributes/${key}`, `${count} ${kind} contributions; at most ${max}`);
  }
  const invalid = (path: string, kind: string, id: string, reason: string, why: string) => bad('invalid_mount', path, `${kind} ${JSON.stringify(id)}: ${reason}: ${why}`);
  const commands = new Set((c.commands ?? []).map((x) => x.id));
  // panel id → how it is drawn, and whether it has a placement
  const panels = new Map((c.panels ?? []).map((p) => [p.id, { frame: p.ui === 'frame', placed: p.placements.length > 0 }]));
  // a panel that must exist; a frame panel when `frame`; with a placement to open it in when `placeable` (an action's panel)
  const checkPanel = (path: string, id: string, frame: boolean, placeable: boolean) => {
    const p = panels.get(id);
    if (!p) bad('unknown_reference', path, `no panel with id ${JSON.stringify(id)}`);
    else if (frame && !p.frame) bad('panel_not_frame', path, `panel ${JSON.stringify(id)} must be a frame panel (\`ui: "frame"\`)`);
    else if (placeable && !p.placed) bad('panel_not_placeable', path, `panel ${JSON.stringify(id)} has no placement an action can open it in`);
  };
  const checkAction = (path: string, kind: string, id: string, a: MountActionPart, insertAllowed: boolean) => {
    const targets = [a.command, a.panel, a.insertText].filter((t) => t != null).length;
    if (targets !== 1) invalid(path, kind, id, 'actionTargets', 'an action needs exactly one of `command`, `panel` and `insertText`');
    if (a.insertText != null && !insertAllowed) invalid(`${path}/insertText`, kind, id, 'insertTextNotAllowed', '`insertText` is only for composer actions');
    if (a.command != null && !commands.has(a.command)) bad('unknown_reference', `${path}/command`, `no command with id ${JSON.stringify(a.command)}`);
    if (a.panel != null) checkPanel(`${path}/panel`, a.panel, false, true);
  };

  (c.timelineItems ?? []).forEach((t, i) => {
    const base = `/contributes/timelineItems/${i}`;
    if ((t.spec != null) === (t.panel != null)) invalid(base, 'timelineItem', t.id, 'rendererTargets', 'a timeline item needs exactly one of `spec` and `panel`');
    if (t.spec != null && extensionOf(t.spec) !== 'json') invalid(`${base}/spec`, 'timelineItem', t.id, 'specNotJson', "a timeline item's spec must be a `.json` file");
    if (t.panel != null) checkPanel(`${base}/panel`, t.panel, true, false);
  });
  (c.toolRenderers ?? []).forEach((r, i) => {
    const base = `/contributes/toolRenderers/${i}`;
    const matches = (r.tools?.length ?? 0) + (r.kinds?.length ?? 0);
    if (matches === 0) invalid(base, 'toolRenderer', r.id, 'noToolMatch', 'a tool renderer needs at least one of `tools` and `kinds`');
    else if (matches > MAX_TOOL_RENDERER_MATCHES) invalid(base, 'toolRenderer', r.id, 'tooManyToolMatches', `a tool renderer lists more than ${MAX_TOOL_RENDERER_MATCHES} tool names and kinds`);
  });
  (c.slashCommands ?? []).forEach((x, i) => {
    if (!isSlashCommandName(x.name)) invalid(`/contributes/slashCommands/${i}/name`, 'slashCommand', x.id, 'slashNameInvalid', 'a slash command name must be 1–32 lowercase letters, digits or `-`');
  });
  (c.composerActions ?? []).forEach((a, i) => {
    const base = `/contributes/composerActions/${i}`;
    const menu = a.menu ?? [];
    if ((a.action != null) === menu.length > 0) invalid(base, 'composerAction', a.id, 'actionOrMenu', 'a composer action needs exactly one of `action` and `menu`');
    if (menu.length > MAX_COMPOSER_MENU_ITEMS) invalid(`${base}/menu`, 'composerAction', a.id, 'menuTooLong', `a composer action's menu has more than ${MAX_COMPOSER_MENU_ITEMS} items`);
    if (a.action != null) checkAction(`${base}/action`, 'composerAction', a.id, a.action, true);
    menu.forEach((item, j) => checkAction(`${base}/menu/${j}/action`, 'composerAction', a.id, item.action, true));
  });
  (c.sessionActions ?? []).forEach((a, i) => checkAction(`/contributes/sessionActions/${i}/action`, 'sessionAction', a.id, a.action, false));
  (c.workspaceActions ?? []).forEach((a, i) => checkAction(`/contributes/workspaceActions/${i}/action`, 'workspaceAction', a.id, a.action, false));
  (c.fileViewers ?? []).forEach((v, i) => {
    const base = `/contributes/fileViewers/${i}`;
    const ok = v.patterns.length > 0 && v.patterns.length <= MAX_FILE_VIEWER_PATTERNS && v.patterns.every((p) => p.length > 0 && enc.encode(p).length <= MAX_FILE_VIEWER_PATTERN_BYTES);
    if (!ok) invalid(`${base}/patterns`, 'fileViewer', v.id, 'patternsInvalid', `a file viewer needs 1–${MAX_FILE_VIEWER_PATTERNS} patterns of at most ${MAX_FILE_VIEWER_PATTERN_BYTES} bytes`);
    checkPanel(`${base}/panel`, v.panel, true, false);
  });
  (c.sidebarViews ?? []).forEach((v, i) => checkPanel(`/contributes/sidebarViews/${i}/panel`, v.panel, false, false));
  return out;
}

/**
 * The manifest's integer fields (`u32` in Codeg's types: the schema's
 * `"type": "integer"`), which serde refuses a float for, even a whole one
 * (`1.0`, `1e3`).
 */
function integerFields(m: ExtensionManifest): string[] {
  const c = contributesOf(m);
  return ['/format', '/api', ...(c.settings ? ['/contributes/settings/version'] : []), ...(c.hooks ?? []).map((_, i) => `/contributes/hooks/${i}/timeoutMs`)];
}

/**
 * The manifest in a package's files, checked against Codeg's manifest schema
 * and rules; null with the problems when it is not one. `floats` are the
 * numbers serde_json reads as floats (readSerdeJson), for a value read from
 * a file; a value built here has none.
 */
export function validateManifest(value: unknown, floats: ReadonlySet<string> = new Set()): { manifest: ExtensionManifest | null; problems: ExtensionProblem[] } {
  if (!isObject(value)) return { manifest: null, problems: [{ code: 'manifest_invalid', path: '', detail: 'the manifest is not a JSON object' }] };
  // what only a newer Codeg knows comes first: the author is told to wait for it, not to fix the rest
  const newer = newerCodeg(value, floats);
  if (newer.length) return { manifest: null, problems: newer };
  const read = withAliases(value);
  const result = schemaValidator().validate(read);
  if (!result.valid) return { manifest: null, problems: [result.errors.length ? schemaProblem(result.errors) : { code: 'manifest_invalid', path: '', detail: 'not a manifest' }] };
  const manifest = read as unknown as ExtensionManifest;
  const float = integerFields(manifest).find((at) => floats.has(at));
  if (float) return { manifest: null, problems: [{ code: 'manifest_invalid', path: float, detail: 'invalid type: floating point, expected u32' }] };
  const problems = manifestRules(manifest);
  return { manifest: problems.length ? null : manifest, problems };
}

/**
 * The size limits a checked manifest's package goes over, as Codeg checks
 * them installing it from here: the zip served for it (files.ts buildZip)
 * against packageBytes before it is downloaded (codeg-harness
 * sources/srn.rs download), then the unpacked bytes and the number of files
 * (unpack_limits), and each platform's runtime binary and each declarative
 * panel's spec by the paths the manifest names (validate_package).
 */
export function extensionLimitProblems(files: PackageFile[], manifest: ExtensionManifest, limits: ExtensionLimits): ExtensionProblem[] {
  const out: ExtensionProblem[] = [];
  const size = new Map(files.map((f) => [f.path, f.data.length]));
  const bytes = files.reduce((s, f) => s + f.data.length, 0);
  if (bytes > limits.packageBytes) out.push({ code: 'too_large', path: '', detail: `${bytes} bytes; the limit is ${limits.packageBytes}` });
  else {
    const zipped = archiveBytes(files, bytes, limits.packageBytes);
    if (zipped > limits.packageBytes) out.push({ code: 'too_large', path: '', detail: `its archive is ${zipped} bytes; the limit is ${limits.packageBytes}` });
  }
  if (files.length > limits.files) out.push({ code: 'too_many_files', path: '', detail: `${files.length} files; the limit is ${limits.files}` });
  for (const [platform, p] of Object.entries(manifest.runtime?.binary ?? {})) {
    const n = size.get(p);
    if (n !== undefined && n > limits.runtimeBytes) out.push({ code: 'runtime_too_large', path: `/runtime/binary/${platform}`, detail: `the ${platform} runtime is ${n} bytes; the limit is ${limits.runtimeBytes}` });
  }
  (contributesOf(manifest).panels ?? []).forEach((p, i) => {
    if (p.ui !== 'declarative' || !p.entry) return;
    const n = size.get(p.entry);
    if (n !== undefined && n > limits.panelSpecBytes) out.push({ code: 'panel_too_large', path: `/contributes/panels/${i}/entry`, detail: `panel ${JSON.stringify(p.id)}'s spec is ${n} bytes; the limit is ${limits.panelSpecBytes}` });
  });
  return out;
}

/**
 * The size of the zip a package is served as, when it may be over `limit`;
 * otherwise a bound below it. A zip is its files' bytes and a little more
 * (deflate keeps a block it cannot shrink as it is: 5 bytes per 64 KiB),
 * plus a local and a central header with the name per file (76 bytes and
 * twice the name) and 22 bytes at the end: only a package that bound puts
 * over the limit is zipped to measure it.
 */
function archiveBytes(files: PackageFile[], bytes: number, limit: number): number {
  const bound = bytes + Math.ceil(bytes / 1000) + files.reduce((n, f) => n + 2 * enc.encode(f.path).length + 128, 0) + 22;
  return bound <= limit ? bound : buildZip(files).length;
}

/**
 * Id prefixes (an id's publisher part) that belong to a publisher other than
 * the one of that name, set by the maintainers: `codeg.*` is Codeg's own
 * extensions, published from the spacering-net organization, and no one
 * else's, a GitHub account named codeg included.
 */
export const EXTENSION_ID_PREFIXES: ReadonlyMap<string, string> = new Map([['codeg', 'spacering-net']]);

/**
 * Whether the manifest's id may be this item's: its publisher part is the
 * item's publisher (`publisher.handle`), or a prefix EXTENSION_ID_PREFIXES
 * gives that publisher (a prefix there is no one else's), and the item, if
 * it is bound already (`bound`), is bound to this same id. Another item bound
 * to the id is the store's to find (items.extension_id is unique).
 */
export function extensionIdProblem(manifestId: string, publisher: PublisherRef, bound: string | null): ExtensionProblem | null {
  // an id's publisher has no dot, a domain's handle does: such a publisher cannot be bound to one yet (D75)
  if (publisher.kind === 'domain' || publisher.handle.includes('.')) {
    return { code: 'publisher_domain', path: '/id', detail: `extensions are published under a GitHub account's name for now; ${publisher.handle} is a domain` };
  }
  const own = manifestId.slice(0, manifestId.indexOf('.'));
  const owner = EXTENSION_ID_PREFIXES.get(own) ?? own;
  if (owner !== publisher.handle) {
    const whose = owner === own ? `names publisher ${own}` : `is in ${own}.*, which is ${owner}'s`;
    return { code: 'id_publisher', path: '/id', detail: `the id ${manifestId} ${whose}; the item is ${publisher.handle}'s` };
  }
  if (bound !== null && bound !== manifestId) return { code: 'id_changed', path: '/id', detail: `the item is ${bound}; an extension id never changes` };
  return null;
}

/** How many of each contribution the manifest declares (contributes.rs ContributionCounts; settings: fields). */
export function contributionCounts(manifest: ExtensionManifest): ExtensionContributions {
  const c = contributesOf(manifest);
  return {
    settings: c.settings?.fields?.length ?? 0,
    tools: c.tools?.length ?? 0,
    commands: c.commands?.length ?? 0,
    panels: c.panels?.length ?? 0,
    statusBar: c.statusBar?.length ?? 0,
    hooks: c.hooks?.length ?? 0,
    events: c.events?.length ?? 0,
    mcp: c.mcp?.length ?? 0,
    agents: c.agents?.length ?? 0,
    themes: c.themes?.length ?? 0,
    terminalThemes: c.terminalThemes?.length ?? 0,
    quickMessages: c.quickMessages?.length ?? 0,
    automationTemplates: c.automationTemplates?.length ?? 0,
    // the phase-two kinds, left out while they are 0 (so a phase-one manifest's counts read as they did)
    ...Object.fromEntries(MOUNT_KINDS.map(([key]) => [key, (c[key as keyof ContributesPart] as unknown[] | undefined)?.length ?? 0]).filter(([, n]) => n)),
  };
}

/** The files a manifest names that are not files of the package (validate.rs validate_package's file checks; Harness keeps no links). */
function referenceProblems(files: PackageFile[], m: ExtensionManifest): ExtensionProblem[] {
  const out: ExtensionProblem[] = [];
  const have = new Set(files.map((f) => f.path));
  // a directory is looked for only when a reference is missing (no list of every directory on every path)
  const isDir = (file: string) => files.some((f) => f.path.startsWith(`${file}/`));
  const need = (path: string, file: string | null | undefined) => {
    if (!file || have.has(file)) return;
    out.push(isDir(file) ? { code: 'not_a_file', path, detail: `${file} is a directory, not a file` } : { code: 'file_missing', path, detail: `${file} is not in the package` });
  };
  const c = contributesOf(m);
  need('/icon', iconFile(m.icon));
  need('/runtime/main', m.runtime?.main ?? null);
  for (const [k, p] of Object.entries(m.runtime?.binary ?? {})) need(`/runtime/binary/${k}`, p);
  (c.panels ?? []).forEach((p, i) => {
    need(`/contributes/panels/${i}/entry`, p.entry);
    need(`/contributes/panels/${i}/icon`, iconFile(p.icon));
    (p.actions ?? []).forEach((a, j) => need(`/contributes/panels/${i}/actions/${j}/icon`, iconFile(a.icon)));
  });
  (c.mcp ?? []).forEach((s, i) => need(`/contributes/mcp/${i}/command`, s.command === 'node' ? null : s.command));
  (c.agents ?? []).forEach((a, i) => {
    need(`/contributes/agents/${i}/icon`, iconFile(a.icon));
    const b = a.distribution.bundled;
    need(`/contributes/agents/${i}/distribution/bundled/node`, b?.node);
    for (const [k, p] of Object.entries(b?.binary ?? {})) need(`/contributes/agents/${i}/distribution/bundled/binary/${k}`, p);
  });
  (c.automationTemplates ?? []).forEach((t, i) => need(`/contributes/automationTemplates/${i}/icon`, iconFile(t.icon)));
  // (what a drawing holds is Codeg's to check, when the package is installed)
  (c.themes ?? []).forEach((t, i) => {
    for (const [name, p] of Object.entries(t.decor?.art ?? {})) need(`/contributes/themes/${i}/decor/art/${seg(name)}`, p);
  });
  // phase two: timeline item specs and mount point icons
  (c.timelineItems ?? []).forEach((t, i) => need(`/contributes/timelineItems/${i}/spec`, t.spec));
  for (const [key, list] of mountIcons(c)) list.forEach((x, i) => need(`/contributes/${key}/${i}/icon`, iconFile(x.icon)));
  return out;
}

/**
 * A package read whole: manifest, binding, limits, tree hash, grants and
 * fingerprint. `root` is the package's folder in the repository; `bound`,
 * the id the item is bound to, if it exists.
 */
export async function readExtension(root: string, files: PackageFile[], publisher: PublisherRef, bound: string | null, limits: ExtensionLimits): Promise<ExtensionRead> {
  const out: ExtensionRead = { descriptor: null, grants: null, grantsJson: null, contentSha256: null, consentSha256: null, problems: [] };
  try {
    out.contentSha256 = await codegTreeHash(files.map((f) => ({ type: 'file' as const, path: f.path, data: f.data, executable: f.executable })));
  } catch (err) {
    out.problems.push({ code: 'invalid_tree', detail: err instanceof TreeError ? `${err.code}: ${err.message}` : String(err) });
  }
  const file = files.find((f) => f.path === EXTENSION_MANIFEST);
  if (!file) {
    out.problems.push({ code: 'manifest_missing', path: EXTENSION_MANIFEST });
    return out;
  }
  // a UTF-8 byte order mark is skipped (asText's decoder does it), as Codeg does; then the JSON is read as Codeg's serde_json reads it
  const text = asText(file.data);
  let json: SerdeJson;
  try {
    if (text === null) throw new Error('not UTF-8 text');
    json = readSerdeJson(text);
  } catch (err) {
    out.problems.push({ code: 'manifest_unreadable', path: EXTENSION_MANIFEST, detail: String(err instanceof Error ? err.message : err).slice(0, 200) });
    return out;
  }
  const { manifest, problems } = validateManifest(json.value, json.floats);
  out.problems.push(...problems);
  if (!manifest) return out;
  const idProblem = extensionIdProblem(manifest.id, publisher, bound);
  if (idProblem) out.problems.push(idProblem);
  out.problems.push(...referenceProblems(files, manifest), ...extensionLimitProblems(files, manifest, limits));
  const grants = grantSetOf(manifest);
  out.descriptor = {
    id: manifest.id,
    version: manifest.version,
    format: manifest.format,
    api: manifest.api,
    codeg: manifest.codeg.trim(),
    title: manifest.title,
    description: manifest.description ?? null,
    contributes: contributionCounts(manifest),
    root,
  };
  out.grants = grants;
  out.grantsJson = canonicalJson(grants);
  if (out.contentSha256) out.consentSha256 = await consentSha256(grants, out.contentSha256);
  return out;
}

// ---------------------------------------------------------------------------
// tree hash, grants and fingerprint (Codeg's specifications, in tree_hash.rs and grants.rs)

/** A package Codeg calls invalid; `code` is tree_hash.rs TreeHashError's (caseCollision, symlinkEscapes, ...). */
export class TreeError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = 'TreeError';
  }
}

/**
 * Whether two segments may name the same item on some file system
 * (tree_hash.rs segments_may_alias): equal ignoring ASCII letter case, or
 * either has a character outside ASCII or a `~` (case folding, Unicode
 * normalization, Windows short names).
 */
const plainSegment = (s: string) => /^[\x00-\x7f]*$/.test(s) && !s.includes('~');
const asciiLower = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
const segmentsMayAlias = (a: string, b: string) => !plainSegment(a) || !plainSegment(b) || asciiLower(a) === asciiLower(b);

/** Whether `path` may name one of the package's links (tree_hash.rs PackageLinks::may_be_link, paths_may_alias): as many segments as a link, each pair may alias. */
function mayBeLink(path: string, links: string[][]): boolean {
  const segments = path.split('/');
  return links.some((link) => link.length === segments.length && link.every((s, i) => segmentsMayAlias(s, segments[i])));
}

/**
 * Where a link leads, from the root ('' is the root itself); null when it
 * leaves the package, has a segment that is not portable (even one a later
 * `..` removes), passes through another link under any spelling a file
 * system may take for it, or resolves to a path that is not portable
 * (tree_hash.rs resolve_link_target with PackageLinks::resolve).
 */
function resolveLink(linkPath: string, target: string, links: string[][]): string | null {
  if (target === '' || target.startsWith('/') || target.includes('\\') || target.includes(':') || target.includes('\0')) return null;
  const stack = linkPath.split('/').slice(0, -1);
  const parts = target.split('/');
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (!stack.length) return null;
      stack.pop();
      continue;
    }
    if (packagePathProblem(part) !== null) return null;
    stack.push(part);
    if (i < parts.length - 1 && mayBeLink(stack.join('/'), links)) return null;
  }
  const resolved = stack.join('/');
  return resolved === '' || packagePathProblem(resolved) === null ? resolved : null;
}

/** tree_hash.rs's consistency rules: portable paths, no repeats (also when lowercased), nothing below a file or a link, links inside. */
function checkEntries(entries: Exclude<TreeEntry, { type: 'dir' }>[]): void {
  const kinds = new Map<string, 'file' | 'symlink' | 'dir'>();
  const spellings = new Map<string, string>();
  const note = (path: string) => {
    const folded = path.toLowerCase();
    const seen = spellings.get(folded);
    if (seen !== undefined && seen !== path) throw new TreeError('caseCollision', `${JSON.stringify(seen)} and ${JSON.stringify(path)}`);
    spellings.set(folded, path);
  };
  for (const e of entries) {
    const why = packagePathProblem(e.path);
    if (why) throw new TreeError('nonPortablePath', `${JSON.stringify(e.path)}: ${why}`);
    const segments = e.path.split('/');
    let prefix = '';
    for (const s of segments.slice(0, -1)) {
      prefix = prefix === '' ? s : `${prefix}/${s}`;
      const kind = kinds.get(prefix);
      if (kind === 'file' || kind === 'symlink') throw new TreeError('pathConflict', prefix);
      if (kind === undefined) {
        kinds.set(prefix, 'dir');
        note(prefix);
      }
    }
    const kind = kinds.get(e.path);
    if (kind === 'dir') throw new TreeError('pathConflict', e.path);
    if (kind !== undefined) throw new TreeError('duplicatePath', e.path);
    kinds.set(e.path, e.type);
    note(e.path);
  }
  // (Codeg also refuses a package whose links take over a million steps to check, symlinksTooComplex: Harness keeps no links)
  const links = [...kinds].filter(([, k]) => k === 'symlink').map(([p]) => p.split('/'));
  for (const e of entries) if (e.type === 'symlink' && resolveLink(e.path, e.target, links) === null) throw new TreeError('symlinkEscapes', e.path);
}

/**
 * contentSha256 (codeg-tree-v1): entries sorted by path in UTF-16 code unit
 * order, one line each (`<x|-> <sha256> <path>` for a file, `l <sha256 of the
 * target> <path>` for a link), joined with '\n', SHA-256 in lowercase hex.
 * For files only, the same as files.ts's treeHash. Throws for a package
 * Codeg calls invalid (repeated or case-folded paths, a link out of the
 * package, an entry below a file).
 */
export async function codegTreeHash(entries: TreeEntry[]): Promise<string> {
  const hashed = entries.filter((e): e is Exclude<TreeEntry, { type: 'dir' }> => e.type !== 'dir');
  checkEntries(hashed);
  const lines: string[] = [];
  for (const e of [...hashed].sort((a, b) => byCodeUnits(a.path, b.path))) {
    lines.push(e.type === 'file' ? `${e.executable ? 'x' : '-'} ${await sha256(e.data)} ${e.path}` : `l ${await sha256(e.target)} ${e.path}`);
  }
  return sha256(lines.join('\n'));
}

/** sets `key` unless `value` is absent or empty (grants.py put) */
function put(target: Record<string, unknown>, key: string, value: unknown): void {
  if (value === undefined || value === null) return;
  if (Array.isArray(value) ? !value.length : isObject(value) && !Object.keys(value).length) return;
  target[key] = value;
}

const envKeys = (env: Record<string, string> | undefined) => sortedUnique(Object.keys(env ?? {}));

function distributionGrant(d: DistributionPart): Record<string, unknown> {
  const pinned = (kind: 'npx' | 'uvx', spec: PackagePart) => {
    const g: Record<string, unknown> = { kind, package: spec.package };
    put(g, 'args', [...(spec.args ?? [])]);
    put(g, 'envKeys', envKeys(spec.env));
    if (spec.cmd) g.cmd = spec.cmd;
    return g;
  };
  if (d.npx) return pinned('npx', d.npx);
  if (d.uvx) return pinned('uvx', d.uvx);
  if (d.binary) {
    const platforms: Record<string, unknown> = {};
    for (const [platform, a] of Object.entries(d.binary)) {
      const item: Record<string, unknown> = { archive: a.archive ?? a.url, sha256: a.sha256, cmd: a.cmd };
      put(item, 'args', [...(a.args ?? [])]);
      put(item, 'envKeys', envKeys(a.env));
      platforms[platform] = item;
    }
    return { kind: 'binary', platforms };
  }
  const b = d.bundled ?? {};
  const g: Record<string, unknown> = { kind: 'bundled' };
  put(g, 'node', b.node);
  put(g, 'binary', { ...(b.binary ?? {}) });
  put(g, 'args', [...(b.args ?? [])]);
  put(g, 'envKeys', envKeys(b.env));
  return g;
}

/** The ways it runs code (manifest/mod.rs execution_surfaces), sorted. */
function executionSurfaces(m: ExtensionManifest): string[] {
  const c = contributesOf(m);
  const out: string[] = [];
  if (m.runtime !== undefined && m.runtime !== null) out.push('runtime');
  if ((c.panels ?? []).some((p) => p.ui === 'frame')) out.push('frameUi');
  if (c.mcp?.length) out.push('mcp');
  if (c.agents?.length) out.push('agents');
  if (c.tools?.length) out.push('tools');
  return sortedUnique(out);
}

/** The grant set of a checked manifest (grants.rs GrantSet::from_manifest): sorted, each list left out when empty. */
export function grantSetOf(manifest: ExtensionManifest): ExtensionGrants {
  const c = contributesOf(manifest);
  const g: Record<string, unknown> = { format: GRANTS_FORMAT };
  put(g, 'capabilities', sortedUnique(manifest.capabilities ?? []));
  put(g, 'hooks', sortedUnique((c.hooks ?? []).map((h) => h.event)));
  put(g, 'events', sortedUnique(c.events ?? []));
  put(g, 'execution', executionSurfaces(manifest));
  const byId = <T extends { id: string }>(xs: T[]) => [...xs].sort((a, b) => byCodeUnits(a.id, b.id));
  const mcp = (c.mcp ?? []).map((s) => {
    const m: Record<string, unknown> & { id: string } = { id: s.id, command: s.command };
    put(m, 'args', [...(s.args ?? [])]);
    put(m, 'envKeys', envKeys(s.env));
    m.agents = s.agents === undefined || s.agents === 'all' ? 'all' : sortedUnique(s.agents);
    return m;
  });
  put(g, 'mcp', byId(mcp));
  put(g, 'agents', byId((c.agents ?? []).map((a) => ({ id: a.id, distribution: distributionGrant(a.distribution) }))));
  const tools = (c.tools ?? []).map((t) => {
    const tool: Record<string, unknown> & { id: string } = { id: t.id, description: t.description, input: t.input };
    // Codeg reads an output of null as none
    if (t.output !== undefined && t.output !== null) tool.output = t.output;
    return tool;
  });
  put(g, 'tools', byId(tools));
  return g as unknown as ExtensionGrants;
}

/** The exact value of a finite double, as `num / den` (BigInt). */
function exactValue(x: number): { num: bigint; den: bigint } {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, x);
  const bits = view.getBigUint64(0);
  const biased = Number((bits >> 52n) & 0x7ffn);
  const mantissa = biased ? (bits & 0xfffffffffffffn) | 0x10000000000000n : bits & 0xfffffffffffffn;
  const exp = (biased || 1) - 1075;
  return exp >= 0 ? { num: mantissa << BigInt(exp), den: 1n } : { num: mantissa, den: 1n << BigInt(-exp) };
}

/**
 * A finite double as grants.rs es_number writes it: ECMAScript's layout
 * (Number.prototype.toString) of the shortest digits that read back as the
 * same double, as Rust's `{:e}` gives them. The digits are JavaScript's
 * but where two shortest digit strings are equally near the double
 * (1234567890123456.25: …6.2 and …6.3): JavaScript takes the even one, Rust
 * the one further from zero. -0 is 0.
 */
export function esNumber(value: number): string {
  if (value === 0) return '0';
  const sign = value < 0 ? '-' : '';
  const x = Math.abs(value);
  const [mantissa, exponentText] = x.toExponential().split('e');
  let digits = BigInt(mantissa.replace('.', ''));
  // the value is digits × 10^scale
  let scale = Number(exponentText) - (mantissa.replace('.', '').length - 1);
  const { num, den } = exactValue(x);
  // |digits × 10^scale − x|, as a fraction over den × 10^max(0, -scale)
  const distance = (d: bigint) => {
    const decimal = scale >= 0 ? d * 10n ** BigInt(scale) * den : d * den;
    const exact = scale >= 0 ? num : num * 10n ** BigInt(-scale);
    return decimal > exact ? decimal - exact : exact - decimal;
  };
  const up = digits + 1n;
  if (distance(up) === distance(digits) && Number(`${up}e${scale}`) === x) digits = up;
  let text = digits.toString();
  // a carry may leave trailing zeros (…99 + 1): they are not digits
  const trimmed = text.replace(/0+$/, '');
  scale += text.length - trimmed.length;
  text = trimmed;
  const k = text.length;
  const n = scale + k;
  let body: string;
  if (k <= n && n <= 21) body = text + '0'.repeat(n - k);
  else if (0 < n && n <= 21) body = `${text.slice(0, n)}.${text.slice(n)}`;
  else if (-6 < n && n <= 0) body = `0.${'0'.repeat(-n)}${text}`;
  else {
    const e = n - 1;
    const exponent = e >= 0 ? `+${e}` : `${e}`;
    body = k === 1 ? `${text}e${exponent}` : `${text[0]}.${text.slice(1)}e${exponent}`;
  }
  return sign + body;
}

/** JSON as grants.rs canonical_json writes it (RFC 8785): object keys in UTF-16 code unit order, no spaces. */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('not JSON: a number that is not finite');
    return esNumber(value);
  }
  // JSON.stringify escapes exactly `"`, `\`, \b \f \n \r \t and the other controls as \u00xx
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  if (typeof value === 'object') {
    const members = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => byCodeUnits(a, b));
    return `{${members.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  throw new Error(`not JSON: ${typeof value}`);
}

/** A code extension's grants: any execution surface. */
export function isCodeExtension(grants: ExtensionGrants): boolean {
  return (grants.execution?.length ?? 0) > 0;
}

/** consentSha256 = SHA-256(canonical grants ‖ contentSha256) for a code extension, SHA-256(canonical grants) for a declarative one; lowercase hex. */
export async function consentSha256(grants: ExtensionGrants, contentSha256: string): Promise<string> {
  return sha256(canonicalJson(grants) + (isCodeExtension(grants) ? contentSha256 : ''));
}

/** What the install dialog calls out (grants.rs GrantSet::high_impact), in that order. */
export function highImpactOf(grants: ExtensionGrants): ExtensionHighImpact[] {
  const hooks = grants.hooks ?? [];
  const out: ExtensionHighImpact[] = [];
  if (isCodeExtension(grants)) out.push('runsCode');
  if (hooks.includes('permission.request') || (grants.capabilities ?? []).includes('permissions:respond')) out.push('answersPermissions');
  if (hooks.includes('prompt.before')) out.push('rewritesPrompts');
  if (grants.tools?.length || grants.mcp?.length) out.push('addsAgentTools');
  return out;
}

/** How an agent is started, in a line. */
function launchLine(d: NonNullable<ExtensionGrants['agents']>[number]['distribution']): string {
  if (d.kind === 'npx' || d.kind === 'uvx') return [d.kind, d.package, ...(d.args ?? [])].join(' ');
  if (d.kind === 'binary') return `binary · ${Object.keys(d.platforms).sort(byCodeUnits).join(', ')}`;
  return d.node ? ['node', d.node, ...(d.args ?? [])].join(' ') : `bundled · ${Object.keys(d.binary ?? {}).sort(byCodeUnits).join(', ')}`;
}

/** The grants as lines for people, for the detail page and the permissions (Permissions.runsCode, .hooks, .code). */
export function extensionPermissionLines(grants: ExtensionGrants): { grants: string[]; runsCode: string[]; hooks: string[]; code: string[] } {
  const mcp = (grants.mcp ?? []).map((s) => `MCP · ${s.id} · ${[s.command, ...(s.args ?? [])].join(' ')}`);
  const agents = (grants.agents ?? []).map((a) => `agent · ${a.id} · ${launchLine(a.distribution)}`);
  const tools = (grants.tools ?? []).map((t) => `tool · ${t.id}`);
  const hooks = (grants.hooks ?? []).map((h) => `codeg · ${h}`);
  return {
    grants: [...(grants.capabilities ?? []), ...(grants.hooks ?? []).map((h) => `hook · ${h}`), ...(grants.events ?? []).map((e) => `event · ${e}`), ...mcp, ...agents, ...tools],
    runsCode: [...(grants.execution ?? [])],
    hooks,
    code: [...mcp, ...agents, ...tools],
  };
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
  /** files normalizeExtensionPackage left out on purpose, for the version's checks */
  dropped?: { path: string; reason: string }[];
}

/** Text by Codeg locale as Harness's two languages: English, and Chinese from zh-CN (or another zh). */
function localized(text: Record<string, string> | null | undefined): Localized {
  if (!text) return {};
  const en = text.en ?? text['en-US'];
  const zhKey = Object.keys(text).find((k) => /^zh([-_]|$)/i.test(k) && /cn|hans|^zh$/i.test(k)) ?? Object.keys(text).find((k) => /^zh([-_]|$)/i.test(k));
  const zh = zhKey ? text[zhKey] : undefined;
  return { ...(en?.trim() ? { en: en.trim() } : {}), ...(zh?.trim() ? { zh: zh.trim() } : {}) };
}

/**
 * An extension's version, to be saved: the whole folder as one package,
 * always hosted (null when its license does not let us hand out copies, or a
 * credential was found in it: it is then not imported at all). The version's
 * contentSha256 is the read's; its metadata keeps the descriptor under
 * `extension`, and `extension` carries what goes into the columns.
 */
export async function extensionInput(repo: Repo, sha: string, committedAt: string, read: ExtensionRead, files: PackageFile[], ctx: ExtensionContext): Promise<VersionInput | null> {
  const d = read.descriptor;
  if (!d || !read.grants || !read.grantsJson || !read.contentSha256 || !read.consentSha256 || read.problems.length) return null;
  // its own license file, when it has one, decides: one we cannot name keeps it out, whatever the repository's is
  const own = files.filter((f) => /^LICEN[CS]E(\.(md|txt))?$/i.test(f.path));
  const license = own.length ? (own.map((f) => licenseFromText(asText(f.data) ?? '')).find(Boolean) ?? null) : ctx.repoLicense;
  if (!license || !REDISTRIBUTABLE.has(license)) return null;
  // a package with an author's credentials in it is not kept here at all
  const secrets = files.flatMap((f) => {
    const text = asText(f.data);
    return text === null ? [] : scanSecrets(f.path, text);
  });
  if (secrets.length) return null;
  const findings = [...scanStructure(files), ...applyRules(ctx.rules, files)];
  const title = localized(d.title);
  const summary = localized(d.description);
  const name = toName(d.id.slice(d.id.indexOf('.') + 1), 'extension');
  const readmeFile = files.find((f) => /^README\.(md|markdown)$/i.test(f.path));
  const readme = readmeFile ? asText(readmeFile.data) : null;
  const lines = extensionPermissionLines(read.grants);
  const base = skillPermissions(files, undefined);
  const runtime = read.grants.execution?.includes('runtime') ? runtimeOf(files) : 'none';
  const checks: Checks = {
    format: { errors: [], warnings: [], dropped: ctx.dropped ?? [] },
    secrets,
    findings,
    rules: ctx.hash,
    quality: { reasons: [], score: descriptionQuality(summary.en ?? summary.zh ?? '') },
    review: 'off',
    checkedAt: new Date().toISOString(),
  };
  return {
    sourceKey: ctx.key,
    source: 'github',
    publisher: ctx.publisher,
    name,
    altNames: [`${name.slice(0, 54).replace(/-+$/, '')}-extension`],
    kind: 'extension',
    listing: listingOf(title, summary, autoTags(ctx.tags, { name, title: title.en ?? title.zh, summary: summary.en ?? summary.zh })),
    repositoryUrl: repo.html_url,
    websiteUrl: null,
    license,
    runtime,
    dedupeKey: null,
    owns: true,
    version: d.version,
    contentSha256: read.contentSha256,
    sourceCommit: sha,
    sourceUrl: d.root ? `${repo.html_url}/tree/${sha}/${d.root}` : `${repo.html_url}/tree/${sha}`,
    files,
    hosted: true,
    metadata: { extension: d, repository: repo.full_name, path: d.root },
    permissions: {
      declared: {},
      detected: { ...base.detected, runsCode: sortedUnique([...base.detected.runsCode, ...lines.runsCode]), hooks: lines.hooks, code: lines.code },
    },
    checks,
    packages: [],
    readme,
    excerpt: readme ? excerpt(readme) : null,
    versionAt: committedAt,
    risk: riskOf(findings),
    repoStars: repo.stargazers_count,
    extension: { id: d.id, grants: read.grantsJson, consentSha256: read.consentSha256 },
  };
}

/** The runtime filter value of an extension with a process: 'node' for a Node.js entry, 'native' for binaries. */
function runtimeOf(files: PackageFile[]): string {
  const file = files.find((f) => f.path === EXTENSION_MANIFEST);
  try {
    const m = JSON.parse((file ? asText(file.data) : null)?.replace(/^\uFEFF/, '') ?? '{}') as ExtensionManifest;
    return m.runtime?.binary ? 'native' : 'node';
  } catch {
    return 'node';
  }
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
  const d = (JSON.parse(v.metadata ?? '{}') as { extension?: ExtensionDescriptor }).extension;
  // an extension version always has both (0009's CHECKs); without them nothing would match what Codeg computes
  const grants = (v.grants ? JSON.parse(v.grants) : { format: GRANTS_FORMAT }) as ExtensionGrants;
  return {
    id: d?.id ?? '',
    version: d?.version ?? '',
    format: d?.format ?? 0,
    api: d?.api ?? 0,
    codeg: d?.codeg ?? '',
    contentSha256: v.content_sha256,
    grants,
    consentSha256: v.consent_sha256 ?? '',
    contributes: d?.contributes ?? contributionCounts({ format: 0, id: '', version: '', codeg: '', api: 0, title: {} }), // (none: an extension version always has its descriptor)
    size: { bytes: v.files_size, files: v.file_count },
  };
}

/**
 * The revisions of an extension that may be installed: a code extension's
 * once its tree hash is in exec_approvals, a declarative one's always (as
 * catalog.ts's wholeOf does for plugins). Staged versions are not counted.
 */
export async function extensionApprovals(db: D1Database, itemId: string): Promise<Set<number>> {
  const { results } = await db
    .prepare(
      `SELECT v.revision, v.grants IS NULL AS ungranted, json_array_length(v.grants, '$.execution') AS execution, a.content_sha256 IS NOT NULL AS approved
         FROM item_versions v LEFT JOIN exec_approvals a ON a.content_sha256 = v.content_sha256
        WHERE v.item_id = ?1 AND v.status != 'staged'`,
    )
    .bind(itemId)
    .all<{ revision: number; ungranted: number; execution: number | null; approved: number }>();
  return new Set(results.filter((r) => !r.ungranted && (!!r.approved || !r.execution)).map((r) => r.revision));
}

/** VersionState.extension for a revision: its fingerprint and whether it may be installed. Part of stateSha256. */
export async function extensionStateOf(db: D1Database, itemId: string, v: ExtensionVersionRow): Promise<ExtensionState> {
  const approved = await extensionApprovals(db, itemId);
  return { consentSha256: v.consent_sha256 ?? '', approved: approved.has(v.revision) };
}

/** /config's `extensions`: the limits (limits.ts SERVED_EXTENSION_LIMITS, what the import holds packages to) while extensions are on, undefined while they are off. */
export function extensionsConfig(env: Env): ExtensionsConfig | undefined {
  if (env.HARNESS_EXTENSIONS !== 'on') return undefined;
  // minCodeg: told once the first Codeg with extensions is out
  return { limits: { ...SERVED_EXTENSION_LIMITS } };
}

/** What an extension's page shows, from its install info. */
export async function extensionPage(db: D1Database, itemId: string, info: ExtensionInfo, revision: number): Promise<ExtensionPage> {
  const approved = await extensionApprovals(db, itemId);
  return {
    info,
    approved: approved.has(revision),
    runsCode: isCodeExtension(info.grants),
    highImpact: highImpactOf(info.grants),
    grantLines: extensionPermissionLines(info.grants).grants,
  };
}
