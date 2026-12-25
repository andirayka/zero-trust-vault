// Runs on the phone, because Hermes is not the engine that the unit tests run on.
import native from '../../modules/vault-native';
import { deviceKeys, randomBytes, sign, verify } from '../protocol/crypto.ts';
import { runVectors } from '../protocol/vectors.ts';

export type Check = { id: string; label: string; ok: boolean };

export function selfCheck(): Check[] {
  const vectors = runVectors();
  const info = native.randomInfo();

  const start = native.randomInfo().served;
  const bytes = randomBytes(32);
  const afterRandom = native.randomInfo().served;
  const keys = deviceKeys(bytes);
  const beforeSign = native.randomInfo().served;
  const signature = sign('ztv/1/entry', 'self check', keys.signSecret);
  const afterSign = native.randomInfo().served;
  const key = native.keyInfo();

  return [
    { id: 'hermes', label: 'Runs on Hermes', ok: 'HermesInternal' in globalThis },
    ...vectors.map((v, i) => ({ id: `vector-${i}`, label: v.source, ok: v.ok })),
    { id: 'random', label: `randomBytes(32) took ${afterRandom - start} bytes from ${info.algorithm} (${info.provider})`, ok: afterRandom - start === 32 },
    // Zero here would mean that noble-curves loaded before our random source and dropped its blinding.
    { id: 'blinding', label: `One signature took ${afterSign - beforeSign} random bytes for blinding`, ok: afterSign - beforeSign >= 16 },
    { id: 'signature', label: 'A changed message does not verify', ok: verify('ztv/1/entry', 'self check', signature, keys.sign) && !verify('ztv/1/entry', 'self chock', signature, keys.sign) },
    { id: 'keystore', label: key ? `Keystore key: ${key.securityLevel}, needs you: ${key.authRequired}, exportable: ${key.exportable}` : 'Keystore key: no vault yet', ok: key === null || (key.authRequired && !key.exportable) },
  ];
}
