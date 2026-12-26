/**
 * Relay hosting's settings: the tiers and their limits, and the regions with
 * their relay nodes. Both are Worker vars (wrangler.jsonc), given as JSON
 * values there or as JSON text (.dev.vars); the tier numbers below apply when
 * RELAY_TIERS is absent. The relay enforces only what a token says (its `lim`).
 */

export type Tier = 'free' | 'paid';

/** What a tier allows: computers per account; per computer, devices, concurrent connections and bytes a second (0: no limit). */
export interface Limits {
  hosts: number;
  devices: number;
  conns: number;
  bps: number;
}

export const DEFAULT_TIERS: Record<Tier, Limits> = {
  free: { hosts: 3, devices: 5, conns: 5, bps: 5 * 1024 * 1024 },
  paid: { hosts: 10, devices: 16, conns: 16, bps: 0 },
};

const LIMIT_KEYS: (keyof Limits)[] = ['hosts', 'devices', 'conns', 'bps'];

const json = (value: unknown): unknown => (typeof value === 'string' ? JSON.parse(value) : value);
const count = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

/** `base` with whichever of its numbers `over` sets; anything else in `over` is ignored. */
export function withLimits(base: Limits, over: unknown): Limits {
  const out = { ...base };
  if (over && typeof over === 'object') {
    for (const key of LIMIT_KEYS) {
      const value = (over as Record<string, unknown>)[key];
      if (count(value)) out[key] = value;
    }
  }
  return out;
}

/** The tiers, from RELAY_TIERS (`{"free": {…}, "paid": {…}}`, either may be left out) over the defaults. */
export function tiers(raw: unknown): Record<Tier, Limits> {
  const value = raw === undefined || raw === '' ? {} : (json(raw) as Record<string, unknown> | null);
  return { free: withLimits(DEFAULT_TIERS.free, value?.free), paid: withLimits(DEFAULT_TIERS.paid, value?.paid) };
}

// ----------------------------------------------------------------- regions

export interface RegionNode {
  id: string;
  url: string;
  /** 1–100; absent means 1. */
  weight?: number;
}

export interface Region {
  id: string;
  /** English; `names` holds the translations by Codeg's locale codes. */
  name: string;
  names: Record<string, string>;
  /** The origin Codeg calls relay/hosts, relay/token and relay/regions on first. */
  api: string;
  /** The region's entry, and the suffix of each computer's page domain. */
  shellDomain: string;
  nodes: RegionNode[];
  /** Present (true) only while the region is being wound down. */
  retired?: boolean;
}

export interface RegionsConfig {
  v: 1;
  rev: number;
  regions: Region[];
}

/**
 * Which hosts a configuration may name. Relay hosts (what browsers load pages
 * from and Codeg sends relay tokens to) may be under any domain but
 * SpaceRing's own, so no relay page is ever same-site with spacering.net.
 */
export interface RegionRules {
  /** Every region api host other than mainApi ends with it, and no relay host does (leading dot: subdomains only). */
  apiSuffix: string;
  /** The one api origin outside the api suffix; its host is never a relay. */
  mainApi: string;
  /** Local development: a node or api may be a plain http origin on this machine, port included. */
  allowLoopbackHttp: boolean;
}

/** The rules Codeg applies to what it fetches; a configuration they refuse would be dropped there as a whole. */
export const PRODUCTION_RULES: RegionRules = {
  apiSuffix: '.spacering.net',
  mainApi: 'https://spacering.net',
  allowLoopbackHttp: false,
};

export const REGIONS_MAX = 16;
export const REGION_NODES_MAX = 32;
/** All nodes together: a Shell's last-resort search covers the whole list in one go. */
export const NODES_MAX = 64;
/** Codeg refuses a larger answer. */
export const REGIONS_MAX_BYTES = 65_536;

const ID = /^[a-z][a-z0-9-]{0,15}$/;
/** A host ID's shape (base32 of 16 bytes): never a region or node ID, so the two cannot be confused. */
const HOST_ID_LIKE = /^[a-z2-7]{26}$/;
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]'];
const WEIGHT_MAX = 100;

/**
 * The rules for this deployment: production's, plus loopback http when the
 * site itself runs on this machine (`wrangler dev`), so a local relay can be
 * listed there and never in production.
 */
export function regionRules(siteUrl: string): RegionRules {
  let local = false;
  try {
    const site = new URL(siteUrl);
    local = site.protocol === 'http:' && LOOPBACK.includes(site.hostname);
  } catch {
    local = false;
  }
  return { ...PRODUCTION_RULES, allowLoopbackHttp: local };
}

const fail = (why: string): never => {
  throw new Error(`RELAY_REGIONS: ${why}`);
};
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
/** A lowercase DNS name, label by label. */
const hostname = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 253 && value.split('.').every((label) => LABEL.test(label));
/** A lowercase domain name of two labels or more, as the URL parser writes it: not an address (`127.1`), not `localhost`. */
const domain = (value: unknown): value is string =>
  hostname(value) && value.includes('.') && !/(?:^|\.)(?:\d+|0x[0-9a-f]*)$/.test(value) && origin(`https://${value}`) !== null;
/** `host` is a proper subdomain of `suffix` (which starts with a dot). */
const under = (host: string, suffix: string) => host.length > suffix.length && host.endsWith(suffix);

/** `value` as an origin and nothing more (no path, query, fragment or user info; host as the URL parser writes it); or null. */
function origin(value: unknown): URL | null {
  if (typeof value !== 'string') return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  // The URL parser takes port 0, which Codeg refuses.
  return url.origin === value && url.port !== '0' ? url : null;
}

/**
 * The regions, from RELAY_REGIONS (Codeg's relay design, section 3.1),
 * validated and rebuilt from the fields it defines. Throws when anything is
 * wrong: the whole configuration is refused, never a part of it, and the
 * routes using it answer 503 rather than hand Codeg a list it would drop.
 */
export function regions(raw: unknown, rules: RegionRules): RegionsConfig {
  if (raw === undefined || raw === null || raw === '') return fail('not set');
  let value: unknown;
  try {
    value = json(raw);
  } catch {
    return fail('not JSON');
  }
  if (!record(value)) return fail('not an object');
  if (value.v !== 1) return fail('v is not 1');
  const rev = value.rev;
  if (!Number.isSafeInteger(rev) || (rev as number) < 1) return fail('rev is not a positive integer');
  const list = value.regions;
  if (!Array.isArray(list) || list.length < 1 || list.length > REGIONS_MAX) return fail(`not 1–${REGIONS_MAX} regions`);

  const loopback = (url: URL) => rules.allowLoopbackHttp && url.protocol === 'http:' && LOOPBACK.includes(url.hostname);
  const mainHost = new URL(rules.mainApi).hostname;
  /** SpaceRing's own site and API hosts: never a relay. */
  const ours = (host: string) => host === mainHost || under(host, rules.apiSuffix);
  const remoteApi = (url: URL) => url.protocol === 'https:' && url.port === '' && hostname(url.hostname) && under(url.hostname, rules.apiSuffix);
  const remoteNode = (url: URL) => url.protocol === 'https:' && domain(url.hostname) && !ours(url.hostname);

  const ids = new Set<string>();
  const urls = new Set<string>();
  const shellDomains: string[] = [];
  /** Node hosts subject to the domain rules (loopback ones in development are not). */
  const nodeHosts: string[] = [];
  const uniqueId = (id: unknown) => {
    if (typeof id !== 'string' || !ID.test(id) || HOST_ID_LIKE.test(id)) return fail(`id ${JSON.stringify(id)} is not [a-z][a-z0-9-]{0,15}`);
    if (ids.has(id)) return fail(`id ${id} is used twice`);
    ids.add(id);
    return id;
  };

  let total = 0;
  const out: Region[] = list.map((item: unknown) => {
    if (!record(item)) return fail('a region is not an object');
    const id = uniqueId(item.id);
    if (!text(item.name)) return fail(`region ${id} has no name`);
    let names: Record<string, string> = {};
    if (item.names !== undefined) {
      if (!record(item.names)) return fail(`region ${id}: names is not an object`);
      const entries = Object.entries(item.names);
      for (const [locale, name] of entries) {
        if (!text(locale) || !text(name)) return fail(`region ${id}: names holds an empty or non-text entry`);
      }
      // own properties, whatever the keys are called (an assignment would drop "__proto__")
      names = Object.fromEntries(entries) as Record<string, string>;
    }
    const api = origin(item.api);
    if (!api || !(item.api === rules.mainApi || loopback(api) || remoteApi(api))) {
      return fail(`region ${id}: api is not ${rules.mainApi} or an https origin under ${rules.apiSuffix}`);
    }
    const shellDomain = item.shellDomain;
    if (!domain(shellDomain) || ours(shellDomain)) return fail(`region ${id}: shellDomain is not a lowercase domain name outside ${mainHost}`);
    if (shellDomains.includes(shellDomain)) return fail(`shellDomain ${shellDomain} is used twice`);
    shellDomains.push(shellDomain);
    if (item.retired !== undefined && typeof item.retired !== 'boolean') return fail(`region ${id}: retired is not true or false`);

    const nodeList = item.nodes;
    if (!Array.isArray(nodeList) || nodeList.length < 1 || nodeList.length > REGION_NODES_MAX) return fail(`region ${id}: not 1–${REGION_NODES_MAX} nodes`);
    total += nodeList.length;
    if (total > NODES_MAX) return fail(`more than ${NODES_MAX} nodes`);
    const nodes = nodeList.map((entry: unknown): RegionNode => {
      if (!record(entry)) return fail(`region ${id}: a node is not an object`);
      const nodeId = uniqueId(entry.id);
      const url = origin(entry.url);
      if (!url || !(loopback(url) || remoteNode(url))) return fail(`node ${nodeId}: url is not an https origin of a domain outside ${mainHost}`);
      if (urls.has(url.origin)) return fail(`node ${nodeId}: url is used twice`);
      urls.add(url.origin);
      if (!loopback(url)) nodeHosts.push(url.hostname);
      const weight = entry.weight;
      if (weight !== undefined && (!Number.isSafeInteger(weight) || (weight as number) < 1 || (weight as number) > WEIGHT_MAX)) {
        return fail(`node ${nodeId}: weight is not 1–${WEIGHT_MAX}`);
      }
      return weight === undefined ? { id: nodeId, url: url.origin } : { id: nodeId, url: url.origin, weight: weight as number };
    });
    const region: Region = { id, name: item.name, names, api: api.origin, shellDomain, nodes };
    if (item.retired === true) region.retired = true;
    return region;
  });

  // A node host is never a page domain or a region entry: those are served by
  // whichever node, and get no relay token.
  for (const host of nodeHosts) {
    for (const shell of shellDomains) {
      if (host === shell || host.endsWith(`.${shell}`)) return fail(`node host ${host} is or lies under shellDomain ${shell}`);
    }
  }

  const config: RegionsConfig = { v: 1, rev: rev as number, regions: out };
  if (new TextEncoder().encode(JSON.stringify(config)).length > REGIONS_MAX_BYTES) return fail(`larger than ${REGIONS_MAX_BYTES} bytes`);
  return config;
}
