// Holds the open vault outside React state, so that keys never enter the component tree.
import native from '../../modules/vault-native';
import { Vault, offerDevice } from '../client.ts';
import type { Storage } from '../client.ts';
import { httpPost } from '../http.ts';
import { newCodeSecret } from '../protocol/codes.ts';
import { randomBytes, wipe } from '../protocol/crypto.ts';

const storage: Storage = { read: () => native.readState(), write: (text) => native.writeState(text) };
const post = httpPost();

/** Setup is finished only when both files exist. A kill in between starts setup again. */
export const hasVault = async () => native.hasSecret() && (await native.readState()) !== null;

/** Runs a setup step. If it fails, the phone is as empty as before. */
async function setup<T>(secret: Uint8Array, work: () => Promise<T>): Promise<T> {
  try {
    await native.saveSecret(secret, 'Protect the vault on this phone');
    return await work();
  } catch (error) {
    await native.eraseAll();
    throw error;
  } finally {
    wipe(secret);
  }
}

export async function createVault(name: string) {
  const recovery = newCodeSecret();
  const secret = randomBytes(32);
  const vault = await setup(secret, () => Vault.create(secret, recovery, name, storage, post));
  return { vault, recovery };
}

export async function restoreVault(recovery: Uint8Array, name: string) {
  const secret = randomBytes(32);
  return setup(secret, async () => {
    const vault = await Vault.restore(secret, recovery, name, storage, post);
    if (!vault) throw new Error('No vault belongs to this code.');
    return vault;
  });
}

/** Puts an offer on the server. `check` returns the vault once another device has approved it. */
export async function startJoining(name: string) {
  const { secret, pairing } = await offerDevice(name, post);
  try {
    await native.saveSecret(secret, 'Protect the vault on this phone');
  } catch (error) {
    wipe(secret, pairing);
    throw error;
  }
  return {
    pairing,
    check: () => Vault.join(secret, pairing, storage, post),
    stop: () => wipe(secret, pairing),
  };
}

export async function unlockVault(): Promise<Vault> {
  const secret = await native.loadSecret('Unlock your vault');
  try {
    return await Vault.open(secret, storage, post);
  } finally {
    wipe(secret);
  }
}

export function errorText(error: unknown): string | null {
  const { code, message } = error as { code?: string; message?: string };
  if (code === 'ERR_CANCELLED') return null;
  if (code === 'ERR_KEY_LOST') return 'Android disabled the key of this vault. Erase it here and use your recovery code.';
  if (code === 'ERR_AUTH') return message ?? 'Android refused the unlock.';
  if (message === 'Network request failed' || message === 'Aborted') return 'The server cannot be reached.';
  return message ?? 'Something went wrong.';
}
