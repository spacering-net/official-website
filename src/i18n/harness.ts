import type { Lang } from './index';

/** The words of the Harness pages, in both languages. */
export interface HarnessDict {
  lang: Lang;
  htmlLang: string;
  /** the browse page's path */
  base: string;
  other: Lang;
  switchLabel: string;
  switchName: string;
  home: string;
  title: string;
  description: string;
  kicker: string;
  lede: string;
  /** description and lede once plugins are on (HARNESS_PLUGINS) */
  withPlugins: string;
  count: (n: number) => string;
  search: { label: string; placeholder: string; submit: string; results: (n: number, q: string) => string; none: string; noneHint: string; clear: string };
  kinds: Record<'all' | 'skill' | 'mcp' | 'prompt' | 'assistant' | 'connector' | 'plugin' | 'extension', string>;
  kind: Record<'skill' | 'mcp' | 'prompt' | 'assistant' | 'connector' | 'plugin' | 'extension', string>;
  sort: { label: string; popular: string; new: string; updated: string };
  /** `apply`: sends the runtime list's form, where scripts do not apply a choice at once */
  runtime: { label: string; any: string; apply: string; names: Record<string, string> };
  tags: { label: string; all: string };
  more: string;
  first: string;
  browse: {
    eyebrow: string;
    shelves: string;
    kindsLabel: string;
    filters: string;
    done: string;
    clear: string;
    remove: (what: string) => string;
    /** how many items a listing has, when it is known */
    total: (n: number) => string;
    loading: string;
    /** `{n}`: how many */
    loaded: string;
    end: string;
    allTags: (n: number) => string;
    about: { title: string; text: string; api: string };
  };
  copy: { label: string; done: string };
  /** "Open in Codeg": the ways to get an item there (components/harness/OpenInCodeg.astro) */
  opener: {
    close: string;
    desktop: string;
    /** `v`: the first Codeg version that opens these links */
    needs: (v: string) => string;
    /** said once the link was followed, since a page cannot tell whether an app answered */
    after: string;
    web: string;
    /** read out with the host it leads to */
    webLabel: string;
    copyNote: string;
    copyAddress: string;
    none: string;
    download: string;
    /** a plugin's page, while no Codeg installs plugins */
    noPlugins: string;
  };
  card: { stars: string; unclaimed: string; listed: string };
  /** prompts: their cards, and what their pages show instead of installing */
  prompt: {
    /** how many results were made with it */
    results: (n: number) => string;
    /** after the first sharer: how many more shared a result */
    others: (n: number) => string;
    partial: string;
    copy: string;
    text: string;
    chars: (n: number) => string;
    partialNote: string;
    showcases: string;
    showAll: (n: number) => string;
    original: string;
    sharedBy: string;
    use: string;
    download: string;
    useNote: string;
    glance: string;
    model: string;
    lang: string;
    langs: Record<string, string>;
    length: string;
    count: string;
    rights: string;
    creators: string;
    collected: string;
    credit: string;
  };
  /** assistants: their cards, and what their pages show */
  assistant: {
    /** what an assistant is, above its shelf */
    shelfNote: string;
    access: Record<'read' | 'edit' | 'run' | 'web' | 'all', string> & { label: string; say: (a: { read: boolean; edit: boolean; run: boolean; web: boolean; all: boolean }) => string };
    /** a model that is whatever the session runs */
    inherit: string;
    skills: (n: number) => string;
    mcp: (n: number) => string;
    plugin: string;
    alsoIn: (n: number) => string;
    instructions: string;
    examples: string;
    starters: string;
    dialogues: string;
    user: string;
    reply: string;
    why: string;
    capabilities: string;
    tools: string;
    allToolsNote: string;
    denied: string;
    model: string;
    skillsLabel: string;
    mcpLabel: string;
    notInHarness: string;
    settings: string;
    keeps: string;
    drops: string;
    download: string;
    modelUnset: string;
    copy: string;
    note: string;
    glance: string;
    needs: string;
  };
  /** plugins: their cards, and what their pages show */
  plugin: {
    /** a card's: the member a search found it by */
    has: (name: string) => string;
    skills: (n: number) => string;
    assistants: (n: number) => string;
    hosts: string;
    host: string;
    gets: string;
    /** what a host gets of it, by kind */
    parts: Record<'skills' | 'agents' | 'commands' | 'hooks' | 'mcp' | 'code', (n: number) => string>;
    /** a host without a manifest of its own */
    skillsOnly: string;
    hostNames: Record<string, string>;
    members: string;
    download: (file: string) => string;
    failed: string;
    autorun: string;
    types: Record<'hook' | 'code' | 'mcp' | 'lsp' | 'monitor' | 'bin', string>;
    typeCounts: Record<'hook' | 'code' | 'mcp' | 'lsp' | 'monitor' | 'bin', (n: number) => string>;
    full: string;
    fullPending: (latest: string) => string;
    pending: string;
    unpinned: string;
    releases: string;
    added: string;
    updated: string;
    removed: string;
    notes: string;
    elsewhere: string;
  };
  /** Codeg extensions: what their pages show of what they may do */
  extension: {
    section: string;
    runsCode: string;
    declarative: string;
    approval: string;
    approved: string;
    pending: string;
    notNeeded: string;
    highImpact: string;
    impacts: Record<'runsCode' | 'answersPermissions' | 'rewritesPrompts' | 'addsAgentTools', string>;
    grants: string;
    noGrants: string;
    contributes: string;
    parts: Record<
      | 'settings'
      | 'tools'
      | 'commands'
      | 'panels'
      | 'statusBar'
      | 'hooks'
      | 'events'
      | 'mcp'
      | 'agents'
      | 'themes'
      | 'terminalThemes'
      | 'quickMessages'
      | 'automationTemplates'
      | 'timelineItems'
      | 'toolRenderers'
      | 'slashCommands'
      | 'attachmentSources'
      | 'composerActions'
      | 'sessionActions'
      | 'workspaceActions'
      | 'workspaceBadges'
      | 'fileViewers'
      | 'sidebarViews'
      | 'newWorkspaceItems'
      | 'usageSources',
      (n: number) => string
    >;
    id: string;
    codeg: string;
    consent: string;
  };
  item: {
    by: string;
    version: string;
    revision: string;
    updated: string;
    license: string;
    noLicense: string;
    runtime: string;
    source: string;
    sources: Record<'registry' | 'github' | 'upload' | 'form', string>;
    repository: string;
    website: string;
    install: string;
    openInCodeg: string;
    codegNote: string;
    download: string;
    notHosted: string;
    commit: string;
    permissions: string;
    declared: string;
    detected: string;
    nothing: string;
    perms: Record<'runsCode' | 'installs' | 'installScripts' | 'network' | 'secrets' | 'paths' | 'tools', string>;
    checks: string;
    risk: Record<'low' | 'medium' | 'high', string>;
    riskNote: Record<'low' | 'medium' | 'high', string>;
    reviewed: string;
    notReviewed: string;
    modelOff: string;
    findings: Record<string, string>;
    rule: string;
    minorFindings: (n: number) => string;
    secretsFound: (n: number) => string;
    dropped: string;
    description: string;
    server: string;
    files: string;
    filesCount: (n: number) => string;
    versions: string;
    listed: string;
    listedNote: string;
    reasons: Record<string, string>;
    toc: string;
    expand: string;
    collapse: string;
    readmeElsewhere: string;
    publisherAll: string;
    facts: string;
    safety: string;
    hosts: (n: number) => string;
    credentials: (n: number) => string;
    topLevel: string;
    filesTotal: (n: number, size: string) => string;
    current: string;
    stars: string;
  };
  publisher: { items: (n: number) => string; github: string; domain: string; unclaimed: string; label: string };
  footer: { privacy: string; terms: string };
  date: (iso: string) => string;
}

const runtimes = {
  en: { node: 'Node.js', python: 'Python', remote: 'Remote', docker: 'Docker', shell: 'Shell', none: 'No code', bundle: 'MCP bundle', dotnet: '.NET', rust: 'Rust', native: 'Native' },
  zh: { node: 'Node.js', python: 'Python', remote: '远程', docker: 'Docker', shell: 'Shell', none: '无代码', bundle: 'MCP 包', dotnet: '.NET', rust: 'Rust', native: '原生' },
};

/** Hosts by the names plugin manifests are filed under (api/harness/plugin.ts). */
const HOSTS: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode', cursor: 'Cursor', gemini: 'Gemini CLI', copilot: 'GitHub Copilot', pi: 'Pi', kimi: 'Kimi Code', antigravity: 'Antigravity', devin: 'Devin', hermes: 'Hermes', muse: 'Muse', 'agent-plugins': 'Agent Plugins' };

export const harnessDicts: Record<Lang, HarnessDict> = {
  en: {
    lang: 'en',
    htmlLang: 'en',
    base: '/harness/',
    other: 'zh',
    switchLabel: '切换到中文',
    switchName: '中文',
    home: 'SpaceRing home',
    title: 'Harness',
    description: 'Skills, MCP servers, prompts, assistants and connectors. Every listing shows its author, version and the permissions it needs.',
    kicker: 'Put raw intelligence to work.',
    lede: 'Skills, MCP servers, prompts, assistants and connectors. Every listing shows its author, version and the permissions it needs.',
    withPlugins: 'Skills, plugins, MCP servers, prompts, assistants and connectors. Every listing shows its author, version and the permissions it needs.',
    count: (n) => `${n.toLocaleString('en')} on the shelves`,
    search: {
      label: 'Search Harness',
      placeholder: 'Search skills, MCP servers, assistants…',
      submit: 'Search',
      results: (n, q) => `${n === 200 ? '200+' : n} results for “${q}”`,
      none: 'Nothing matches.',
      noneHint: 'Try fewer words, another language, or a name such as anthropics/pdf.',
      clear: 'Clear',
    },
    kinds: { all: 'All', skill: 'Skills', mcp: 'MCP servers', prompt: 'Prompts', assistant: 'Assistants', connector: 'Connectors', plugin: 'Plugins', extension: 'Extensions' },
    kind: { skill: 'Skill', mcp: 'MCP', prompt: 'Prompt', assistant: 'Assistant', connector: 'Connector', plugin: 'Plugin', extension: 'Extension' },
    sort: { label: 'Sort', popular: 'Popular', new: 'New', updated: 'Updated' },
    runtime: { label: 'Runs on', any: 'Any', apply: 'Apply', names: runtimes.en },
    tags: { label: 'Tags', all: 'All tags' },
    more: 'More',
    first: 'Back to the start',
    browse: {
      eyebrow: 'harness · market',
      shelves: 'On the shelves',
      kindsLabel: 'Kinds',
      filters: 'Filters',
      done: 'Done',
      clear: 'Clear filters',
      remove: (what) => `Remove ${what}`,
      total: (n) => `${n.toLocaleString('en')} item${n === 1 ? '' : 's'}`,
      loading: 'Loading…',
      loaded: '{n} more loaded',
      end: 'That is everything.',
      allTags: (n) => `All ${n} tags`,
      about: {
        title: 'About Harness',
        text: 'Imported from the official MCP Registry and curated repositories of skills, prompts and assistants. Every version is checked for its format, leaked credentials and risky commands before it is listed.',
        api: 'Read-only API',
      },
    },
    copy: { label: 'Copy', done: 'Copied' },
    opener: {
      close: 'Close',
      desktop: 'Codeg desktop',
      needs: (v) => `Needs Codeg ${v} or later`,
      after: 'Nothing happened? Install or update Codeg.',
      web: 'Codeg Web',
      webLabel: 'Open in Codeg Web',
      copyNote: 'Or copy its address to search for in Codeg’s Discover.',
      copyAddress: 'Copy address',
      none: 'No Codeg yet?',
      download: 'Download',
      noPlugins: 'Codeg cannot install plugins yet',
    },
    card: { stars: 'GitHub stars', unclaimed: 'Unclaimed', listed: 'Listed only' },
    prompt: {
      results: (n) => `${n.toLocaleString('en')} result${n === 1 ? '' : 's'}`,
      others: (n) => `+${n.toLocaleString('en')}`,
      partial: 'Partial',
      copy: 'Copy prompt',
      text: 'Prompt',
      chars: (n) => `${n.toLocaleString('en')} character${n === 1 ? '' : 's'}`,
      partialNote: 'Its author shared only part of this prompt.',
      showcases: 'Made with it',
      showAll: (n) => `Show all ${n.toLocaleString('en')}`,
      original: 'Original post',
      sharedBy: 'Shared by',
      use: 'Use',
      download: 'Download PROMPT.md',
      useNote: 'Paste it into Claude or any agent. Codeg can keep it as a quick message.',
      glance: 'At a glance',
      model: 'Written for',
      lang: 'Language',
      langs: { en: 'English', zh: '中文', ja: '日本語', ko: '한국어' },
      length: 'Length',
      count: 'Results',
      rights: 'Rights',
      creators: 'Held by its creator',
      collected: 'Collected in',
      credit: 'Prompts and results belong to their creators. To have one corrected or removed, write to',
    },
    assistant: {
      shelfNote: 'Specialist assistants, also called subagents. Installed in Claude Code, Codex and the like, they take on the work their main session hands them.',
      access: {
        read: 'Read',
        edit: 'Edit',
        run: 'Run',
        web: 'Web',
        all: 'All tools',
        label: 'What it may touch',
        say: (a) => {
          if (a.all) return 'Can use every tool of its session';
          const verbs = { read: 'read files', edit: 'change files', run: 'run commands', web: 'reach the web' } as const;
          const keys = ['read', 'edit', 'run', 'web'] as const;
          const yes = keys.filter((k) => a[k]).map((k) => verbs[k]);
          const no = keys.filter((k) => !a[k]).map((k) => verbs[k]);
          const list = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}` : xs[0]);
          if (!yes.length) return 'Uses none of these tools';
          return `Can ${list(yes)}${no.length ? `; cannot ${no.length > 1 ? `${no.slice(0, -1).join(', ')} or ${no[no.length - 1]}` : no[0]}` : ''}`;
        },
      },
      inherit: 'Same as session',
      skills: (n) => `${n} skill${n === 1 ? '' : 's'}`,
      mcp: (n) => `${n} MCP server${n === 1 ? '' : 's'}`,
      plugin: 'Plugin',
      alsoIn: (n) => `Also in ${n} more plugin${n === 1 ? '' : 's'}`,
      instructions: 'Instructions',
      examples: 'Examples',
      starters: 'Try saying',
      dialogues: 'When it is called',
      user: 'User',
      reply: 'Main session',
      why: 'Why',
      capabilities: 'Capabilities',
      tools: 'Tools',
      allToolsNote: 'Its tools are not limited: it can use every tool of its session, MCP tools included.',
      denied: 'Denied',
      model: 'Model',
      skillsLabel: 'Skills it loads',
      mcpLabel: 'MCP servers',
      notInHarness: 'not in Harness',
      settings: 'Other settings',
      keeps: 'Codeg keeps it',
      drops: 'Codeg leaves it out unless you agree',
      download: 'Download definition',
      modelUnset: 'Not set',
      copy: 'Copy definition',
      note: 'Put it in ~/.claude/agents/ to use it in Claude Code. Codeg can show it; installing it from there comes later.',
      glance: 'At a glance',
      needs: 'Needs',
    },
    plugin: {
      has: (name) => `Has ${name}`,
      skills: (n) => `${n} skill${n === 1 ? '' : 's'}`,
      assistants: (n) => `${n} assistant${n === 1 ? '' : 's'}`,
      hosts: 'Hosts',
      host: 'Host',
      gets: 'Installs',
      parts: {
        skills: (n) => `${n} skill${n === 1 ? '' : 's'}`,
        agents: (n) => `${n} assistant${n === 1 ? '' : 's'}`,
        commands: (n) => `${n} command${n === 1 ? '' : 's'}`,
        hooks: (n) => `${n} hook${n === 1 ? '' : 's'}`,
        mcp: (n) => `${n} MCP server${n === 1 ? '' : 's'}`,
        code: (n) => `${n} code plugin${n === 1 ? '' : 's'}`,
      },
      skillsOnly: 'Skills only',
      hostNames: HOSTS,
      members: 'Members',
      download: (file) => `Download ${file}`,
      failed: 'Could not load it.',
      autorun: 'Runs on its own',
      types: { hook: 'Hook', code: 'Code plugin', mcp: 'MCP server', lsp: 'Language server', monitor: 'Monitor', bin: 'Command' },
      typeCounts: {
        hook: (n) => `${n} hook${n === 1 ? '' : 's'}`,
        code: (n) => `${n} code plugin${n === 1 ? '' : 's'}`,
        mcp: (n) => `${n} MCP server${n === 1 ? '' : 's'}`,
        lsp: (n) => `${n} language server${n === 1 ? '' : 's'}`,
        monitor: (n) => `${n} monitor${n === 1 ? '' : 's'}`,
        bin: (n) => `${n} command${n === 1 ? '' : 's'}`,
      },
      full: 'Full install',
      fullPending: (latest) => `${latest} pending review`,
      pending: 'Pending review',
      unpinned: 'MCP servers not pinned to a version',
      releases: 'Releases',
      added: 'Added',
      updated: 'Updated',
      removed: 'Removed',
      notes: 'Release notes',
      elsewhere: 'Other ways to install',
    },
    extension: {
      section: 'What it may do',
      runsCode: 'Runs code',
      declarative: 'Runs no code',
      approval: 'Approval',
      approved: 'This revision is approved by a maintainer',
      pending: 'Waiting for a maintainer to approve this revision: Codeg does not install it until then',
      notNeeded: 'Needs no approval: it runs no code',
      highImpact: 'Look twice',
      impacts: {
        runsCode: 'Runs code: a process, panels, MCP servers, agents or tools',
        answersPermissions: 'Can answer permission requests',
        rewritesPrompts: 'Can rewrite prompts, yours included',
        addsAgentTools: 'Gives agents tools',
      },
      grants: 'Asks for',
      noGrants: 'Nothing beyond its themes and texts',
      contributes: 'Adds',
      parts: {
        settings: (n) => `${n} setting${n === 1 ? '' : 's'}`,
        tools: (n) => `${n} tool${n === 1 ? '' : 's'}`,
        commands: (n) => `${n} command${n === 1 ? '' : 's'}`,
        panels: (n) => `${n} panel${n === 1 ? '' : 's'}`,
        statusBar: (n) => `${n} status bar item${n === 1 ? '' : 's'}`,
        hooks: (n) => `${n} hook${n === 1 ? '' : 's'}`,
        events: (n) => `${n} event${n === 1 ? '' : 's'}`,
        mcp: (n) => `${n} MCP server${n === 1 ? '' : 's'}`,
        agents: (n) => `${n} agent${n === 1 ? '' : 's'}`,
        themes: (n) => `${n} theme${n === 1 ? '' : 's'}`,
        terminalThemes: (n) => `${n} terminal theme${n === 1 ? '' : 's'}`,
        quickMessages: (n) => `${n} quick message${n === 1 ? '' : 's'}`,
        automationTemplates: (n) => `${n} automation template${n === 1 ? '' : 's'}`,
        timelineItems: (n) => `${n} timeline item kind${n === 1 ? '' : 's'}`,
        toolRenderers: (n) => `${n} tool renderer${n === 1 ? '' : 's'}`,
        slashCommands: (n) => `${n} slash command${n === 1 ? '' : 's'}`,
        attachmentSources: (n) => `${n} attachment source${n === 1 ? '' : 's'}`,
        composerActions: (n) => `${n} message input button${n === 1 ? '' : 's'}`,
        sessionActions: (n) => `${n} conversation action${n === 1 ? '' : 's'}`,
        workspaceActions: (n) => `${n} workspace action${n === 1 ? '' : 's'}`,
        workspaceBadges: (n) => `${n} workspace badge${n === 1 ? '' : 's'}`,
        fileViewers: (n) => `${n} file viewer${n === 1 ? '' : 's'}`,
        sidebarViews: (n) => `${n} sidebar view${n === 1 ? '' : 's'}`,
        newWorkspaceItems: (n) => `${n} new-workspace field${n === 1 ? '' : 's'}`,
        usageSources: (n) => `${n} usage source${n === 1 ? '' : 's'}`,
      },
      id: 'Extension id',
      codeg: 'Codeg',
      consent: 'Consent fingerprint',
    },
    item: {
      by: 'by',
      version: 'Version',
      revision: 'Revision',
      updated: 'Updated',
      license: 'License',
      noLicense: 'None stated',
      runtime: 'Runs on',
      source: 'From',
      sources: { registry: 'MCP Registry', github: 'GitHub', upload: 'Upload', form: 'Form' },
      repository: 'Repository',
      website: 'Website',
      install: 'Install',
      openInCodeg: 'Open in Codeg',
      codegNote: 'Codeg checks every file against these hashes before installing.',
      download: 'Download zip',
      notHosted: 'Its license does not let Harness hand out copies: Codeg fetches the files from GitHub at this commit and checks their hashes.',
      commit: 'Commit',
      permissions: 'Permissions',
      declared: 'Declared',
      detected: 'Detected',
      nothing: 'None',
      perms: {
        runsCode: 'Runs code',
        installs: 'Installs',
        installScripts: 'Runs install scripts',
        network: 'Network',
        secrets: 'Needs credentials',
        paths: 'Outside the workspace',
        tools: 'Agent tools',
      },
      checks: 'Checks',
      risk: { low: 'Low risk', medium: 'Medium risk', high: 'High risk' },
      riskNote: {
        low: 'Nothing worth a warning was found.',
        medium: 'Some things deserve a look before you install it. See below.',
        high: 'Waiting for a person to review it.',
      },
      reviewed: 'Reviewed by a person',
      notReviewed: 'Not reviewed by a person',
      modelOff: 'Checked by rules; the model review is not switched on yet.',
      findings: {
        executable_binary: 'Executable file',
        encrypted_archive: 'Password-protected archive',
        nested_archive: 'Archive inside the package',
        document_container: 'Office document',
        padding: 'Mostly blank file',
        blank_lines: 'Long run of blank lines',
        long_line: 'Very long line',
        hidden_characters: 'Invisible characters',
        encoded_blob: 'Long encoded text',
        long_html_comment: 'Long hidden comment',
        skips_confirmation: 'Skips the agent\'s confirmations',
        auto_approves: 'Approves changes itself',
        runs_hooks: 'Hooks that run commands',
        launches_mcp: 'Launches an MCP server of its own',
      },
      rule: 'Rule',
      minorFindings: (n) => `${n} minor mark${n === 1 ? '' : 's'}: common commands and the like, noted but not a concern`,
      secretsFound: (n) => `${n} credential${n === 1 ? '' : 's'} found in the source; not copied here.`,
      dropped: 'Left out of the package',
      description: 'Description',
      server: 'server.json',
      files: 'Files',
      filesCount: (n) => `${n} file${n === 1 ? '' : 's'}`,
      versions: 'Versions',
      listed: 'Listed only',
      listedNote: 'Reachable by its address and exact name, but not browsed, ranked or recommended:',
      reasons: {
        no_repository: 'no source repository',
        no_description: 'no real description',
        remote_not_public: 'its endpoint is not a public https address',
        package_unverifiable: 'its package registry is not checked yet',
        package_missing: 'its package version does not exist',
        package_unverified: 'its package could not be checked yet',
        nothing_to_install: 'nothing to install',
        deprecated: 'deprecated by its author',
        duplicate: 'a copy of another listing',
        bulk_publisher: 'its publisher lists in bulk',
        secrets: 'credentials were found in it',
        format: 'its package has format errors',
        prompt_partial: 'its author shared only part of the prompt',
        prompt_short: 'too short to use on its own',
        needs_plugin: 'it works only together with the rest of its plugin',
      },
      toc: 'On this page',
      expand: 'Show all',
      collapse: 'Show less',
      readmeElsewhere: 'Its license does not let Harness keep a copy, so its description is read at the source.',
      publisherAll: 'Everything from this publisher',
      facts: 'Details',
      safety: 'At a glance',
      hosts: (n) => `${n} host${n === 1 ? '' : 's'}`,
      credentials: (n) => `${n} credential${n === 1 ? '' : 's'}`,
      topLevel: 'Top level',
      filesTotal: (n, size) => `${n} file${n === 1 ? '' : 's'} · ${size}`,
      current: 'latest',
      stars: 'GitHub stars',
    },
    publisher: {
      items: (n) => `${n.toLocaleString('en')} on the shelves`,
      github: 'GitHub account',
      domain: 'Domain',
      unclaimed: 'Imported from public sources. Its owner can claim it by signing in.',
      label: 'Publisher',
    },
    footer: { privacy: 'Privacy Policy', terms: 'Terms of Service' },
    date: (iso) => new Date(iso).toLocaleDateString('en', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' }),
  },
  zh: {
    lang: 'zh',
    htmlLang: 'zh-CN',
    base: '/zh/harness/',
    other: 'en',
    switchLabel: 'Switch to English',
    switchName: 'English',
    home: 'SpaceRing 首页',
    title: 'Harness',
    description: '技能、MCP 服务、提示词、助手与连接器。每一项都写明作者、版本和所需权限。',
    kicker: '让 AI 的能力，落到实处。',
    lede: '技能、MCP 服务、提示词、助手与连接器。每一项都写明作者、版本和所需权限。',
    withPlugins: '技能、插件、MCP 服务、提示词、助手与连接器。每一项都写明作者、版本和所需权限。',
    count: (n) => `已上架 ${n.toLocaleString('zh-CN')} 项`,
    search: {
      label: '搜索 Harness',
      placeholder: '搜索技能、MCP 服务、助手…',
      submit: '搜索',
      results: (n, q) => `「${q}」找到 ${n === 200 ? '200+' : n} 项`,
      none: '没有找到。',
      noneHint: '试试少几个词、换种语言，或者直接输入名字，例如 anthropics/pdf。',
      clear: '清除',
    },
    kinds: { all: '全部', skill: '技能', mcp: 'MCP 服务', prompt: '提示词', assistant: '助手', connector: '连接器', plugin: '插件', extension: '扩展' },
    kind: { skill: '技能', mcp: 'MCP', prompt: '提示词', assistant: '助手', connector: '连接器', plugin: '插件', extension: '扩展' },
    sort: { label: '排序', popular: '热门', new: '最新', updated: '最近更新' },
    runtime: { label: '运行环境', any: '不限', apply: '应用', names: runtimes.zh },
    tags: { label: '标签', all: '全部标签' },
    more: '更多',
    first: '回到开头',
    browse: {
      eyebrow: 'Harness · 综合市场',
      shelves: '已上架',
      kindsLabel: '类别',
      filters: '筛选',
      done: '完成',
      clear: '清除筛选',
      remove: (what) => `去掉「${what}」`,
      total: (n) => `共 ${n.toLocaleString('zh-CN')} 项`,
      loading: '加载中…',
      loaded: '又加载了 {n} 项',
      end: '已经全部列出。',
      allTags: (n) => `全部 ${n} 个标签`,
      about: {
        title: '关于 Harness',
        text: '收录自官方 MCP 注册表，以及精选的技能、提示词和助手仓库。每个版本上架前都检查过格式、泄露的凭据和有风险的命令。',
        api: '只读 API',
      },
    },
    copy: { label: '复制', done: '已复制' },
    opener: {
      close: '关闭',
      desktop: 'Codeg 桌面版',
      needs: (v) => `需要 Codeg ${v} 或更新版本`,
      after: '没有反应？请确认已安装并更新 Codeg。',
      web: 'Codeg Web',
      webLabel: '在 Codeg Web 中打开',
      copyNote: '也可以复制地址，在 Codeg 的「发现」里搜索。',
      copyAddress: '复制地址',
      none: '还没有 Codeg？',
      download: '下载',
      noPlugins: 'Codeg 暂不能安装插件',
    },
    card: { stars: 'GitHub 星标', unclaimed: '未认领', listed: '仅收录' },
    prompt: {
      results: (n) => `${n.toLocaleString('zh-CN')} 个作品`,
      others: (n) => `等 ${(n + 1).toLocaleString('zh-CN')} 人`,
      partial: '仅部分',
      copy: '复制提示词',
      text: '提示词',
      chars: (n) => `${n.toLocaleString('zh-CN')} 个字符`,
      partialNote: '作者只公开了这条提示词的一部分。',
      showcases: '用它做的作品',
      showAll: (n) => `显示全部 ${n.toLocaleString('zh-CN')} 个`,
      original: '原帖',
      sharedBy: '分享者',
      use: '使用',
      download: '下载 PROMPT.md',
      useNote: '粘贴给 Claude 或任何智能体即可。Codeg 还能把它存成快捷消息。',
      glance: '概要',
      model: '适用模型',
      lang: '语言',
      langs: { en: '英文', zh: '中文', ja: '日文', ko: '韩文' },
      length: '长度',
      count: '作品',
      rights: '版权',
      creators: '归原作者',
      collected: '收录于',
      credit: '提示词和作品归各自的作者所有。如需更正或移除，请写信至',
    },
    assistant: {
      shelfNote: '专职助手，也就是子智能体。装进 Claude Code、Codex 这类智能体后，主会话会把相关的活交给它。',
      access: {
        read: '读取',
        edit: '修改',
        run: '命令',
        web: '联网',
        all: '全部工具',
        label: '能动什么',
        say: (a) => {
          if (a.all) return '可以使用主会话的全部工具';
          const verbs = { read: '读取文件', edit: '修改文件', run: '运行命令', web: '联网' } as const;
          const keys = ['read', 'edit', 'run', 'web'] as const;
          const yes = keys.filter((k) => a[k]).map((k) => verbs[k]);
          const no = keys.filter((k) => !a[k]).map((k) => verbs[k]);
          if (!yes.length) return '这几类工具都不用';
          return `可以${yes.join('、')}${no.length ? `，不能${no.join('、')}` : ''}`;
        },
      },
      inherit: '跟随主会话',
      skills: (n) => `${n} 个技能`,
      mcp: (n) => `${n} 个 MCP 服务`,
      plugin: '所在插件',
      alsoIn: (n) => `另收录于 ${n} 个插件`,
      instructions: '设定',
      examples: '示例',
      starters: '试试这样说',
      dialogues: '什么时候交给它',
      user: '用户',
      reply: '主会话',
      why: '说明',
      capabilities: '能力',
      tools: '工具',
      allToolsNote: '没有限定工具：它能用主会话的全部工具，包括 MCP 的。',
      denied: '禁用',
      model: '模型',
      skillsLabel: '预载的技能',
      mcpLabel: 'MCP 服务',
      notInHarness: '不在 Harness 中',
      settings: '其他设置',
      keeps: 'Codeg 保留',
      drops: 'Codeg 默认去掉，你同意才保留',
      download: '下载定义文件',
      modelUnset: '未指定',
      copy: '复制定义',
      note: '放进 ~/.claude/agents/ 就能在 Claude Code 里用。在 Codeg 里可以查看，安装稍后上线。',
      glance: '概要',
      needs: '依赖',
    },
    plugin: {
      has: (name) => `含 ${name}`,
      skills: (n) => `${n} 个技能`,
      assistants: (n) => `${n} 个助手`,
      hosts: '宿主',
      host: '宿主',
      gets: '装上后有',
      parts: {
        skills: (n) => `技能 ${n}`,
        agents: (n) => `助手 ${n}`,
        commands: (n) => `命令 ${n}`,
        hooks: (n) => `钩子 ${n}`,
        mcp: (n) => `MCP 服务 ${n}`,
        code: (n) => `代码插件 ${n}`,
      },
      skillsOnly: '只装技能',
      hostNames: HOSTS,
      members: '成员',
      download: (file) => `下载 ${file}`,
      failed: '读取失败。',
      autorun: '自动运行',
      types: { hook: '钩子', code: '代码插件', mcp: 'MCP 服务', lsp: '语言服务', monitor: '监视器', bin: '命令' },
      typeCounts: {
        hook: (n) => `钩子 ${n}`,
        code: (n) => `代码插件 ${n}`,
        mcp: (n) => `MCP 服务 ${n}`,
        lsp: (n) => `语言服务 ${n}`,
        monitor: (n) => `监视器 ${n}`,
        bin: (n) => `命令 ${n}`,
      },
      full: '完整安装',
      fullPending: (latest) => `${latest} 待审核`,
      pending: '待审核',
      unpinned: '没有钉死版本的 MCP 服务',
      releases: '发布记录',
      added: '新增',
      updated: '更新',
      removed: '移除',
      notes: '发布说明',
      elsewhere: '其他安装方式',
    },
    extension: {
      section: '它能做什么',
      runsCode: '会运行代码',
      declarative: '不运行代码',
      approval: '批准',
      approved: '这个修订已经维护者批准',
      pending: '这个修订等待维护者批准：批准之前 Codeg 不会安装',
      notNeeded: '不需要批准：它不运行代码',
      highImpact: '需要留意',
      impacts: {
        runsCode: '会运行代码：进程、面板、MCP 服务、智能体或工具',
        answersPermissions: '可以应答权限请求',
        rewritesPrompts: '可以改写提示词，包括你输入的',
        addsAgentTools: '给智能体添加工具',
      },
      grants: '申请的权限',
      noGrants: '只有主题和文案，没有别的权限',
      contributes: '添加',
      parts: {
        settings: (n) => `设置 ${n}`,
        tools: (n) => `工具 ${n}`,
        commands: (n) => `命令 ${n}`,
        panels: (n) => `面板 ${n}`,
        statusBar: (n) => `状态栏项 ${n}`,
        hooks: (n) => `钩子 ${n}`,
        events: (n) => `事件 ${n}`,
        mcp: (n) => `MCP 服务 ${n}`,
        agents: (n) => `智能体 ${n}`,
        themes: (n) => `主题 ${n}`,
        terminalThemes: (n) => `终端配色 ${n}`,
        quickMessages: (n) => `快捷消息 ${n}`,
        automationTemplates: (n) => `自动化模板 ${n}`,
        timelineItems: (n) => `时间线条目 ${n}`,
        toolRenderers: (n) => `工具调用渲染 ${n}`,
        slashCommands: (n) => `斜杠命令 ${n}`,
        attachmentSources: (n) => `附件来源 ${n}`,
        composerActions: (n) => `输入框按钮 ${n}`,
        sessionActions: (n) => `会话操作 ${n}`,
        workspaceActions: (n) => `工作区操作 ${n}`,
        workspaceBadges: (n) => `工作区徽标 ${n}`,
        fileViewers: (n) => `文件查看器 ${n}`,
        sidebarViews: (n) => `侧栏视图 ${n}`,
        newWorkspaceItems: (n) => `新建工作区字段 ${n}`,
        usageSources: (n) => `用量来源 ${n}`,
      },
      id: '扩展 id',
      codeg: 'Codeg',
      consent: '同意指纹',
    },
    item: {
      by: '发布者',
      version: '版本',
      revision: '修订',
      updated: '更新于',
      license: '许可证',
      noLicense: '未声明',
      runtime: '运行环境',
      source: '来源',
      sources: { registry: 'MCP 注册表', github: 'GitHub', upload: '上传', form: '表单' },
      repository: '仓库',
      website: '网站',
      install: '安装',
      openInCodeg: '在 Codeg 中打开',
      codegNote: 'Codeg 安装前会按这些哈希逐个核对文件。',
      download: '下载 zip',
      notHosted: '它的许可证不允许 Harness 分发副本：Codeg 按这个提交从 GitHub 取文件，并核对哈希。',
      commit: '提交',
      permissions: '权限',
      declared: '声明',
      detected: '检测',
      nothing: '无',
      perms: {
        runsCode: '运行代码',
        installs: '安装',
        installScripts: '安装时运行脚本',
        network: '网络',
        secrets: '需要的凭据',
        paths: '工作区外的路径',
        tools: '智能体工具',
      },
      checks: '检查',
      risk: { low: '低风险', medium: '中风险', high: '高风险' },
      riskNote: {
        low: '没有发现需要提醒的地方。',
        medium: '有些地方值得在安装前看一看，见下方。',
        high: '等待人工审核。',
      },
      reviewed: '已人工审核',
      notReviewed: '未经人工审核',
      modelOff: '已做规则检查；模型审核尚未开启。',
      findings: {
        executable_binary: '可执行文件',
        encrypted_archive: '带密码的压缩包',
        nested_archive: '包里的压缩包',
        document_container: 'Office 文档',
        padding: '几乎全是空白的文件',
        blank_lines: '成片的空行',
        long_line: '超长的行',
        hidden_characters: '不可见字符',
        encoded_blob: '长段编码文本',
        long_html_comment: '很长的隐藏注释',
        skips_confirmation: '跳过操作确认',
        auto_approves: '自动批准修改',
        runs_hooks: '带运行命令的钩子',
        launches_mcp: '自带启动命令的 MCP 服务',
      },
      rule: '规则',
      minorFindings: (n) => `另有 ${n} 处低风险标记：常见命令之类，只记录、不提醒`,
      secretsFound: (n) => `来源里发现 ${n} 处凭据，没有复制到这里。`,
      dropped: '未收进包里的文件',
      description: '说明',
      server: 'server.json',
      files: '文件',
      filesCount: (n) => `${n} 个文件`,
      versions: '版本',
      listed: '仅收录',
      listedNote: '能通过地址和精确名称找到，但不进浏览和排行，也不推荐：',
      reasons: {
        no_repository: '没有源码仓库',
        no_description: '没有像样的说明',
        remote_not_public: '服务地址不是公网 https',
        package_unverifiable: '它所在的包注册表还未接入检查',
        package_missing: '找不到它引用的包版本',
        package_unverified: '它引用的包暂时没能核对',
        nothing_to_install: '没有可安装的内容',
        deprecated: '作者已弃用',
        duplicate: '与另一条目重复',
        bulk_publisher: '发布者批量发布',
        secrets: '里面发现了凭据',
        format: '包的格式有错误',
        prompt_partial: '作者只公开了一部分提示词',
        prompt_short: '太短，单独用不了',
        needs_plugin: '要和所在插件一起装才能用',
      },
      toc: '本页内容',
      expand: '展开全部',
      collapse: '收起',
      readmeElsewhere: '它的许可证不允许 Harness 保存副本，说明请到来源查看。',
      publisherAll: '这个发布者的全部条目',
      facts: '详情',
      safety: '安全概要',
      hosts: (n) => `${n} 个主机`,
      credentials: (n) => `${n} 项凭据`,
      topLevel: '顶层',
      filesTotal: (n, size) => `${n} 个文件 · ${size}`,
      current: '最新',
      stars: 'GitHub 星标',
    },
    publisher: {
      items: (n) => `${n.toLocaleString('zh-CN')} 项上架`,
      github: 'GitHub 账号',
      domain: '域名',
      unclaimed: '收录自公开来源。所有者登录后即可认领。',
      label: '发布者',
    },
    footer: { privacy: '隐私政策', terms: '用户协议' },
    date: (iso) => new Date(iso).toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }),
  },
};

/** Display text in the reader's language, else the other one. */
export const pick = (text: { en?: string; zh?: string }, lang: Lang): string | undefined => text[lang] ?? text[lang === 'en' ? 'zh' : 'en'];
