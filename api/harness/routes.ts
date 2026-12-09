import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import type { Context, Next } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { etag } from 'hono/etag';
import { cacheKey, edgeCache, forCache, fromCache, HARNESS_TAG } from './cache';
import { facetCounts, getItem, getPublisher, getReleases, getVersion, getVersions, hiddenKinds, kindsOn, listItems, listTags, promptText, readmeKey, releaseNotesKey, resolveInstalled, SORTS } from './catalog';
import { extensionsConfig } from './extension';
import { MEDIA_TYPES } from './importers/media';
import { LIMITS } from './limits';
import { PLUGIN_ADAPTERS } from './plugin';
import * as S from './schemas';

/**
 * The Harness API, v1 (docs: section 8), under /api/harness/v1. Everything
 * here reads, anonymously: browsing and search, items, versions with what it
 * takes to install them, the files, and how what a client has installed
 * stands now. Signing in and publishing come in H2 and H3.
 */
export const harnessApi = new OpenAPIHono<{ Bindings: Env }>({
  defaultHook: (result, c) => {
    if (!result.success) return c.json({ error: 'invalid_request' }, 400);
  },
});

type C = Context<{ Bindings: Env }>;

// per address, a few hundred requests a minute
harnessApi.use('*', async (c, next) => {
  const { success } = await c.env.HARNESS_LIMIT.limit({ key: c.req.header('cf-connecting-ip') ?? 'local' });
  if (!success) return c.json({ error: 'rate_limited' }, 429, { 'Retry-After': '60' });
  await next();
});

/**
 * Anonymous answers are the same for everyone: browsers keep them a minute,
 * each Cloudflare location five (the Cache API), and an unchanged one costs
 * a 304. Anyone may read them from any site (no credentials involved).
 */
const shared = async (c: C, next: Next) => {
  const cache = edgeCache();
  const key = cacheKey(c.req.url, c.env.CF_VERSION_METADATA?.id);
  const hit = c.req.method === 'GET' ? await cache?.match(key) : undefined;
  if (hit) return fromCache(hit);
  await next();
  if (c.res.status === 200) {
    if (!c.res.headers.has('Cache-Control')) c.res.headers.set('Cache-Control', 'public, max-age=60, s-maxage=300');
    if (cache && c.req.method === 'GET') c.executionCtx.waitUntil(cache.put(key, forCache(c.res, HARNESS_TAG)));
  }
};
harnessApi.use('*', async (c, next) => {
  await next();
  c.res.headers.set('Access-Control-Allow-Origin', '*');
  c.res.headers.set('X-Content-Type-Options', 'nosniff');
});
// outside the cache, so a cached answer still turns into a 304 when unchanged
harnessApi.use('*', etag({ weak: true }));
harnessApi.use('*', shared);

const json = <T extends z.ZodType>(schema: T, description: string) => ({ content: { 'application/json': { schema } }, description });
const notFound = json(S.ErrorBody, 'Not found');

const Ref = z.object({
  publisher: z.string().regex(/^[a-z0-9][a-z0-9.-]{0,252}$/i).openapi({ param: { name: 'publisher', in: 'path' }, example: 'anthropics' }),
  name: z.string().regex(/^[a-z0-9-]{1,64}$/i).openapi({ param: { name: 'name', in: 'path' }, example: 'pdf' }),
});

harnessApi.openapi(
  createRoute({
    method: 'get',
    path: '/config',
    summary: 'Limits, kinds, tags and runtimes',
    description: 'What clients check packages against before installing them, and the lists for filters.',
    responses: { 200: json(S.Config, 'Client configuration') },
  }),
  async (c) => {
    const db = c.env.HARNESS_DB;
    // a kind whose switch is off is counted nowhere
    const hide = hiddenKinds(c.env);
    const [tags, counts] = await Promise.all([listTags(db, undefined, hide), facetCounts(db, hide)]);
    const runtimes = Object.entries(counts)
      // in all kinds ('runtime:node'), not within one ('runtime:node@skill')
      .filter(([k]) => k.startsWith('runtime:') && !k.includes('@'))
      .map(([k, count]) => ({ id: k.slice('runtime:'.length), count }))
      .sort((a, b) => b.count - a.count);
    // extensions: their own limits while the switch is on, nothing while it is off (D24)
    const extensions = extensionsConfig(c.env);
    return c.json(
      {
        limits: LIMITS,
        kinds: kindsOn(c.env),
        sorts: [...SORTS],
        runtimes,
        tags,
        review: c.env.HARNESS_REVIEW === 'on' ? ('on' as const) : ('off' as const),
        plugins: { adapters: PLUGIN_ADAPTERS },
        ...(extensions ? { extensions } : {}),
      },
      200,
    );
  },
);

harnessApi.openapi(
  createRoute({
    method: 'get',
    path: '/items',
    summary: 'Browse and search',
    description:
      'Without `q`, public items in order of `sort`. With `q`, the best matches (at most 200), items whose address or exact name is `q` first, listed ones included.',
    request: {
      query: z.object({
        q: z.string().max(200).optional(),
        kind: z.enum(['skill', 'mcp', 'prompt', 'assistant', 'connector', 'plugin', 'extension']).optional(),
        runtime: z.string().max(20).optional(),
        tag: z.string().max(40).optional(),
        publisher: z.string().max(253).optional(),
        sort: z.enum(['popular', 'new', 'updated']).optional(),
        cursor: z.string().max(500).optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
      }),
    },
    responses: { 200: json(S.ItemList, 'A page of items') },
  }),
  // a kind whose switch is off is on no shelf
  async (c) => c.json(await listItems(c.env.HARNESS_DB, { ...c.req.valid('query'), hide: hiddenKinds(c.env) }), 200),
);

harnessApi.openapi(
  createRoute({
    method: 'get',
    path: '/items/{publisher}/{name}',
    summary: 'An item',
    request: { params: Ref },
    responses: { 200: json(S.ItemDetail, 'The item, its checks, and how to install its latest version'), 404: notFound },
  }),
  async (c) => {
    const { publisher, name } = c.req.valid('param');
    const item = await getItem(c.env.HARNESS_DB, publisher, name);
    return item ? c.json(item, 200) : c.json({ error: 'not_found' }, 404);
  },
);

harnessApi.openapi(
  createRoute({
    method: 'get',
    path: '/items/{publisher}/{name}/versions',
    summary: "An item's versions",
    request: { params: Ref },
    responses: { 200: json(z.object({ versions: z.array(S.VersionSummary) }), 'Newest first'), 404: notFound },
  }),
  async (c) => {
    const { publisher, name } = c.req.valid('param');
    const versions = await getVersions(c.env.HARNESS_DB, publisher, name);
    return versions ? c.json({ versions }, 200) : c.json({ error: 'not_found' }, 404);
  },
);

harnessApi.openapi(
  createRoute({
    method: 'get',
    path: '/items/{publisher}/{name}/versions/{revision}',
    summary: 'One version, with what it takes to install it',
    request: { params: Ref.extend({ revision: z.coerce.number().int().min(1).openapi({ param: { name: 'revision', in: 'path' }, example: 1 }) }) },
    responses: { 200: json(S.InstallInfo, 'Files, hashes, packages and permissions'), 404: notFound },
  }),
  async (c) => {
    const { publisher, name, revision } = c.req.valid('param');
    const info = await getVersion(c.env.HARNESS_DB, publisher, name, revision);
    if (!info) return c.json({ error: 'not_found' }, 404);
    // A version's files and hashes never change, but what is derived from it does (its status, risk,
    // permissions, the packages' checks), so this is kept no longer than the rest. Before installing,
    // a client reads /resolve, which is never kept.
    return c.json(info, 200);
  },
);

// what a client sends is a short list, as JSON: anything longer is not read, anything else is told so as the rest of the API tells it
harnessApi.use('/resolve', bodyLimit({ maxSize: 16 * 1024, onError: (c) => c.json({ error: 'invalid_request' }, 413) }));
harnessApi.use('/resolve', async (c, next) => {
  if (c.req.method !== 'POST') return next();
  if (!/^application\/json\s*(;|$)/i.test(c.req.header('content-type') ?? '')) return c.json({ error: 'invalid_request' }, 415);
  try {
    await c.req.json();
  } catch {
    return c.json({ error: 'invalid_request' }, 400);
  }
  await next();
});

harnessApi.openapi(
  createRoute({
    method: 'post',
    path: '/resolve',
    summary: 'How installed items stand now',
    description:
      "For what a client has installed (at most 100, by the items' ids): each item's status, its latest version, and the installed revision as it stands now, with a hash that changes when anything a person agreed to has. Never cached. Anything not out, private or unknown answers `unavailable`, with nothing else.",
    request: { body: { required: true, content: { 'application/json': { schema: S.ResolveRequest } } } },
    responses: {
      200: json(S.ResolveResponse, 'One answer per item, in the order asked'),
      400: json(S.ErrorBody, 'Not a list this takes'),
      413: json(S.ErrorBody, 'Too long'),
      415: json(S.ErrorBody, 'Not JSON'),
    },
  }),
  async (c) => c.json({ items: await resolveInstalled(c.env.HARNESS_DB, c.req.valid('json').installed) }, 200, { 'Cache-Control': 'no-store' }),
);

harnessApi.openapi(
  createRoute({
    method: 'get',
    path: '/items/{publisher}/{name}/readme',
    summary: "An item's description, as HTML",
    description: 'Rendered from Markdown when the version was made: no raw HTML, scripts, frames, forms or images; links marked as user content.',
    request: { params: Ref },
    responses: { 200: { content: { 'text/html': { schema: z.string() } }, description: 'An HTML fragment' }, 404: notFound },
  }),
  async (c) => {
    const { publisher, name } = c.req.valid('param');
    const key = await readmeKey(c.env.HARNESS_DB, publisher, name);
    const object = key ? await c.env.HARNESS_FILES.get(key) : null;
    if (!object) return c.json({ error: 'not_found' }, 404);
    return c.body(await object.text(), 200, {
      'Content-Type': 'text/html; charset=utf-8',
      // a fragment, never a page of this site: if opened directly, it can do nothing
      'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'",
    });
  },
);

harnessApi.openapi(
  createRoute({
    method: 'get',
    path: '/items/{publisher}/{name}/releases',
    summary: "A plugin's releases",
    description: 'Plugins only: its releases as its repository published them, newest first, with the members each changed.',
    request: { params: Ref },
    responses: { 200: json(z.object({ releases: z.array(S.Release) }), 'Newest first'), 404: notFound },
  }),
  async (c) => {
    const { publisher, name } = c.req.valid('param');
    const releases = await getReleases(c.env.HARNESS_DB, publisher, name);
    return releases ? c.json({ releases }, 200) : c.json({ error: 'not_found' }, 404);
  },
);

harnessApi.openapi(
  createRoute({
    method: 'get',
    path: '/items/{publisher}/{name}/releases/{version}/notes',
    summary: "A release's notes, as HTML",
    description: 'Rendered from its Markdown when it was read: no raw HTML, scripts, frames, forms or images; links marked as user content.',
    request: { params: Ref.extend({ version: z.string().max(64).openapi({ param: { name: 'version', in: 'path' }, example: '7.0.2' }) }) },
    responses: { 200: { content: { 'text/html': { schema: z.string() } }, description: 'An HTML fragment' }, 404: notFound },
  }),
  async (c) => {
    const { publisher, name, version } = c.req.valid('param');
    const key = await releaseNotesKey(c.env.HARNESS_DB, publisher, name, version);
    const object = key ? await c.env.HARNESS_FILES.get(key) : null;
    if (!object) return c.json({ error: 'not_found' }, 404);
    return c.body(await object.text(), 200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'",
    });
  },
);

harnessApi.openapi(
  createRoute({
    method: 'get',
    path: '/items/{publisher}/{name}/prompt',
    summary: "A prompt's text",
    description: 'Prompts only: the text to use, as plain text (what copying it gives).',
    request: { params: Ref },
    responses: { 200: { content: { 'text/plain': { schema: z.string() } }, description: 'The prompt' }, 404: notFound },
  }),
  async (c) => {
    const { publisher, name } = c.req.valid('param');
    const text = await promptText(c.env.HARNESS_DB, publisher, name);
    if (text === null) return c.json({ error: 'not_found' }, 404);
    return c.text(text, 200, { 'Content-Security-Policy': 'sandbox' });
  },
);

harnessApi.openapi(
  createRoute({
    method: 'get',
    path: '/publishers/{publisher}',
    summary: 'A publisher',
    request: { params: Ref.pick({ publisher: true }) },
    responses: { 200: json(S.PublisherInfo, 'The publisher'), 404: notFound },
  }),
  async (c) => {
    const p = await getPublisher(c.env.HARNESS_DB, c.req.valid('param').publisher);
    return p ? c.json(p, 200) : c.json({ error: 'not_found' }, 404);
  },
);

/**
 * Files and archives, named by their SHA-256, so kept for good by everyone.
 * Always downloads, never pages: uploaded content must not run as part of
 * spacering.net (docs: section 7).
 */
async function serveFile(c: C, key: string, type: string, filename?: string) {
  const object = await c.env.HARNESS_FILES.get(key);
  if (!object) return c.json({ error: 'not_found' }, 404);
  return c.body(object.body, 200, {
    'Content-Type': type,
    'Content-Disposition': filename ? `attachment; filename="${filename}"` : 'attachment',
    'Content-Security-Policy': 'sandbox',
    'Cache-Control': 'public, max-age=31536000, immutable',
    ETag: object.httpEtag,
  });
}

const Sha = z.string().regex(/^[0-9a-f]{64}$/);

harnessApi.openapi(
  createRoute({
    method: 'get',
    path: '/archives/{file}',
    summary: 'A package, as a zip',
    request: { params: z.object({ file: z.string().regex(/^[0-9a-f]{64}\.zip$/).openapi({ param: { name: 'file', in: 'path' } }) }) },
    responses: { 200: { content: { 'application/zip': { schema: z.string().openapi({ format: 'binary' }) } }, description: 'The zip' }, 404: notFound },
  }),
  async (c) => {
    const { file } = c.req.valid('param');
    // a staged version's (a plugin's, not yet made current) is no package to anyone yet
    const out = await c.env.HARNESS_DB.prepare("SELECT 1 AS ok FROM item_versions WHERE archive_sha256 = ?1 AND status != 'staged' LIMIT 1").bind(file.slice(0, 64)).first();
    return out ? serveFile(c, `archives/${file}`, 'application/zip', file) : c.json({ error: 'not_found' }, 404);
  },
);

harnessApi.openapi(
  createRoute({
    method: 'get',
    path: '/blobs/{sha256}',
    summary: 'One file, by its hash',
    request: { params: z.object({ sha256: Sha.openapi({ param: { name: 'sha256', in: 'path' } }) }) },
    responses: { 200: { content: { 'application/octet-stream': { schema: z.string().openapi({ format: 'binary' }) } }, description: 'The bytes' }, 404: notFound },
  }),
  async (c) => {
    const { sha256 } = c.req.valid('param');
    const out = await c.env.HARNESS_DB
      .prepare("SELECT 1 AS ok FROM version_files f JOIN item_versions v ON v.id = f.version_id WHERE f.sha256 = ?1 AND v.status != 'staged' LIMIT 1")
      .bind(sha256)
      .first();
    return out ? serveFile(c, `blobs/${sha256}`, 'application/octet-stream') : c.json({ error: 'not_found' }, 404);
  },
);

harnessApi.openapi(
  createRoute({
    method: 'get',
    path: '/media/{file}',
    summary: 'A picture, by its hash',
    description: "Pictures of items' results, copied here from their sources: WebP, PNG, JPEG or GIF only, told by their bytes.",
    request: { params: z.object({ file: z.string().regex(/^[0-9a-f]{64}\.(webp|png|jpg|gif)$/).openapi({ param: { name: 'file', in: 'path' } }) }) },
    responses: { 200: { content: { 'image/webp': { schema: z.string().openapi({ format: 'binary' }) } }, description: 'The picture' }, 404: notFound },
  }),
  async (c) => {
    const object = await c.env.HARNESS_FILES.get(`media/${c.req.valid('param').file.slice(0, 64)}`);
    const type = object?.httpMetadata?.contentType ?? '';
    // only pictures kept by the media job are served, and only as what their bytes showed them to be
    if (!object || !MEDIA_TYPES[type]) return c.json({ error: 'not_found' }, 404);
    return c.body(object.body, 200, {
      'Content-Type': type,
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'public, max-age=31536000, immutable',
      ETag: object.httpEtag,
    });
  },
);

harnessApi.doc31('/openapi.json', {
  openapi: '3.1.0',
  info: {
    title: 'Harness API',
    version: '1',
    description: 'Skills, MCP servers, prompts, assistants, connectors, plugins and Codeg extensions: browse, search and install. https://spacering.net/harness/',
  },
  servers: [{ url: '/api/harness/v1' }],
});
