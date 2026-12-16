import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

// Keeps the relay token signing keys (the secret RELAY_SIGNING_KEYS, a JSON
// array of Ed25519 private JWKs with a kid and a status) in a restricted file
// on this machine, one step of a rotation at a time (api/relay/README.md).
// It never touches the Worker: upload the file with
//   npx wrangler secret put RELAY_SIGNING_KEYS < <file>
// and print only public keys, never the private ones.
const USAGE = `Usage:
  node scripts/relay-signing-key.mjs new --file /secure/relay-keys.json      the first key (active), or a next one
  node scripts/relay-signing-key.mjs promote --file … --kid <next kid>      next → active, active → retiring
  node scripts/relay-signing-key.mjs drop --file … --kid <retiring kid>     remove a retired key
  node scripts/relay-signing-key.mjs show --file …                          the kids, statuses and public keys`;
const [command] = process.argv.slice(2);
const { values } = parseArgs({ args: process.argv.slice(3), options: { file: { type: 'string' }, kid: { type: 'string' } } });
if (!['new', 'promote', 'drop', 'show'].includes(command) || !values.file) throw new Error(USAGE);
const file = resolve(values.file);
const keys = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
if (!Array.isArray(keys)) throw new Error(`${file} does not hold a JSON array`);
const find = (status) => {
  const key = keys.find((k) => k.kid === values.kid);
  if (!values.kid || !key) throw new Error(`No key with kid ${values.kid ?? '(missing --kid)'}`);
  if (key.status !== status) throw new Error(`${key.kid} is ${key.status}, not ${status}`);
  return key;
};
const save = () => {
  // one line: wrangler takes the secret from standard input as it is
  writeFileSync(file, `${JSON.stringify(keys)}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
};

if (command === 'new') {
  if (keys.some((k) => k.status === 'next')) throw new Error('A next key is already waiting: promote it first.');
  const { privateKey } = generateKeyPairSync('ed25519');
  const { kty, crv, x, d } = privateKey.export({ format: 'jwk' });
  const day = new Date().toISOString().slice(0, 10).replaceAll('-', '');
  const kid = `relay-${day}-${randomBytes(3).toString('hex')}`;
  // The very first key signs at once; any later one is published first and
  // promoted an hour later at the earliest.
  const status = keys.some((k) => k.status === 'active') ? 'next' : 'active';
  keys.push({ kty, crv, x, d, kid, status });
  save();
  console.info(`Added ${kid} (${status}) to ${file}.`);
} else if (command === 'promote') {
  const next = find('next');
  for (const k of keys) if (k.status === 'active') k.status = 'retiring';
  next.status = 'active';
  save();
  console.info(`${next.kid} is now active; the previous key is retiring. Drop it no sooner than 6 hours 5 minutes after uploading this file (its last token's 6 hours, and 5 minutes to spare).`);
} else if (command === 'drop') {
  const gone = find('retiring');
  keys.splice(keys.indexOf(gone), 1);
  save();
  console.info(`Dropped ${gone.kid}.`);
}
for (const k of keys) console.info(`${k.kid}\t${k.status}\tx=${k.x}`);
if (command !== 'show') console.info(`\nNothing is deployed yet. Upload with: npx wrangler secret put RELAY_SIGNING_KEYS < ${file}`);
