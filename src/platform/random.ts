// Must be the first import of the app. React Native has no `crypto.getRandomValues`. The noble libraries
// look for it when they load: without it noble-curves silently leaves out the random blinding that
// protects secret keys against timing attacks, and randomBytes throws. See test/random.test.ts.
import native from '../../modules/vault-native';

const crypto = {
  getRandomValues<T extends ArrayBufferView>(array: T): T {
    const target = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    target.set(native.randomBytes(target.length));
    return array;
  },
};

// Replaces anything that is already there, so there is exactly one source.
Object.defineProperty(globalThis, 'crypto', { value: crypto, configurable: false, writable: false });
