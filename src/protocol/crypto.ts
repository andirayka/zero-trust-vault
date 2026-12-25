// The only file that touches noble directly, together with hpke.ts.
// docs/protocol.md says which key protects what.
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, concatBytes, hexToBytes, randomBytes, utf8ToBytes } from '@noble/hashes/utils.js';

export { bytesToHex, concatBytes, hexToBytes, randomBytes, utf8ToBytes };

const NONCE = 24;
const ZERO = new Uint8Array(1);

export type Domain = 'ztv/1/entry' | 'ztv/1/roster' | 'ztv/1/device-id' | 'ztv/1/compare' | 'ztv/1/code';

const framed = (domain: Domain, message: Uint8Array) => concatBytes(utf8ToBytes(domain), ZERO, message);

export const hash = (domain: Domain, message: Uint8Array) => sha256(framed(domain, message));
export const hashText = (domain: Domain, text: string) => bytesToHex(hash(domain, utf8ToBytes(text)));

export const derive = (secret: Uint8Array, label: string) =>
  hkdf(sha256, secret, undefined, utf8ToBytes(label), 32);

export const aad = (label: string, ...parts: (string | number)[]) => utf8ToBytes([`ztv/1/${label}`, ...parts].join('|'));

/** nonce, ciphertext and tag, as hex. */
export function seal(key: Uint8Array, plain: Uint8Array, data: Uint8Array): string {
  const nonce = randomBytes(NONCE);
  return bytesToHex(concatBytes(nonce, xchacha20poly1305(key, nonce, data).encrypt(plain)));
}

/** Throws when a single bit of the box, the key or the associated data differs. */
export function open(key: Uint8Array, box: string, data: Uint8Array): Uint8Array {
  const bytes = hexToBytes(box);
  return xchacha20poly1305(key, bytes.subarray(0, NONCE), data).decrypt(bytes.subarray(NONCE));
}

export type DeviceKeys = {
  id: string;
  sign: string;
  agree: string;
  signSecret: Uint8Array;
  agreeSecret: Uint8Array;
  local: Uint8Array;
};

export const deviceId = (sign: string, agree: string) =>
  bytesToHex(hash('ztv/1/device-id', concatBytes(hexToBytes(sign), hexToBytes(agree)))).slice(0, 32);

/** Everything a device owns comes from one 32-byte secret, so Keystore has one thing to protect. */
export function deviceKeys(secret: Uint8Array): DeviceKeys {
  const signSecret = derive(secret, 'ztv/1/sign');
  const agreeSecret = derive(secret, 'ztv/1/agree');
  const sign = bytesToHex(ed25519.getPublicKey(signSecret));
  const agree = bytesToHex(x25519.getPublicKey(agreeSecret));
  return { id: deviceId(sign, agree), sign, agree, signSecret, agreeSecret, local: derive(secret, 'ztv/1/local') };
}

/** Best effort: the engine may already have copied these bytes. See docs/threat-model.md. */
export function wipe(...arrays: Uint8Array[]) {
  for (const array of arrays) array.fill(0);
}

export const sign = (domain: Domain, text: string, secret: Uint8Array) =>
  bytesToHex(ed25519.sign(framed(domain, utf8ToBytes(text)), secret));

/** Strict RFC 8032 checks. noble accepts the looser ZIP-215 rules by default. */
export function verify(domain: Domain, text: string, signature: string, publicKey: string): boolean {
  try {
    return ed25519.verify(hexToBytes(signature), framed(domain, utf8ToBytes(text)), hexToBytes(publicKey), { zip215: false });
  } catch {
    return false;
  }
}
