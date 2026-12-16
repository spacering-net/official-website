import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createPublicKey, verify } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { jwks, signingKeys, signToken } from '../../api/relay/keys.ts';

const keyScript = new URL('../../scripts/relay-signing-key.mjs', import.meta.url).pathname;
const planScript = new URL('../../scripts/relay-plan.mjs', import.meta.url).pathname;
const run = (script, args) => execFileSync(process.execPath, [script, ...args], { encoding: 'utf8' });
const fails = (script, args) => spawnSync(process.execPath, [script, ...args]).status !== 0;

test('signing keys: a first key, a next one, its promotion and the old one dropped, in a restricted file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-keys-'));
  try {
    const file = join(dir, 'keys.json');
    const read = () => JSON.parse(readFileSync(file, 'utf8'));
    const shown = run(keyScript, ['new', '--file', file]);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    const [first] = read();
    assert.equal(first.status, 'active');
    assert.ok(!shown.includes(first.d), 'the private key is never printed');
    run(keyScript, ['new', '--file', file]);
    const [, second] = read();
    assert.equal(second.status, 'next', 'a later key waits to be promoted');
    assert.ok(fails(keyScript, ['new', '--file', file]), 'one next key at a time');
    assert.ok(fails(keyScript, ['promote', '--file', file, '--kid', first.kid]), 'only a next key is promoted');
    // the file as it stands is what the Worker takes
    assert.deepEqual(jwks(signingKeys(readFileSync(file, 'utf8'))).keys.map((k) => k.kid), [first.kid, second.kid]);
    run(keyScript, ['promote', '--file', file, '--kid', second.kid]);
    assert.deepEqual(read().map((k) => k.status), ['retiring', 'active']);
    assert.ok(fails(keyScript, ['drop', '--file', file, '--kid', second.kid]), 'only a retiring key is dropped');
    run(keyScript, ['drop', '--file', file, '--kid', first.kid]);
    const keys = signingKeys(readFileSync(file, 'utf8'));
    assert.deepEqual(keys.map((k) => k.kid), [second.kid]);
    assert.ok(!run(keyScript, ['show', '--file', file]).includes(second.d));

    // a token it signs verifies with the published key
    const token = await signToken(keys, { sub: '10000' });
    const [head, payload, signature] = token.split('.');
    const [published] = jwks(keys).keys;
    assert.ok(verify(null, Buffer.from(`${head}.${payload}`), createPublicKey({ key: { kty: published.kty, crv: published.crv, x: published.x }, format: 'jwk' }), Buffer.from(signature, 'base64url')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('relay plans: the SQL for a tier, checked arguments, nothing applied without --apply', () => {
  const paid = run(planScript, ['--srn', '10000', '--tier', 'paid', '--limits', '{"hosts":20}']);
  assert.match(paid, /INSERT INTO relay_plans \(user_id, tier, limits, updated_at\) SELECT id, 'paid', '\{"hosts":20\}', /);
  assert.match(paid, /WHERE number = 10000/);
  assert.match(paid, /ON CONFLICT \(user_id\) DO UPDATE/);
  assert.match(paid, /Not applied/);
  assert.match(run(planScript, ['--srn', '10000', '--tier', 'free']), /DELETE FROM relay_plans WHERE user_id = \(SELECT id FROM users WHERE number = 10000\);/);
  for (const args of [
    ['--tier', 'paid'],
    ['--srn', '999', '--tier', 'paid'],
    ['--srn', '10000', '--tier', 'gold'],
    ['--srn', '10000', '--tier', 'paid', '--limits', '{"hosts":-1}'],
    ['--srn', '10000', '--tier', 'paid', '--limits', '{"speed":1}'],
    ['--srn', '10000', '--tier', 'paid', '--limits', '[]'],
  ]) {
    assert.ok(fails(planScript, args), args.join(' '));
  }
});
