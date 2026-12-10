/**
 * JSON read as Codeg reads a manifest: serde_json 1.0.157 into a
 * `serde_json::Value` (Codeg's Cargo.lock; no `float_roundtrip`, no
 * `arbitrary_precision` anywhere in its build). Where that differs from
 * JSON.parse, this does what serde_json does, so the values (and the grant
 * set and consent fingerprint computed over them) are Codeg's, and what
 * Codeg cannot read is not taken either:
 *
 * - a number is read by serde_json's fast path (de.rs parse_integer and on):
 *   the first digits that fit in a u64, then that integer converted to a
 *   double and multiplied or divided by a power of ten, which is not always
 *   the double nearest the text (`1e-23` is 1.0000000000000001e-23); a
 *   number whose magnitude is too large is an error (`1e400`), never
 *   infinity;
 * - a number written with a fraction or an exponent, or an integer beyond
 *   the u64/i64 range, or `-0`, is a float (`Number::is_f64`), which an
 *   integer field (`u32`) does not take: those are `floats`, by JSON pointer;
 * - at most 127 nested arrays and objects (serde_json's recursion limit);
 * - a `\u` escape of a lone surrogate is an error.
 *
 * Errors are thrown as SerdeJsonError with serde_json's message.
 */

export class SerdeJsonError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SerdeJsonError';
  }
}

export interface SerdeJson {
  value: unknown;
  /** JSON pointers of the numbers serde_json reads as floats */
  floats: Set<string>;
}

const U64_MAX = 18446744073709551615n;
const I32_MAX = 2147483647;
const I32_MIN = -2147483648;
/** de.rs POW10: 1e0 … 1e308, each the double nearest it (as Rust's literals are) */
const POW10 = Array.from({ length: 309 }, (_, i) => Number(`1e${i}`));
/** de.rs `overflow!(a * 10 + b, c)` */
const overflowsU64 = (a: bigint, b: bigint) => a >= U64_MAX / 10n && (a > U64_MAX / 10n || b > U64_MAX % 10n);
const overflowsI32 = (a: number, b: number) => a >= Math.trunc(I32_MAX / 10) && (a > Math.trunc(I32_MAX / 10) || b > I32_MAX % 10);
const saturateI32 = (n: number) => Math.min(I32_MAX, Math.max(I32_MIN, n));
const seg = (s: string) => s.replace(/~/g, '~0').replace(/\//g, '~1');

export function readSerdeJson(text: string): SerdeJson {
  let at = 0;
  let line = 1;
  let column = 0;
  let depth = 128;
  const floats = new Set<string>();

  const fail = (message: string): never => {
    throw new SerdeJsonError(`${message} at line ${line} column ${column}`);
  };
  const peek = () => (at < text.length ? text[at] : null);
  const next = () => {
    if (at >= text.length) return null;
    const c = text[at++];
    if (c === '\n') {
      line += 1;
      column = 0;
    } else column += 1;
    return c;
  };
  const isDigit = (c: string | null): c is string => c !== null && c >= '0' && c <= '9';
  const skipSpace = () => {
    for (let c = peek(); c === ' ' || c === '\n' || c === '\t' || c === '\r'; c = peek()) next();
  };

  // --- numbers (de.rs; the paths without float_roundtrip)

  const fromParts = (positive: boolean, significand: bigint, exponent: number): number => {
    let f = Number(significand);
    for (;;) {
      const abs = Math.abs(exponent);
      if (abs < POW10.length) {
        if (exponent >= 0) {
          f *= POW10[abs];
          if (!Number.isFinite(f)) fail('number out of range');
        } else f /= POW10[abs];
        break;
      }
      if (f === 0) break;
      if (exponent >= 0) fail('number out of range');
      f /= 1e308;
      exponent += 308;
    }
    return positive ? f : -f;
  };
  const exponentOverflow = (positive: boolean, zeroSignificand: boolean, positiveExp: boolean): number => {
    if (!zeroSignificand && positiveExp) fail('number out of range');
    while (isDigit(peek())) next();
    return positive ? 0 : -0;
  };
  const parseExponent = (positive: boolean, significand: bigint, startingExp: number): number => {
    next();
    let positiveExp = true;
    if (peek() === '+') next();
    else if (peek() === '-') {
      next();
      positiveExp = false;
    }
    const first = next();
    if (first === null) fail('EOF while parsing a value');
    if (!isDigit(first)) fail('invalid number');
    let exp = Number(first);
    for (let c = peek(); isDigit(c); c = peek()) {
      next();
      const digit = Number(c);
      if (overflowsI32(exp, digit)) return exponentOverflow(positive, significand === 0n, positiveExp);
      exp = exp * 10 + digit;
    }
    return fromParts(positive, significand, saturateI32(positiveExp ? startingExp + exp : startingExp - exp));
  };
  const decimalOverflow = (positive: boolean, significand: bigint, exponent: number): number => {
    while (isDigit(peek())) next();
    return peek() === 'e' || peek() === 'E' ? parseExponent(positive, significand, exponent) : fromParts(positive, significand, exponent);
  };
  const parseDecimal = (positive: boolean, significand: bigint, exponentBefore: number): number => {
    next();
    let exponentAfter = 0;
    for (let c = peek(); isDigit(c); c = peek()) {
      const digit = BigInt(c);
      if (overflowsU64(significand, digit)) return decimalOverflow(positive, significand, exponentBefore + exponentAfter);
      next();
      significand = significand * 10n + digit;
      exponentAfter -= 1;
    }
    if (exponentAfter === 0) fail(peek() === null ? 'EOF while parsing a value' : 'invalid number');
    const exponent = exponentBefore + exponentAfter;
    return peek() === 'e' || peek() === 'E' ? parseExponent(positive, significand, exponent) : fromParts(positive, significand, exponent);
  };
  const parseLongInteger = (positive: boolean, significand: bigint): number => {
    let exponent = 0;
    for (;;) {
      const c = peek();
      if (isDigit(c)) {
        next();
        exponent += 1;
      } else if (c === '.') return parseDecimal(positive, significand, exponent);
      else if (c === 'e' || c === 'E') return parseExponent(positive, significand, exponent);
      else return fromParts(positive, significand, exponent);
    }
  };
  /** parse_integer and parse_number: the value, and whether serde_json holds it as a float */
  const parseNumber = (): { value: number; float: boolean } => {
    let positive = true;
    if (peek() === '-') {
      next();
      positive = false;
    }
    const first = next();
    if (first === null) fail('EOF while parsing a value');
    let significand = 0n;
    if (first === '0') {
      if (isDigit(peek())) fail('invalid number');
    } else if (isDigit(first)) {
      significand = BigInt(first);
      for (let c = peek(); isDigit(c); c = peek()) {
        const digit = BigInt(c);
        if (overflowsU64(significand, digit)) return { value: parseLongInteger(positive, significand), float: true };
        next();
        significand = significand * 10n + digit;
      }
    } else fail('invalid number');
    const c = peek();
    if (c === '.') return { value: parseDecimal(positive, significand, 0), float: true };
    if (c === 'e' || c === 'E') return { value: parseExponent(positive, significand, 0), float: true };
    if (positive) return { value: Number(significand), float: false };
    // `-0`, and below i64's range, are floats
    const neg = BigInt.asIntN(64, -BigInt.asIntN(64, significand));
    return neg >= 0n ? { value: -Number(significand), float: true } : { value: Number(neg), float: false };
  };

  // --- strings (read.rs parse_str with validation: no lone surrogates)

  const hex4 = (): number => {
    let n = 0;
    for (let i = 0; i < 4; i++) {
      const c = next();
      if (c === null) fail('EOF while parsing a string');
      const d = parseInt(c!, 16);
      if (!/^[0-9A-Fa-f]$/.test(c!)) fail('invalid escape');
      n = n * 16 + d;
    }
    return n;
  };
  const simple: Record<string, string> = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
  const parseString = (): string => {
    next();
    // runs between escapes are copied whole, and pieces are joined every
    // few thousand: building the value a character at a time costs a heap
    // node per character (a 5 MiB value grew the heap by 165 MiB)
    const chunks: string[] = [];
    let parts: string[] = [];
    for (;;) {
      if (parts.length >= 4096) {
        chunks.push(parts.join(''));
        parts = [];
      }
      const start = at;
      let code = 0;
      while (at < text.length && (code = text.charCodeAt(at)) !== 0x22 && code !== 0x5c && code >= 0x20) at += 1;
      if (at > start) {
        parts.push(text.slice(start, at));
        column += at - start;
      }
      const c = next();
      if (c === null) fail('EOF while parsing a string');
      if (c === '"') {
        if (chunks.length === 0 && parts.length === 1) return parts[0];
        chunks.push(parts.join(''));
        return chunks.join('');
      }
      if (c === '\\') {
        const e = next();
        if (e === null) fail('EOF while parsing a string');
        if (e !== 'u') {
          if (!Object.hasOwn(simple, e!)) fail('invalid escape');
          parts.push(simple[e!]);
          continue;
        }
        const n = hex4();
        if (n >= 0xdc00 && n <= 0xdfff) fail('lone leading surrogate in hex escape');
        if (n < 0xd800 || n > 0xdbff) {
          parts.push(String.fromCharCode(n));
          continue;
        }
        if (next() !== '\\' || next() !== 'u') fail('unexpected end of hex escape');
        const n2 = hex4();
        if (n2 < 0xdc00 || n2 > 0xdfff) fail('lone leading surrogate in hex escape');
        parts.push(String.fromCharCode(n, n2));
        continue;
      }
      fail('control character (\\u0000-\\u001F) found while parsing a string');
    }
  };

  // --- values

  const parseValue = (pointer: string): unknown => {
    skipSpace();
    const c = peek();
    if (c === null) fail('EOF while parsing a value');
    if (c === '"') return parseString();
    if (c === '-' || isDigit(c)) {
      const n = parseNumber();
      if (n.float) floats.add(pointer);
      return n.value;
    }
    for (const [word, value] of [['null', null], ['true', true], ['false', false]] as const) {
      if (c === word[0]) {
        for (const w of word) if (next() !== w) fail('expected ident');
        return value;
      }
    }
    if (c === '[' || c === '{') {
      if (--depth === 0) fail('recursion limit exceeded');
      next();
      const v = c === '[' ? parseArray(pointer) : parseObject(pointer);
      depth += 1;
      return v;
    }
    return fail('expected value');
  };
  const parseArray = (pointer: string): unknown[] => {
    const out: unknown[] = [];
    skipSpace();
    if (peek() === ']') {
      next();
      return out;
    }
    for (;;) {
      out.push(parseValue(`${pointer}/${out.length}`));
      skipSpace();
      const c = next();
      if (c === ']') return out;
      if (c !== ',') fail(c === null ? 'EOF while parsing a list' : 'expected `,` or `]`');
      skipSpace();
      if (peek() === ']') fail('trailing comma');
    }
  };
  const parseObject = (pointer: string): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    skipSpace();
    if (peek() === '}') {
      next();
      return out;
    }
    for (;;) {
      skipSpace();
      if (peek() === null) fail('EOF while parsing an object');
      if (peek() !== '"') fail('key must be a string');
      const key = parseString();
      skipSpace();
      const colon = next();
      if (colon !== ':') fail(colon === null ? 'EOF while parsing an object' : 'expected `:`');
      const at = `${pointer}/${seg(key)}`;
      // a key read again replaces the value (serde_json's map), where the first one was
      if (Object.hasOwn(out, key)) for (const p of [...floats]) if (p === at || p.startsWith(`${at}/`)) floats.delete(p);
      Object.defineProperty(out, key, { value: parseValue(at), enumerable: true, writable: true, configurable: true });
      skipSpace();
      const c = next();
      if (c === '}') return out;
      if (c !== ',') fail(c === null ? 'EOF while parsing an object' : 'expected `,` or `}`');
      skipSpace();
      if (peek() === '}') fail('trailing comma');
    }
  };

  const value = parseValue('');
  skipSpace();
  if (at < text.length) fail('trailing characters');
  return { value, floats };
}
