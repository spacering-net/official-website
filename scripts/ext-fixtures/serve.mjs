#!/usr/bin/env node
// Serves the Harness API of the local SRN of Codeg's end-to-end tests (Codeg's extensions plan §11.5 FX):
// this repository's own `harnessApi` under /api/harness/v1, on Node's HTTP server, over the state
// scripts/ext-fixtures/seed.mjs wrote. The equivalent of `wrangler dev` for what Codeg calls (the
// catalog, /config, install info, /resolve, archives and files); nothing else of the site is served.
// A debug build of Codeg reaches it through CODEG_SRN_ORIGIN=http://127.0.0.1:<port> (http only for
// loopback, codeg-harness harness/origin.rs).
//
//   node --import ./tests/harness/register.mjs scripts/ext-fixtures/serve.mjs --state <dir> [--port 47315] [--host 127.0.0.1]
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Hono } from 'hono';
import { harnessApi } from '../../api/harness/routes.ts';
import { databaseFile, fixtureEnv } from './srn-env.mjs';

/** The site's routes this serves: the Harness API at its path. */
export function fixtureApp() {
  const app = new Hono();
  app.route('/api/harness/v1', harnessApi);
  app.notFound((c) => c.json({ error: 'not_found' }, 404));
  return app;
}

/** Reads a Node request into a fetch Request. */
async function toRequest(req, origin) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) for (const v of value) headers.append(name, v);
    else if (value !== undefined) headers.set(name, value);
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = req.method === 'GET' || req.method === 'HEAD' || !chunks.length ? undefined : Buffer.concat(chunks);
  return new Request(new URL(req.url ?? '/', origin), { method: req.method, headers, body });
}

/**
 * Serves the state directory `state` (seeded first: a missing database is an error). Resolves to
 * `{ server, origin, close }` once listening; `port` 0 takes any free port.
 */
export async function startServer({ state, port = 47315, host = '127.0.0.1', log = () => {} }) {
  if (!existsSync(databaseFile(state))) throw new Error(`no ${databaseFile(state)}: run scripts/ext-fixtures/seed.mjs first`);
  const env = fixtureEnv(state);
  const app = fixtureApp();
  let origin = `http://${host}:${port}`;
  const server = createServer(async (req, res) => {
    let status = 500;
    try {
      const response = await app.fetch(await toRequest(req, origin), env);
      const body = Buffer.from(await response.arrayBuffer());
      const headers = {};
      response.headers.forEach((value, name) => {
        if (name !== 'content-length' && name !== 'transfer-encoding') headers[name] = value;
      });
      headers['content-length'] = String(body.length);
      status = response.status;
      res.writeHead(status, headers);
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch (err) {
      const body = Buffer.from(JSON.stringify({ error: 'internal', message: String(err?.message ?? err) }));
      res.writeHead(500, { 'content-type': 'application/json', 'content-length': String(body.length) });
      res.end(body);
    }
    log(`${req.method} ${req.url} → ${status}`);
  });
  await new Promise((done, failed) => {
    server.once('error', failed);
    server.listen(port, host, done);
  });
  origin = `http://${host}:${server.address().port}`;
  const close = () =>
    new Promise((done) => {
      server.close(() => {
        env.HARNESS_DB.sqlite.close();
        done();
      });
    });
  return { server, origin, close };
}

async function main() {
  const { values } = parseArgs({
    options: {
      state: { type: 'string' },
      port: { type: 'string', default: '47315' },
      host: { type: 'string', default: '127.0.0.1' },
    },
  });
  if (!values.state) {
    process.stderr.write('usage: serve.mjs --state <dir> [--port 47315] [--host 127.0.0.1]\n');
    process.exit(2);
  }
  const log = (line) => process.stdout.write(`${new Date().toISOString()} [srn] ${line}\n`);
  let running;
  try {
    running = await startServer({ state: resolve(values.state), port: Number(values.port), host: values.host, log });
  } catch (err) {
    process.stderr.write(`serve: ${err.message}\n`);
    process.exit(1);
  }
  log(`Harness API at ${running.origin}/api/harness/v1 (Codeg: CODEG_SRN_ORIGIN=${running.origin})`);
  const stop = () => {
    log('stopping');
    running.close().then(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
