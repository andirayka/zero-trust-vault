// RFC 9180 HPKE, base mode, one message:
// DHKEM(X25519, HKDF-SHA256) 0x0020, HKDF-SHA256 0x0001, ChaCha20-Poly1305 0x0003.
// Checked against the RFC's own A.2.1 vector in test/vectors.test.ts.
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { x25519 } from '@noble/curves/ed25519.js';
import { expand, extract } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, concatBytes, hexToBytes, randomBytes, utf8ToBytes } from '@noble/hashes/utils.js';

const EMPTY = new Uint8Array(0);
const text = utf8ToBytes;
const uint16 = (n: number) => new Uint8Array([n >> 8, n & 255]);
const KEM = concatBytes(text('KEM'), uint16(0x0020));
const HPKE = concatBytes(text('HPKE'), uint16(0x0020), uint16(0x0001), uint16(0x0003));

const labeledExtract = (suite: Uint8Array, salt: Uint8Array, label: string, ikm: Uint8Array) =>
  extract(sha256, concatBytes(text('HPKE-v1'), suite, text(label), ikm), salt);

const labeledExpand = (suite: Uint8Array, prk: Uint8Array, label: string, info: Uint8Array, length: number) =>
  expand(sha256, prk, concatBytes(uint16(length), text('HPKE-v1'), suite, text(label), info), length);

/** noble refuses an all-zero X25519 result, which RFC 9180 section 7.1.4 asks for. */
function sharedSecret(secret: Uint8Array, theirPublic: Uint8Array, enc: Uint8Array, recipient: Uint8Array) {
  const prk = labeledExtract(KEM, EMPTY, 'eae_prk', x25519.getSharedSecret(secret, theirPublic));
  return labeledExpand(KEM, prk, 'shared_secret', concatBytes(enc, recipient), 32);
}

function keySchedule(shared: Uint8Array, info: Uint8Array) {
  const context = concatBytes(
    new Uint8Array([0]),
    labeledExtract(HPKE, EMPTY, 'psk_id_hash', EMPTY),
    labeledExtract(HPKE, EMPTY, 'info_hash', info),
  );
  const secret = labeledExtract(HPKE, shared, 'secret', EMPTY);
  return { key: labeledExpand(HPKE, secret, 'key', context, 32), nonce: labeledExpand(HPKE, secret, 'base_nonce', context, 12) };
}

/** `ephemeral` is only passed by the test vector. */
export function hpkeSeal(recipient: string, plain: Uint8Array, info: Uint8Array, data = EMPTY, ephemeral = randomBytes(32)): string {
  const publicKey = hexToBytes(recipient);
  const enc = x25519.getPublicKey(ephemeral);
  const { key, nonce } = keySchedule(sharedSecret(ephemeral, publicKey, enc, publicKey), info);
  return bytesToHex(concatBytes(enc, chacha20poly1305(key, nonce, data).encrypt(plain)));
}

export function hpkeOpen(secret: Uint8Array, box: string, info: Uint8Array, data = EMPTY): Uint8Array {
  const bytes = hexToBytes(box);
  const enc = bytes.slice(0, 32);
  const { key, nonce } = keySchedule(sharedSecret(secret, enc, enc, x25519.getPublicKey(secret)), info);
  return chacha20poly1305(key, nonce, data).decrypt(bytes.subarray(32));
}
