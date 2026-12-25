// Turning readable content into boxes and back.
import { aad, open, randomBytes, seal, utf8ToBytes, wipe } from './crypto.ts';
import type { DeviceKeys } from './crypto.ts';
import { Refused } from './format.ts';
import type { ItemEntry } from './format.ts';
import { hpkeOpen, hpkeSeal } from './hpke.ts';
import type { State } from './state.ts';

export type Content = { title: string; body: string } | { deleted: true };
export type VaultKeys = Map<number, Uint8Array>;

const BLOCK = 256;

/** Padded with spaces, which JSON.parse ignores, so the size only says how many blocks it fills. */
function pad(text: string, block = BLOCK): Uint8Array {
  const plain = utf8ToBytes(text);
  const padded = new Uint8Array(Math.max(1, Math.ceil(plain.length / block)) * block).fill(32);
  padded.set(plain);
  return padded;
}

const decoder = new TextDecoder();
type Place = Pick<ItemEntry, 'vault' | 'epoch' | 'item' | 'device' | 'seq'>;
const place = (label: string, e: Place) => aad(label, e.vault, e.epoch, e.item, e.device, e.seq);

export function sealContent(vaultKey: Uint8Array, at: Place, content: Content) {
  const itemKey = randomBytes(32);
  const sealed = { wk: seal(vaultKey, itemKey, place('item-key', at)), ct: seal(itemKey, pad(JSON.stringify(content)), place('content', at)) };
  wipe(itemKey);
  return sealed;
}

export function openContent(keys: VaultKeys, entry: ItemEntry): Content {
  const vaultKey = keys.get(entry.epoch);
  if (!vaultKey) throw new Refused('unreadable', `no key for epoch ${entry.epoch}`);
  try {
    const itemKey = open(vaultKey, entry.wk, place('item-key', entry));
    const plain = open(itemKey, entry.ct, place('content', entry));
    const content = JSON.parse(decoder.decode(plain));
    wipe(itemKey, plain);
    if (content.deleted === true) return { deleted: true };
    if (typeof content.title !== 'string' || typeof content.body !== 'string') throw new Error('not a note');
    return { title: content.title, body: content.body };
  } catch {
    throw new Refused('unreadable', `entry ${entry.seq}`);
  }
}

export const wrapKey = (vaultKey: Uint8Array, agree: string, vault: string, epoch: number, recipient: string) =>
  hpkeSeal(agree, vaultKey, aad('wrap', vault, epoch, recipient));

export const sealOldKey = (newKey: Uint8Array, oldKey: Uint8Array, vault: string, epoch: number) =>
  seal(newKey, oldKey, aad('old-key', vault, epoch));

/** Every vault key this member can reach: its own wraps, then back through the "old" links. */
export function vaultKeys(state: State, me: DeviceKeys): VaultKeys {
  const keys: VaultKeys = new Map();
  try {
    for (const { entry, epoch } of state.roster) {
      const box = entry.op.wraps[me.id];
      if (box) keys.set(epoch, hpkeOpen(me.agreeSecret, box, aad('wrap', state.vault, epoch, me.id)));
    }
    for (const { entry, epoch } of [...state.roster].reverse()) {
      const newer = keys.get(epoch);
      if (entry.op.k === 'remove' && newer && !keys.has(epoch - 1)) {
        keys.set(epoch - 1, open(newer, entry.op.old, aad('old-key', state.vault, epoch)));
      }
    }
  } catch {
    throw new Refused('unreadable', 'vault key');
  }
  return keys;
}

/** 40 characters take at most 120 bytes, so every name has the same size. */
export const sealName = (vaultKey: Uint8Array, name: string, vault: string, device: string) =>
  seal(vaultKey, pad(name.slice(0, 40), 120), aad('name', vault, device));

export function deviceNames(state: State, keys: VaultKeys): Record<string, string> {
  const names: Record<string, string> = {};
  for (const { entry, epoch } of state.roster) {
    if (entry.op.k === 'remove') continue;
    for (const [id, box] of Object.entries(entry.op.names)) {
      const key = keys.get(epoch);
      if (!key) continue;
      try {
        names[id] = decoder.decode(open(key, box, aad('name', state.vault, id))).trim();
      } catch {
        throw new Refused('unreadable', 'device name');
      }
    }
  }
  return names;
}

// ---- pairing boxes: both keyed by the secret in the pairing code ----

export function sealFor(key: Uint8Array, label: string, value: unknown): string {
  return seal(key, pad(JSON.stringify(value)), aad(label));
}

export function openFrom(key: Uint8Array, label: string, box: string): unknown {
  try {
    return JSON.parse(decoder.decode(open(key, box, aad(label))));
  } catch {
    throw new Refused('fake-pairing', 'this message was not made with the pairing code');
  }
}
