// Known answers from the published standards, for every primitive that src/protocol calls.
import assert from 'node:assert/strict';
import test from 'node:test';
import { x25519 } from '@noble/curves/ed25519.js';
import * as HPKE from 'hpke';
import { bytesToHex, concatBytes, hexToBytes, randomBytes } from '../src/protocol/crypto.ts';
import { hpkeOpen, hpkeSeal } from '../src/protocol/hpke.ts';
import { VECTORS, runVectors } from '../src/protocol/vectors.ts';

test('every published vector gives the published answer', () => {
  assert.deepEqual(runVectors().filter((r) => !r.ok), []);
  assert.equal(VECTORS.length, 9);
});

test('hpke.ts and the "hpke" package on WebCrypto open each other\'s boxes', async () => {
  // Another author, and Node's own cryptography instead of noble.
  const suite = new HPKE.CipherSuite(HPKE.KEM_DHKEM_X25519_HKDF_SHA256, HPKE.KDF_HKDF_SHA256, HPKE.AEAD_ChaCha20Poly1305);
  for (let i = 0; i < 20; i++) {
    const secret = x25519.utils.randomSecretKey();
    const agree = x25519.getPublicKey(secret);
    const [plain, info, aad] = [randomBytes(32), randomBytes(i), randomBytes(i)];

    const ours = hexToBytes(hpkeSeal(bytesToHex(agree), plain, info, aad));
    const privateKey = await suite.DeserializePrivateKey(secret, false);
    assert.deepEqual(await suite.Open(privateKey, ours.slice(0, 32), ours.slice(32), { info, aad }), plain);

    const theirs = await suite.Seal(await suite.DeserializePublicKey(agree), plain, { info, aad });
    const box = bytesToHex(concatBytes(theirs.encapsulatedSecret, theirs.ciphertext));
    assert.deepEqual(hpkeOpen(secret, box, info, aad), plain);
    assert.throws(() => hpkeOpen(secret, box, concatBytes(info, plain), aad));
  }
});
