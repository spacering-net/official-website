/**
 * Relay hosting's cryptography, on WebCrypto alone: the encodings of Codeg's
 * relay protocol (docs/relay-protocol.md in Codeg, sections 1 and 8), a
 * host's proof that it holds its key, and the relay tokens SpaceRing signs
 * with the keys in the RELAY_SIGNING_KEYS secret.
 */

const encoder = new TextEncoder();

/** Base64url without padding (RFC 4648 section 5). */
export function b64u(bytes: Uint8Array): string {
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * The bytes of a base64url value of exactly `length` bytes, or null. Padding,
 * other characters and a non-canonical last character are refused, so every
 * value has one spelling.
 */
export function fromB64u(value: unknown, length: number): Uint8Array | null {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]*$/.test(value) || value.length !== Math.ceil((length * 4) / 3)) return null;
  let text: string;
  try {
    text = atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4));
  } catch {
    return null;
  }
  const bytes = Uint8Array.from(text, (ch) => ch.charCodeAt(0));
  return bytes.length === length && b64u(bytes) === value ? bytes : null;
}

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

/** RFC 4648 base32, lowercase, without padding. */
export function base32(bytes: Uint8Array): string {
  let out = '';
  let bits = 0;
  let value = 0;
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

/** A host's ID: base32lower(SHA-256(its Ed25519 public key)[0..16]), 26 characters. */
export const HOST_ID = /^[a-z2-7]{26}$/;
export async function hostId(publicKey: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', publicKey));
  return base32(digest.slice(0, 16));
}

/**
 * Whether `signature` is the host key's signature of a registration:
 * "codeg-relay/register\n" + SRN + "\n" + host ID + "\n" + ts, in UTF-8,
 * with the SRN and ts in decimal. A key that is not a valid point fails.
 */
export async function registrationSigned(publicKey: Uint8Array, srn: number, host: string, ts: number, signature: Uint8Array): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey('raw', publicKey, { name: 'Ed25519' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'Ed25519' }, key, signature, encoder.encode(`codeg-relay/register\n${srn}\n${host}\n${ts}`));
  } catch {
    return false;
  }
}

/**
 * Whether `signature` binds a host's Noise static key to its identity: the
 * host key's Ed25519 signature over UTF-8 "codeg-relay/noise\n" followed by
 * the raw 32-byte X25519 key (the protocol's section 9.2, the same check a
 * device makes on the handshake's msg2).
 */
export async function noiseBound(publicKey: Uint8Array, noiseKey: Uint8Array, signature: Uint8Array): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey('raw', publicKey, { name: 'Ed25519' }, false, ['verify']);
    const context = encoder.encode('codeg-relay/noise\n');
    const message = new Uint8Array(context.length + noiseKey.length);
    message.set(context);
    message.set(noiseKey, context.length);
    return await crypto.subtle.verify({ name: 'Ed25519' }, key, signature, message);
  } catch {
    return false;
  }
}

/**
 * The X25519 public keys of small order (the protocol's vectors
 * `x25519LowOrder`), less their top bit, which X25519 ignores: 0 and 1, the
 * two points of order 8, and p - 1, p, p + 1 written without reduction.
 * Every Diffie-Hellman with one of them gives zero, whatever the other key.
 */
const SMALL_ORDER = [
  '0000000000000000000000000000000000000000000000000000000000000000',
  '0100000000000000000000000000000000000000000000000000000000000000',
  'e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800',
  '5f9c95bca3508c24b1d0b1559c83ef5b04445cc4581c8e86d8224eddd09f1157',
  'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  'edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  'eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
];

/** Whether a 32-byte X25519 public key is one of small order, with its top bit set or not. */
export function smallOrder(key: Uint8Array): boolean {
  const masked = Uint8Array.from(key, (byte, i) => (i === 31 ? byte & 0x7f : byte));
  const text = Array.from(masked, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return SMALL_ORDER.includes(text);
}

// ------------------------------------------------------------- signing keys

/**
 * A relay signing key. `next` is published ahead of its use, `active` signs,
 * `retiring` stays published until the last token it signed has expired
 * (api/relay/README.md).
 */
export interface SigningKey {
  kid: string;
  status: 'active' | 'next' | 'retiring';
  /** the public key, base64url */
  x: string;
  /** the private key, base64url */
  d: string;
}

/** The public half of a key, as the JWKS publishes it. */
export interface PublicJwk {
  kty: 'OKP';
  crv: 'Ed25519';
  x: string;
  kid: string;
  alg: 'EdDSA';
  use: 'sig';
}

const STATUSES = ['active', 'next', 'retiring'];

/**
 * The keys in RELAY_SIGNING_KEYS: a JSON array of Ed25519 private JWKs, each
 * with a `kid` and a `status`, exactly one of them active. Throws on anything
 * else: a half-configured key set must not sign or publish.
 */
export function signingKeys(raw: unknown): SigningKey[] {
  if (typeof raw !== 'string' || !raw) throw new Error('RELAY_SIGNING_KEYS is not set');
  const list: unknown = JSON.parse(raw);
  if (!Array.isArray(list)) throw new Error('RELAY_SIGNING_KEYS is not an array');
  const keys = list.map((item: unknown): SigningKey => {
    const k = (item ?? {}) as Record<string, unknown>;
    if (k.kty !== 'OKP' || k.crv !== 'Ed25519' || !fromB64u(k.x, 32) || !fromB64u(k.d, 32)) throw new Error('RELAY_SIGNING_KEYS holds a key that is not an Ed25519 private JWK');
    if (typeof k.kid !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(k.kid)) throw new Error('RELAY_SIGNING_KEYS holds a key without a valid kid');
    if (typeof k.status !== 'string' || !STATUSES.includes(k.status)) throw new Error('RELAY_SIGNING_KEYS holds a key without a valid status');
    return { kid: k.kid, status: k.status as SigningKey['status'], x: k.x as string, d: k.d as string };
  });
  if (new Set(keys.map((k) => k.kid)).size !== keys.length) throw new Error('RELAY_SIGNING_KEYS repeats a kid');
  if (keys.filter((k) => k.status === 'active').length !== 1) throw new Error('RELAY_SIGNING_KEYS needs exactly one active key');
  return keys;
}

/** The JWKS: the public half of every key, the one in use, the next and the retiring. */
export function jwks(keys: SigningKey[]): { keys: PublicJwk[] } {
  return { keys: keys.map((k) => ({ kty: 'OKP', crv: 'Ed25519', x: k.x, kid: k.kid, alg: 'EdDSA', use: 'sig' })) };
}

/** A compact JWS of `claims`, signed EdDSA with the active key (header alg, kid, typ JWT). */
export async function signToken(keys: SigningKey[], claims: Record<string, unknown>): Promise<string> {
  const active = keys.find((k) => k.status === 'active');
  if (!active) throw new Error('no active relay signing key');
  // only the key's own members: importKey would refuse an `alg` it spells otherwise
  const key = await crypto.subtle.importKey('jwk', { kty: 'OKP', crv: 'Ed25519', x: active.x, d: active.d }, { name: 'Ed25519' }, false, ['sign']);
  const part = (value: unknown) => b64u(encoder.encode(JSON.stringify(value)));
  const input = `${part({ alg: 'EdDSA', kid: active.kid, typ: 'JWT' })}.${part(claims)}`;
  const signature = new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, key, encoder.encode(input)));
  return `${input}.${b64u(signature)}`;
}
