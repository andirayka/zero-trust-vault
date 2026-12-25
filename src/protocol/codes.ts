// Codes that people read, type or scan.
import { bytesToHex, hash, randomBytes, utf8ToBytes } from './crypto.ts';
import { headsOf } from './state.ts';
import type { State } from './state.ts';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford base32: no I, L, O or U
export type CodeKind = 'pair' | 'recovery';

export const newCodeSecret = () => randomBytes(16);

/** Two characters that catch typing mistakes, and a pairing code typed as a recovery code. */
function check(kind: CodeKind, body: string): string {
  const digest = hash('ztv/1/code', utf8ToBytes(`${kind}|${body}`));
  return ALPHABET[digest[0]! & 31]! + ALPHABET[digest[1]! & 31]!;
}

export function writeCode(kind: CodeKind, secret: Uint8Array): string {
  // 128 bits padded with two zero bits to 130, which is 26 characters.
  let bits = BigInt(`0x${bytesToHex(secret)}`) << 2n;
  let body = '';
  for (let i = 0; i < 26; i++) {
    body = ALPHABET[Number(bits & 31n)]! + body;
    bits >>= 5n;
  }
  return (body + check(kind, body)).match(/.{4}/g)!.join('-');
}

/** Returns null for anything that is not exactly a code of this kind. */
export function readCode(kind: CodeKind, typed: string): Uint8Array | null {
  const text = typed.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  if (text.length !== 28 || [...text].some((c) => !ALPHABET.includes(c))) return null;
  const body = text.slice(0, 26);
  if (check(kind, body) !== text.slice(26)) return null;
  let bits = 0n;
  for (const c of body) bits = (bits << 5n) | BigInt(ALPHABET.indexOf(c));
  if ((bits & 3n) !== 0n) return null;
  const hex = (bits >> 2n).toString(16).padStart(32, '0');
  return Uint8Array.from(hex.match(/../g)!, (h) => parseInt(h, 16));
}

/** Same digits on two devices means the same roster and the same logs. */
export function compareCode(state: State): string {
  const heads = Object.entries(headsOf(state)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([id, head]) => [id, head.seq, head.hash]);
  const text = JSON.stringify([state.vault, state.roster.length, state.roster.at(-1)!.hash, heads]);
  const digest = bytesToHex(hash('ztv/1/compare', utf8ToBytes(text)).slice(0, 16));
  return (BigInt(`0x${digest}`) % 10n ** 20n).toString().padStart(20, '0').match(/.{4}/g)!.join(' ');
}
