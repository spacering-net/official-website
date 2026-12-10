import { z } from '@hono/zod-openapi';

/**
 * The shapes of Harness API responses, as Zod schemas: the single definition
 * the API validates against, the OpenAPI document is generated from
 * (/api/harness/v1/openapi.json, which Codeg generates its client types
 * from), and catalog.ts takes its types from. Field names are camelCase, like
 * server.json's.
 */

export const Kind = z
  .enum(['skill', 'mcp', 'prompt', 'assistant', 'connector', 'plugin', 'extension'])
  .openapi('Kind', { description: 'More kinds may come: treat one you do not know as something you cannot install.' });
export const Risk = z.enum(['low', 'medium', 'high']).openapi('Risk');
export const Localized = z
  .object({ en: z.string().optional(), zh: z.string().optional() })
  .openapi('Localized', { description: 'Display text per language. Either may be missing: show the other.' });

export const Publisher = z
  .object({
    handle: z.string().openapi({ example: 'anthropics' }),
    name: z.string(),
    kind: z.enum(['github', 'domain', 'user']),
    verified: z.boolean(),
    unclaimed: z.boolean().openapi({ description: 'Imported under this account; its owner has not signed in to claim it yet.' }),
    avatar: z
      .string()
      .nullable()
      .openapi({ example: '/api/avatars/0199b5e2-6c4f-7d1a-9f2e-3c8a1b5d7e90/4f1c2a9e8b7d6c5a.png', description: "The publisher's picture, kept on this site: a GitHub account's avatar or a domain's icon. Null if it has none." }),
  })
  .openapi('Publisher');

export const PromptCard = z
  .object({
    excerpt: z.string().openapi({ description: 'The start of the prompt, on one line.' }),
    cover: z.string().nullable().openapi({ description: 'A picture of what it makes, kept on this site; null if there is none.' }),
    motion: z.string().nullable().openapi({ description: 'The same, moving (an animated WebP); null if there is none.' }),
    model: z.string().nullable().openapi({ example: 'claude-opus-5-5', description: 'The model it was written for.' }),
    by: z.string().nullable().openapi({ description: 'Who shared it first (a handle where it was shared, without @).' }),
    results: z.number().int().openapi({ description: 'How many results made with it its source lists.' }),
    partial: z.boolean().openapi({ description: 'Its author shared only part of it.' }),
  })
  .openapi('PromptCard');

export const Access = z
  .object({
    read: z.boolean().openapi({ description: 'It may read files (Read, Grep, Glob).' }),
    edit: z.boolean().openapi({ description: 'It may change files (Write, Edit).' }),
    run: z.boolean().openapi({ description: 'It may run commands (Bash).' }),
    web: z.boolean().openapi({ description: 'It may reach the web (WebFetch, WebSearch).' }),
    all: z.boolean().openapi({ description: 'Its tools are not limited: every tool the agent has, MCP tools included.' }),
  })
  .openapi('Access', { description: "What an assistant may touch, by its definition's tools." });

export const AssistantCard = z
  .object({
    role: z.string().openapi({ description: 'What it does: its description without examples, cut to what a card shows.' }),
    model: z.string().nullable().openapi({ example: 'sonnet', description: 'As its definition gives it: an alias (sonnet, opus, haiku, fable, inherit) or a model id.' }),
    tools: z.array(z.string()).nullable().openapi({ description: 'The tools it lists; null when it lists none (not limited).' }),
    access: Access,
    color: z.string().nullable().openapi({ example: 'blue', description: "One of Claude Code's eight colours for subagents, the nearest to the one it names; null for none." }),
    skills: z.number().int().openapi({ description: 'How many skills it has loaded when it starts.' }),
    mcpServers: z.number().int().openapi({ description: 'How many MCP servers it names.' }),
    plugin: z.string().nullable().openapi({ description: 'The plugin of its repository it comes in.' }),
    alsoIn: z.array(z.string()).openapi({ description: 'Other plugins of its repository that carry the same assistant (listed as copies).' }),
  })
  .openapi('AssistantCard');

export const PluginCard = z
  .object({
    skills: z.number().int(),
    assistants: z.number().int(),
    hosts: z.array(z.string()).openapi({ description: 'The hosts it has a manifest for.' }),
    autorun: z.boolean().openapi({ description: 'Something in it runs on its own once installed whole (hooks, code, MCP servers).' }),
    has: z.string().nullable().openapi({ description: 'In a search: the member whose name the query matched; null otherwise.' }),
  })
  .openapi('PluginCard');

export const ItemSummary = z
  .object({
    id: z.string().openapi({ description: 'Stable id (UUIDv7); survives renames.' }),
    ref: z.string().openapi({ example: 'anthropics/pdf', description: 'publisher/name: the address.' }),
    name: z.string(),
    kind: Kind,
    status: z.enum(['public', 'listed']).openapi({ description: 'listed: reachable by address or exact name, not browsed or recommended.' }),
    title: Localized,
    summary: Localized,
    publisher: Publisher,
    tags: z.array(z.string()),
    runtime: z.string().openapi({ example: 'python' }),
    risk: Risk,
    reviewed: z.boolean().openapi({ description: 'A person has reviewed it.' }),
    featured: z.boolean(),
    source: z.enum(['registry', 'github', 'upload', 'form']),
    repoStars: z.number().int().nullable(),
    stars: z.number().int(),
    installs: z.number().int(),
    latest: z.object({ revision: z.number().int(), version: z.string().nullable(), publishedAt: z.string() }),
    prompt: PromptCard.optional().openapi({ description: 'Prompts only: what their cards show.' }),
    assistant: AssistantCard.optional().openapi({ description: 'Assistants only: what their cards show.' }),
    plugin: PluginCard.optional().openapi({ description: 'Plugins only: what their cards show.' }),
  })
  .openapi('ItemSummary');

export const ItemList = z
  .object({
    items: z.array(ItemSummary),
    next: z.string().nullable().openapi({ description: 'Pass back as `cursor` for the next page; null on the last.' }),
    approxTotal: z.number().int().nullable(),
  })
  .openapi('ItemList');

export const Permissions = z
  .object({
    runsCode: z.array(z.string()),
    installs: z.array(z.string()),
    installScripts: z.array(z.string()),
    network: z.array(z.string()),
    secrets: z.array(z.string()),
    paths: z.array(z.string()),
    tools: z.array(z.string()).openapi({ description: "Agent tools it asks for; an assistant that lists none may use all of them, given as ['*']." }),
    hooks: z.array(z.string()).optional().openapi({ description: "Plugins: the hooks it brings, as 'host · event · command'." }),
    code: z.array(z.string()).optional().openapi({ description: 'Plugins: files a host loads and runs with the agent (code plugins, extensions, bin/).' }),
  })
  .openapi('Permissions');

export const PinnedPackage = z
  .object({
    registryType: z.string().openapi({ example: 'npm' }),
    identifier: z.string(),
    version: z.string().nullable(),
    verified: z.enum(['ok', 'missing', 'unchecked', 'pending']),
    integrity: z.string().optional().openapi({ description: "npm: the tarball's integrity (sha512-…)." }),
    files: z.array(z.object({ name: z.string(), sha256: z.string(), kind: z.enum(['wheel', 'sdist']) })).optional(),
    hasInstallScript: z.boolean().optional(),
    fileSha256: z.string().optional(),
  })
  .openapi('PinnedPackage');

export const Advisory = z
  .object({
    id: z.string(),
    severity: Risk,
    action: z.enum(['notify', 'disable', 'remove']).openapi({ description: 'What clients do with installed copies.' }),
    revisions: z.array(z.number().int()).openapi({ description: 'The versions it applies to; empty for all.' }),
    summary: Localized,
    publishedAt: z.string(),
  })
  .openapi('Advisory', { description: 'What a maintainer tells the clients that installed an item: a security problem, a takedown. Read the ones that name the installed revision (or none).' });

export const Showcase = z
  .object({
    by: z.object({ name: z.string(), url: z.string().nullable() }).nullable().openapi({ description: 'Who made and shared it.' }),
    link: z.string().nullable().openapi({ description: 'The original post.' }),
    cover: z.string().nullable().openapi({ description: 'A picture of it, kept on this site.' }),
    motion: z.string().nullable().openapi({ description: 'The same, moving.' }),
    category: z.string().nullable(),
    categoryName: Localized.optional(),
    labels: z.array(z.string()),
    at: z.string().nullable().openapi({ description: 'When it was posted, or collected.' }),
  })
  .openapi('Showcase', { description: 'A result made with a prompt.' });

export const PromptInfo = z
  .object({
    text: z.string().openapi({ description: 'The prompt, as it is to be used.' }),
    model: z.string().nullable(),
    argumentHint: z.string().nullable().openapi({ description: 'What to add to it, as Claude Code commands give `argument-hint`.' }),
    partial: z.boolean(),
    rights: z.enum(['creators', 'license']).openapi({ description: "creators: it belongs to whoever shared it (credit them, see `showcases`); license: the item's license covers it." }),
    lang: z.string().nullable().openapi({ example: 'en' }),
    showcases: z.array(Showcase).openapi({ description: 'Results made with it, the first first.' }),
  })
  .openapi('PromptInfo');

export const AssistantExample = z
  .object({
    context: z.string().nullable(),
    user: z.string().openapi({ description: 'What the user says.' }),
    assistant: z.string().nullable().openapi({ description: 'How the main session answers, handing the work over.' }),
    commentary: z.string().nullable().openapi({ description: 'Why it is handed over.' }),
  })
  .openapi('AssistantExample', { description: "An example from its definition's description, written for the agent that decides when to hand it work." });

export const AssistantInfo = z
  .object({
    name: z.string().openapi({ description: 'As its definition gives it: what it is called once installed (it may differ from the address).' }),
    file: z.string().openapi({ example: 'code-reviewer.md', description: 'The definition, the one file of the package.' }),
    description: z.string().openapi({ description: 'When to hand it work, without the examples written into it.' }),
    model: z.string().nullable(),
    tools: z.array(z.string()).nullable().openapi({ description: 'null: not limited.' }),
    disallowedTools: z.array(z.string()),
    access: Access,
    color: z.string().nullable(),
    skills: z
      .array(z.object({ name: z.string(), ref: z.string().nullable().openapi({ description: "The skill's address in Harness (same publisher), if it has one." }) }))
      .openapi({ description: 'Skills it has loaded when it starts: install them with it.' }),
    mcpServers: z.array(z.string()).openapi({ description: 'MCP servers it may use, by the names the user has them under.' }),
    mcpLaunches: z.array(z.string()).openapi({ description: 'MCP servers it defines itself with a command to launch.' }),
    permissionMode: z.string().nullable(),
    hooks: z.boolean().openapi({ description: 'It brings hooks, which run commands.' }),
    starters: z.array(z.string()).openapi({ description: 'Things to say to it.' }),
    examples: z.array(AssistantExample),
    vibe: z.string().nullable().openapi({ description: 'A line about itself, for people.' }),
    emoji: z.string().nullable(),
    settings: z.record(z.string(), z.unknown()).openapi({ description: 'The rest of its frontmatter, as written (effort, maxTurns, initialPrompt, ...).' }),
    plugin: z.string().nullable(),
    alsoIn: z.array(z.string()),
  })
  .openapi('AssistantInfo');

export const PluginComponent = z
  .object({
    kind: z.enum(['skill', 'assistant']),
    name: z.string(),
    path: z.string().openapi({ description: "Its folder (a skill) or file (an assistant), from the plugin's root." }),
    summary: z.string().nullable(),
    treeSha256: z.string().openapi({ description: "Its files' tree hash: two revisions' tell which members changed." }),
  })
  .openapi('PluginComponent');

export const PluginHost = z
  .object({
    host: z.string().openapi({ example: 'claude', description: 'claude, codex, cursor, gemini, copilot, opencode, pi, kimi, antigravity, devin, hermes, muse or agent-plugins; more may come.' }),
    manifest: z.string().openapi({ description: "Its manifest, from the plugin's root; empty when the marketplace's entry is all there is of it." }),
    skills: z.number().int(),
    agents: z.number().int(),
    commands: z.number().int(),
    hooks: z.number().int(),
    mcp: z.number().int(),
    code: z.number().int(),
  })
  .openapi('PluginHost');

export const AutorunPart = z
  .object({
    host: z.string(),
    type: z.enum(['hook', 'code', 'mcp', 'lsp', 'monitor', 'bin']),
    path: z.string().openapi({ description: 'The file that declares it, or is it.' }),
    event: z.string().optional(),
    name: z.string().optional(),
    command: z.string().optional(),
  })
  .openapi('AutorunPart', { description: 'Something that runs once the plugin is installed, without the user or the agent calling it.' });

export const PluginInfo = z
  .object({
    name: z.string().openapi({ description: "As its manifests name it: what hosts call it once installed." }),
    hosts: z.array(PluginHost).openapi({ description: 'The hosts it has a manifest for, and what each gets. Others take its skills only.' }),
    unknownManifests: z.array(z.string()),
    components: z.array(PluginComponent).openapi({ description: 'Its skills and assistants. They are installed with it, never one by one.' }),
    autorun: z.array(AutorunPart),
    autorunFiles: z.array(z.string()).openapi({ description: 'What runs on its own, with the manifests and the files its commands name.' }),
    mcpUnpinned: z.array(z.string()).openapi({ description: 'MCP servers it brings that are not pinned to an exact version: while there are any, it is not installed whole.' }),
    execSha256: z.string().openapi({ description: 'Changes when anything but its Markdown, plain text and pictures does: ask the user again before updating.' }),
    approved: z.boolean().openapi({ description: 'This revision is installed whole (hooks and all) on the strength of a person having looked at it.' }),
    full: z
      .object({ revision: z.number().int(), version: z.string().nullable() })
      .nullable()
      .openapi({ description: 'The revision to install whole: the latest that may be. Null: none may; install its skills only.' }),
    notFull: z
      .enum(['pending_review', 'mcp_unpinned'])
      .nullable()
      .openapi({ description: 'Why the latest revision is not the one to install whole: it waits for review, or an MCP server it brings is not pinned.' }),
  })
  .openapi('PluginInfo');

// ---------------------------------------------------------------------------
// Codeg extensions (kind 'extension'). The shapes are Codeg's own
// (codeg-extension, src/install/srn.rs and src/grants.rs): field for field the
// same names, so Codeg reads them with its own types. Unlike the rest of this
// API, an extension's display text is keyed by Codeg's locales ('en',
// 'zh-CN', ...), as its manifest writes it.

export const ExtensionText = z
  .record(z.string(), z.string())
  .openapi('ExtensionText', { description: "Text per Codeg locale ('en', 'zh-CN', ...), as the manifest writes it. Missing the reader's: take 'en', then the first." });

export const ExtensionMcpGrant = z
  .object({
    id: z.string(),
    command: z.string().openapi({ description: '`node`, or a file of the package.' }),
    args: z.array(z.string()).optional().openapi({ description: 'As written; left out when empty.' }),
    envKeys: z.array(z.string()).optional().openapi({ description: 'The names of the environment variables it is given (never their values), sorted; left out when empty.' }),
    agents: z.union([z.literal('all'), z.array(z.string())]).openapi({ description: "'all', or the agents (by Codeg's wire ids) that get it, sorted." }),
  })
  .openapi('ExtensionMcpGrant', { description: 'An MCP server the extension declares, as the user agrees to it.' });

const envKeys = z.array(z.string()).optional().openapi({ description: 'Environment variable names, sorted; left out when empty.' });
const args = z.array(z.string()).optional().openapi({ description: 'Arguments; left out when empty.' });

export const ExtensionBinaryGrant = z
  .object({
    archive: z.string().openapi({ description: 'Where it is downloaded from.' }),
    sha256: z.string().openapi({ description: "The archive's SHA-256, as written: checked before it is unpacked." }),
    cmd: z.string().openapi({ description: 'The executable inside it.' }),
    args,
    envKeys,
  })
  .openapi('ExtensionBinaryGrant');

export const ExtensionAgentDistributionGrant = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal('npx'), package: z.string().openapi({ description: '`<name>@<exact version>`.' }), args, envKeys, cmd: z.string().optional() }),
    z.object({ kind: z.literal('uvx'), package: z.string().openapi({ description: '`<name>==<exact version>`.' }), args, envKeys, cmd: z.string().optional() }),
    z.object({
      kind: z.literal('binary'),
      platforms: z.record(z.string(), ExtensionBinaryGrant).openapi({ description: 'By platform key: darwin-aarch64, darwin-x86_64, linux-x86_64, linux-aarch64, windows-x86_64, windows-aarch64.' }),
    }),
    z.object({
      kind: z.literal('bundled'),
      node: z.string().optional().openapi({ description: 'A script of the package, run with Node.js.' }),
      binary: z.record(z.string(), z.string()).optional().openapi({ description: 'An executable of the package, by platform key.' }),
      args,
      envKeys,
    }),
  ])
  .openapi('ExtensionAgentDistributionGrant', { description: 'How an agent the extension declares is obtained and started: pinned artifacts, without environment values.' });

export const ExtensionAgentGrant = z.object({ id: z.string(), distribution: ExtensionAgentDistributionGrant }).openapi('ExtensionAgentGrant');

export const ExtensionToolGrant = z
  .object({
    id: z.string(),
    description: ExtensionText.openapi({ description: 'What the model is told: part of what the user agrees to.' }),
    input: z.unknown().openapi({ description: 'Its input, as a JSON Schema.' }),
    output: z.unknown().optional().openapi({ description: 'Its output, as a JSON Schema, when it declares one.' }),
  })
  .openapi('ExtensionToolGrant', { description: 'A tool the extension gives agents' });

export const ExtensionGrants = z
  .object({
    format: z.number().int().openapi({ example: 1 }),
    capabilities: z.array(z.string()).optional().openapi({ example: ['conversations:read', 'hooks:prompt'] }),
    hooks: z.array(z.string()).optional().openapi({ example: ['prompt.before'] }),
    events: z.array(z.string()).optional().openapi({ example: ['turn.completed'] }),
    execution: z
      .array(z.enum(['runtime', 'frameUi', 'mcp', 'agents', 'tools']))
      .optional()
      .openapi({ description: 'How it runs code. Not empty: a code extension, offered only once a maintainer approved the revision.' }),
    mcp: z.array(ExtensionMcpGrant).optional(),
    agents: z.array(ExtensionAgentGrant).optional(),
    tools: z.array(ExtensionToolGrant).optional(),
  })
  .openapi('ExtensionGrants', {
    description:
      'What the user agrees to when installing the extension. Lists are sorted (strings by UTF-16 code units, entries by id) and each is left out when empty; its canonical JSON is what consentSha256 is computed over.',
  });

export const ExtensionContributions = z
  .object({
    settings: z.number().int(),
    tools: z.number().int(),
    commands: z.number().int(),
    panels: z.number().int(),
    statusBar: z.number().int(),
    hooks: z.number().int(),
    events: z.number().int(),
    mcp: z.number().int(),
    agents: z.number().int(),
    themes: z.number().int(),
    terminalThemes: z.number().int(),
    quickMessages: z.number().int(),
    automationTemplates: z.number().int(),
    // Codeg's phase-two mount points: present only when there is one
    timelineItems: z.number().int().optional(),
    toolRenderers: z.number().int().optional(),
    slashCommands: z.number().int().optional(),
    attachmentSources: z.number().int().optional(),
    composerActions: z.number().int().optional(),
    sessionActions: z.number().int().optional(),
    workspaceActions: z.number().int().optional(),
    workspaceBadges: z.number().int().optional(),
    fileViewers: z.number().int().optional(),
    sidebarViews: z.number().int().optional(),
    newWorkspaceItems: z.number().int().optional(),
    usageSources: z.number().int().optional(),
  })
  .openapi('ExtensionContributions', { description: 'How many of each contribution its manifest declares (settings: fields; a phase-two kind is left out while it is 0).' });

export const ExtensionInfo = z
  .object({
    id: z.string().openapi({ example: 'acme.linear-board', description: 'The manifest id the item is bound to: fixed when it was first imported.' }),
    version: z.string().openapi({ description: 'The manifest version, as written.' }),
    format: z.number().int().openapi({ description: 'The manifest format.' }),
    api: z.number().int().openapi({ description: "The major version of Codeg's extension API it is written for." }),
    codeg: z.string().openapi({ example: '>=0.53.0', description: 'The Codeg versions it runs on, as written.' }),
    contentSha256: z.string().openapi({ description: "The package's tree hash, as Codeg computes it: what an approval is bound to." }),
    grants: ExtensionGrants,
    consentSha256: z.string().openapi({ description: 'SHA-256 of the canonical grants, followed for a code extension by contentSha256.' }),
    contributes: ExtensionContributions,
    size: z.object({ bytes: z.number().int(), files: z.number().int() }).optional().openapi({ description: 'The unpacked package.' }),
  })
  .openapi('ExtensionInfo');

export const ExtensionState = z
  .object({
    consentSha256: z.string(),
    approved: z.boolean().openapi({ description: 'It may be installed: a maintainer approved this revision, or it runs no code.' }),
  })
  .openapi('ExtensionState');

export const ExtensionLimits = z
  .object({
    packageBytes: z.number().int().openapi({ description: 'The whole package, unpacked.' }),
    runtimeBytes: z.number().int().openapi({ description: "One platform's runtime binary." }),
    files: z.number().int(),
    panelSpecBytes: z.number().int().openapi({ description: "One declarative panel's spec file." }),
  })
  .openapi('ExtensionLimits');

export const ExtensionsConfig = z
  .object({
    limits: ExtensionLimits,
    minCodeg: z.string().optional().openapi({ example: '0.53.0', description: 'The oldest Codeg extensions here are offered to.' }),
  })
  .openapi('ExtensionsConfig');

export const FileEntry = z.object({ path: z.string(), sha256: z.string(), size: z.number().int(), executable: z.boolean() }).openapi('FileEntry');

export const InstallInfo = z
  .object({
    item: z.object({ id: z.string(), ref: z.string(), kind: Kind, title: Localized }),
    version: z.object({ revision: z.number().int(), version: z.string().nullable(), publishedAt: z.string(), status: z.enum(['ok', 'yanked', 'blocked']) }),
    archive: z
      .object({ url: z.string(), sha256: z.string(), size: z.number().int() })
      .nullable()
      .openapi({ description: 'The whole package as one zip. Null when its license does not let us hand out copies: fetch `files` from `source`.' }),
    files: z.array(FileEntry),
    source: z
      .object({ repository: z.string(), commit: z.string(), path: z.string() })
      .nullable()
      .openapi({ description: 'GitHub owner/repo, commit and folder to fetch the files from when there is no archive.' }),
    skill: z
      .object({
        name: z.string(),
        description: z.string(),
        allowedTools: z.array(z.string()).optional(),
        license: z.string().optional(),
        compatibility: z.string().optional(),
      })
      .optional(),
    server: z.looseObject({ name: z.string() }).optional().openapi({ description: "The registry's server.json, as published." }),
    prompt: PromptInfo.optional().openapi({ description: 'Prompts only. The package is PROMPT.md: this text, with frontmatter.' }),
    assistant: AssistantInfo.optional().openapi({ description: 'Assistants only. The package is the definition (`file`), a Claude Code subagent as written.' }),
    plugin: PluginInfo.optional().openapi({ description: "Plugins only. The package is the plugin's folder as its author wrote it, to install with each host's own plugin system." }),
    extension: ExtensionInfo.optional().openapi({ description: 'Extensions only. Always hosted (`archive`). Its grants and fingerprints never change; whether it may be installed is in /resolve (`VersionState.extension`).' }),
    packages: z.array(PinnedPackage).optional(),
    permissions: Permissions,
    risk: Risk,
    reviewed: z.boolean(),
    advisories: z.array(Advisory),
  })
  .openapi('InstallInfo');

export const Finding = z
  .object({
    check: z.string(),
    severity: Risk,
    path: z.string().optional(),
    line: z.number().int().optional(),
    rule: z.string().optional(),
    category: z.string().optional(),
  })
  .openapi('Finding');

export const ItemDetail = ItemSummary.extend({
  license: z.string().nullable(),
  repositoryUrl: z.string().nullable(),
  websiteUrl: z.string().nullable(),
  sourceUrl: z.string().nullable(),
  listedReasons: z.array(z.string()),
  permissions: z.object({ declared: Permissions.partial(), detected: Permissions }),
  checks: z.object({
    findings: z.array(Finding),
    review: z.enum(['off', 'pending', 'done']),
    rules: z.string().nullable(),
    checkedAt: z.string(),
    secrets: z.number().int().openapi({ description: 'Credentials found (where, never what).' }),
    warnings: z.array(z.string()),
    dropped: z.array(z.object({ path: z.string(), reason: z.string() })),
  }),
  readme: z.string().nullable().openapi({ description: 'Address of the description, rendered to safe HTML.' }),
  install: InstallInfo,
}).openapi('ItemDetail');

export const VersionSummary = z
  .object({ revision: z.number().int(), version: z.string().nullable(), status: z.enum(['ok', 'yanked', 'blocked']), risk: Risk, publishedAt: z.string() })
  .openapi('VersionSummary');

export const Release = z
  .object({
    version: z.string(),
    tag: z.string().nullable(),
    url: z.string().nullable().openapi({ description: 'The release on GitHub.' }),
    notes: z.string().nullable().openapi({ description: 'Address of its notes, rendered to safe HTML, as its author wrote them.' }),
    publishedAt: z.string().nullable(),
    revision: z.number().int().nullable().openapi({ description: 'The revision here that has this version; null when Harness has none.' }),
    changed: z
      .object({ added: z.array(z.string()), updated: z.array(z.string()), removed: z.array(z.string()) })
      .nullable()
      .openapi({ description: 'Members changed since the revision before it, by name; null when unknown.' }),
  })
  .openapi('Release');

export const PublisherInfo = Publisher.extend({ githubLogin: z.string().nullable(), domain: z.string().nullable(), items: z.number().int() }).openapi('PublisherInfo');

export const TagInfo = z.object({ id: z.string(), name: Localized, count: z.number().int() }).openapi('Tag');

export const Config = z
  .object({
    limits: z.object({
      zipBytes: z.number().int(),
      totalBytes: z.number().int(),
      files: z.number().int(),
      fileBytes: z.number().int(),
      depth: z.number().int(),
      pathBytes: z.number().int(),
      compression: z.object({ minBytes: z.number().int(), ratio: z.number() }),
      textBytes: z.number().int(),
      descriptionChars: z.number().int(),
    }),
    kinds: z.array(Kind),
    sorts: z.array(z.enum(['popular', 'new', 'updated'])),
    runtimes: z.array(z.object({ id: z.string(), count: z.number().int() })),
    tags: z.array(TagInfo),
    review: z.enum(['off', 'on']).openapi({ description: 'Whether versions get the model review.' }),
    plugins: z
      .object({
        adapters: z
          .record(
            z.string(),
            z.object({
              enabled: z.boolean(),
              minVersion: z.string().nullable().openapi({ description: "The host's oldest version to install plugins into natively." }),
              maxVersion: z.string().nullable().openapi({ description: 'Its newest, when a later one changed its plugin format; null: no limit.' }),
            }),
          )
          .openapi({
            description:
              "Hosts a client may install plugins into with the host's own plugin system, by `PluginHost.host`. A host missing here, or not enabled, or outside its versions, takes a plugin's skills only.",
          }),
      })
      .openapi({ description: 'Plugins: what clients install natively, and where.' }),
    extensions: ExtensionsConfig.optional().openapi({ description: 'Extensions: the limits a package here keeps to, which clients check again. Missing while extensions are off.' }),
  })
  .openapi('Config');

/** What is asked of /resolve: what a client has installed, by the items' stable ids. */
export const ResolveRequest = z
  .object({
    installed: z
      .array(
        z.object({
          id: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/).openapi({ description: "The item's id, as `item.id` gave it when it was installed." }),
          revision: z.number().int().min(1).openapi({ description: 'The revision that was installed.' }),
        }),
      )
      .max(100),
  })
  .openapi('ResolveRequest');

export const VersionState = z
  .object({
    revision: z.number().int(),
    status: z.enum(['ok', 'yanked', 'blocked']),
    risk: Risk,
    reviewed: z.boolean(),
    permissions: z.object({ declared: Permissions.partial(), detected: Permissions }),
    checks: z.object({
      findings: z.object({ low: z.number().int(), medium: z.number().int(), high: z.number().int() }).openapi({ description: 'How many findings of each severity.' }),
      secrets: z.number().int(),
      review: z.enum(['off', 'pending', 'done']),
    }),
    packages: z.array(
      z.object({
        registryType: z.string(),
        identifier: z.string(),
        version: z.string().nullable(),
        verified: z.enum(['ok', 'missing', 'unchecked', 'pending']),
        hasInstallScript: z.boolean(),
      }),
    ),
    plugin: z
      .object({
        approved: z.boolean(),
        full: z.object({ revision: z.number().int(), version: z.string().nullable() }).nullable(),
        execSha256: z.string(),
      })
      .optional()
      .openapi({ description: 'Plugins only: whether this revision may be installed whole, and which one may now.' }),
    extension: ExtensionState.optional().openapi({
      description: 'Extensions only: its consent fingerprint and whether it may be installed. In stateSha256, so an approval given or taken back changes the hash.',
    }),
    stateSha256: z.string().openapi({
      description:
        'SHA-256 of the fields above as JSON with sorted keys. Equal on two answers means nothing a person agreed to has changed in between.',
    }),
  })
  .openapi('VersionState', {
    description:
      "What can change about a version after it is published: its files never do, but it can be yanked or blocked, and a later check can change its risk, permissions, findings or packages. Read this right before installing; it is never cached.",
  });

export const Resolved = z
  .union([
    z.object({
      id: z.string(),
      status: z.enum(['public', 'listed']),
      ref: z.string().openapi({ example: 'anthropics/pdf', description: 'Its address now: a rename keeps the id.' }),
      kind: Kind,
      latest: z.object({ revision: z.number().int(), version: z.string().nullable(), publishedAt: z.string() }),
      advisories: z.array(Advisory),
      installed: VersionState.nullable().openapi({ description: 'The revision asked about, as it stands now; null if the item has no such revision.' }),
    }),
    z.object({
      id: z.string(),
      status: z.enum(['retired', 'removed']).openapi({ description: 'retired: stopped by its author or its source; removed: taken down.' }),
      installed: z.object({ revision: z.number().int(), status: z.enum(['ok', 'yanked', 'blocked']) }).nullable(),
    }),
    z.object({
      id: z.string(),
      status: z.enum(['unavailable']).openapi({ description: 'Not out, private, or no such item: which of these is not told.' }),
    }),
  ])
  .openapi('Resolved');

export const ResolveResponse = z.object({ items: z.array(Resolved).openapi({ description: 'One per item asked about, in the order asked.' }) }).openapi('ResolveResponse');

export const ErrorBody = z.object({ error: z.string().openapi({ example: 'not_found' }) }).openapi('Error');

export type ItemSummary = z.infer<typeof ItemSummary>;
export type ItemList = z.infer<typeof ItemList>;
export type InstallInfo = z.infer<typeof InstallInfo>;
export type ItemDetail = z.infer<typeof ItemDetail>;
export type VersionSummary = z.infer<typeof VersionSummary>;
export type PublisherInfo = z.infer<typeof PublisherInfo>;
export type TagInfo = z.infer<typeof TagInfo>;
export type Config = z.infer<typeof Config>;
export type PublisherSummary = z.infer<typeof Publisher>;
export type FileEntry = z.infer<typeof FileEntry>;
export type PromptCard = z.infer<typeof PromptCard>;
export type PromptInfo = z.infer<typeof PromptInfo>;
export type AssistantCard = z.infer<typeof AssistantCard>;
export type AssistantInfo = z.infer<typeof AssistantInfo>;
export type VersionState = z.infer<typeof VersionState>;
export type Resolved = z.infer<typeof Resolved>;
export type PluginInfo = z.infer<typeof PluginInfo>;
export type Release = z.infer<typeof Release>;
export type PluginCard = z.infer<typeof PluginCard>;
export type Advisory = z.infer<typeof Advisory>;
export type ExtensionGrants = z.infer<typeof ExtensionGrants>;
export type ExtensionContributions = z.infer<typeof ExtensionContributions>;
export type ExtensionInfo = z.infer<typeof ExtensionInfo>;
export type ExtensionState = z.infer<typeof ExtensionState>;
export type ExtensionLimits = z.infer<typeof ExtensionLimits>;
export type ExtensionsConfig = z.infer<typeof ExtensionsConfig>;
