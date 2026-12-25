// Known answers from the published standards. The unit tests run them in Node, and the app runs
// them on Hermes from its "Check this app" screen.
import { chacha20poly1305, xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex as hex, hexToBytes as bytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { hpkeOpen, hpkeSeal } from './hpke.ts';

const SUNSCREEN =
  '4c616469657320616e642047656e746c656d656e206f662074686520636c617373206f66202739393a204966204920636f756c64206f6666657220796f75206f6e6c79206f6e652074697020666f7220746865206675747572652c2073756e73637265656e20776f756c642062652069742e';

const HPKE = {
  info: '4f6465206f6e2061204772656369616e2055726e',
  skE: 'f4ec9b33b792c372c1d2c2063507b684ef925b8c75a42dbcbf57d63ccd381600',
  skR: '8057991eef8f1f1af18f4a9491d16a1ce333f695d4db8e38da75975c4478e0fb',
  pkR: '4310ee97d88cc1f088a5576c77ab0cf5c3ac797f3d95139c6c84b5429c59662a',
  enc: '1afa08d3dec047a643885163f1180476fa7ddb54c6a8029ea33f95796bf2ac4a',
  pt: '4265617574792069732074727574682c20747275746820626561757479',
  aad: '436f756e742d30',
  ct: '1c5250d8034ec2b784ba2cfd69dbdb8af406cfe3ff938e131f0def8c8b60b4db21993c62ce81883d2dd1b51a28',
};

type Vector = { source: string; run: () => string; expected: string };

export const VECTORS: Vector[] = [
  {
    source: 'SHA-256, FIPS 180-4 example "abc"',
    run: () => hex(sha256(utf8ToBytes('abc'))),
    expected: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  },
  {
    source: 'HMAC-SHA256, RFC 4231 test case 2',
    run: () => hex(hmac(sha256, utf8ToBytes('Jefe'), utf8ToBytes('what do ya want for nothing?'))),
    expected: '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
  },
  {
    source: 'HKDF-SHA256, RFC 5869 A.1',
    run: () => hex(hkdf(sha256, bytes('0b'.repeat(22)), bytes('000102030405060708090a0b0c'), bytes('f0f1f2f3f4f5f6f7f8f9'), 42)),
    expected: '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865',
  },
  {
    source: 'X25519, RFC 7748 section 6.1',
    run: () =>
      hex(x25519.getSharedSecret(
        bytes('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a'),
        bytes('de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f'),
      )),
    expected: '4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742',
  },
  {
    source: 'Ed25519, RFC 8032 section 7.1 test 2',
    run: () => hex(ed25519.sign(bytes('72'), bytes('4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb'))),
    expected:
      '92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00',
  },
  {
    source: 'ChaCha20-Poly1305, RFC 8439 section 2.8.2',
    run: () =>
      hex(chacha20poly1305(
        bytes('808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f'), bytes('070000004041424344454647'), bytes('50515253c0c1c2c3c4c5c6c7'),
      ).encrypt(bytes(SUNSCREEN))),
    expected:
      'd31a8d34648e60db7b86afbc53ef7ec2a4aded51296e08fea9e2b5a736ee62d63dbea45e8ca9671282fafb69da92728b1a71de0a9e060b2905d6a5b67ecd3b3692ddbd7f2d778b8c9803aee328091b58fab324e4fad675945585808b4831d7bc3ff4def08e4b7a9de576d26586cec64b61161ae10b594f09e26a7e902ecbd0600691',
  },
  {
    source: 'XChaCha20-Poly1305, draft-irtf-cfrg-xchacha-03 A.3.1',
    run: () =>
      hex(xchacha20poly1305(
        bytes('808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f'),
        bytes('404142434445464748494a4b4c4d4e4f5051525354555657'),
        bytes('50515253c0c1c2c3c4c5c6c7'),
      ).encrypt(bytes(SUNSCREEN))),
    expected:
      'bd6d179d3e83d43b9576579493c0e939572a1700252bfaccbed2902c21396cbb731c7f1b0b4aa6440bf3a82f4eda7e39ae64c6708c54c216cb96b72e1213b4522f8c9ba40db5d945b11b69b982c1bb9e3f3fac2bc369488f76b2383565d3fff921f9664c97637da9768812f615c68b13b52ec0875924c1c7987947deafd8780acf49',
  },
  {
    source: 'HPKE base mode seal, RFC 9180 A.2.1.1 sequence 0',
    run: () => hpkeSeal(HPKE.pkR, bytes(HPKE.pt), bytes(HPKE.info), bytes(HPKE.aad), bytes(HPKE.skE)),
    expected: HPKE.enc + HPKE.ct,
  },
  {
    source: 'HPKE base mode open, RFC 9180 A.2.1.1 sequence 0',
    run: () => hex(hpkeOpen(bytes(HPKE.skR), HPKE.enc + HPKE.ct, bytes(HPKE.info), bytes(HPKE.aad))),
    expected: HPKE.pt,
  },
];

export const runVectors = () =>
  VECTORS.map(({ source, run, expected }) => {
    try {
      return { source, ok: run() === expected };
    } catch {
      return { source, ok: false };
    }
  });
