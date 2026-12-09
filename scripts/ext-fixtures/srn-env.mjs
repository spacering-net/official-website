// The Worker's bindings for the local SRN of Codeg's end-to-end tests (Codeg's extensions plan §11.5 FX):
// the Harness database as a SQLite file (node:sqlite, every Harness migration applied when it is new),
// R2 buckets as directories, the queue and the rate limiter as stand-ins, and the switches of
// wrangler.jsonc with extensions on. The same shapes as tests/harness/env.mjs, kept on disk so a seeded
// state outlives the process (scripts/ext-fixtures/seed.mjs writes it, serve.mjs serves it).
//
// Run with the repository's TypeScript loader: node --import ./tests/harness/register.mjs …
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { D1 } from '../../tests/harness/env.mjs';

const MIGRATIONS = new URL('../../db/harness/', import.meta.url);

/** The database file of a state directory. */
export const databaseFile = (state) => join(state, 'harness.sqlite');

/**
 * D1 on the SQLite file `file`: tests/harness/env.mjs's D1 (statements, all-or-nothing batches), on disk.
 * A new file gets every Harness migration; `fresh` deletes the file first.
 */
export function openD1(file, { fresh = false } = {}) {
  if (fresh) for (const f of [file, `${file}-wal`, `${file}-shm`, `${file}-journal`]) rmSync(f, { force: true });
  mkdirSync(dirname(file), { recursive: true });
  const isNew = !existsSync(file);
  const d1 = Object.create(D1.prototype);
  d1.sqlite = new DatabaseSync(file);
  d1.sqlite.exec('PRAGMA foreign_keys = ON');
  d1.beforeBatch = null;
  if (isNew) {
    for (const f of readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort()) d1.sqlite.exec(readFileSync(new URL(f, MIGRATIONS), 'utf8'));
  }
  return d1;
}

/** Bytes of what R2's put takes: text, an ArrayBuffer or a view of one, a stream or a Blob. */
async function bytesOf(data) {
  if (typeof data === 'string') return Buffer.from(data, 'utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  return Buffer.from(await new Response(data).arrayBuffer());
}

/** An R2 bucket as a directory: a key's `/`-separated parts are the path under it. */
export class FileR2 {
  constructor(dir) {
    this.dir = dir;
    mkdirSync(dir, { recursive: true });
  }
  path(key) {
    const parts = String(key).split('/');
    if (parts.some((p) => p === '' || p === '.' || p === '..')) throw new Error(`not a key this bucket keeps: ${key}`);
    return join(this.dir, ...parts);
  }
  async head(key) {
    return existsSync(this.path(key)) ? { key } : null;
  }
  async put(key, data) {
    const path = this.path(key);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, await bytesOf(data));
    return { key };
  }
  async delete(keys) {
    for (const key of [keys].flat()) rmSync(this.path(key), { force: true });
  }
  async get(key) {
    const path = this.path(key);
    if (!existsSync(path)) return null;
    const bytes = readFileSync(path);
    return {
      key,
      size: bytes.length,
      body: bytes,
      httpEtag: `"${createHash('sha256').update(bytes).digest('hex').slice(0, 32)}"`,
      text: async () => bytes.toString('utf8'),
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    };
  }
}

/**
 * The bindings and variables of the Worker for the state directory `state` (wrangler.jsonc's vars with
 * HARNESS_EXTENSIONS on). `fresh` starts the database over.
 */
export function fixtureEnv(state, { fresh = false } = {}) {
  return {
    HARNESS_DB: openD1(databaseFile(state), { fresh }),
    HARNESS_FILES: new FileR2(join(state, 'r2', 'harness')),
    MEDIA: new FileR2(join(state, 'r2', 'media')),
    HARNESS_JOBS: { send: async () => {}, sendBatch: async () => {} },
    HARNESS_LIMIT: { limit: async () => ({ success: true }) },
    GITHUB_TOKEN: '',
    SITE_URL: 'http://127.0.0.1',
    HARNESS_REVIEW: 'off',
    HARNESS_PLUGINS: 'on',
    HARNESS_EXTENSIONS: 'on',
  };
}
