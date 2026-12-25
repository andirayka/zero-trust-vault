// The message formats of docs/protocol.md. Everything from the server is parsed here, strictly.
import { deviceId, hashText, sign } from './crypto.ts';
import type { DeviceKeys } from './crypto.ts';

/** `p` is the exact text that was signed. `r` is the recovery key's signature, on "create" only. */
export type Envelope = { p: string; s: string; r?: string };
export type Head = { seq: number; hash: string };
export type Heads = Record<string, Head>;
export type Member = { sign: string; agree: string };
export type Boxes = Record<string, string>;

export type Op =
  | { k: 'create'; device: Member; recovery: Member; wraps: Boxes; names: Boxes }
  | { k: 'add'; device: Member; wraps: Boxes; names: Boxes }
  | { k: 'remove'; device: string; cut: Head; wraps: Boxes; old: string };

export type RosterEntry = {
  v: 1; t: 'roster'; vault: string; n: number; prev: string; author: string; seen: Heads; op: Op;
};

export type ItemEntry = {
  v: 1; t: 'item'; vault: string; device: string; seq: number; prev: string;
  roster: { n: number; hash: string }; epoch: number; seen: Heads;
  item: string; parents: string[]; wk: string; ct: string;
};

export type Reason =
  | 'bad-format' | 'bad-signature' | 'broken-chain' | 'not-a-member' | 'after-removal' | 'wrong-vault'
  | 'wrong-key-list' | 'missing-entry' | 'split-history' | 'rollback' | 'own-history' | 'unreadable' | 'fake-pairing';

/** The server's answer cannot be true. The caller keeps the state it had. */
export class Refused extends Error {
  reason: Reason;
  constructor(reason: Reason, detail: string) {
    super(`${reason}: ${detail}`);
    this.reason = reason;
  }
}

export const START = '0'.repeat(64);

type Obj = Record<string, unknown>;
const bad = (what: string): never => {
  throw new Refused('bad-format', what);
};

export function object(value: unknown, keys: string[], what: string): Obj {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return bad(what);
  const found = Object.keys(value);
  if (found.length !== keys.length || keys.some((key) => !found.includes(key))) bad(`${what} has other fields`);
  return value as Obj;
}

export function hex(value: unknown, bytes: number | null, what: string): string {
  if (typeof value !== 'string' || !/^([0-9a-f]{2})+$/.test(value)) return bad(what);
  if (bytes !== null && value.length !== bytes * 2) bad(`${what} has the wrong length`);
  return value;
}

export function count(value: unknown, what: string): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : bad(what);
}

export function list(value: unknown, what: string): unknown[] {
  return Array.isArray(value) ? value : bad(what);
}

export function dictionary<T>(value: unknown, parse: (v: unknown) => T, what: string): Record<string, T> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return bad(what);
  return Object.fromEntries(Object.entries(value).map(([id, v]) => [hex(id, 16, `${what} id`), parse(v)]));
}

const head = (value: unknown): Head => {
  const o = object(value, ['seq', 'hash'], 'head');
  return { seq: count(o.seq, 'head seq'), hash: hex(o.hash, 32, 'head hash') };
};
const heads = (value: unknown) => dictionary(value, head, 'seen');
const boxes = (value: unknown, what: string) => dictionary(value, (v) => hex(v, null, what), what);
const member = (value: unknown): Member => {
  const o = object(value, ['sign', 'agree'], 'member');
  return { sign: hex(o.sign, 32, 'sign key'), agree: hex(o.agree, 32, 'agree key') };
};
export const idOf = (m: Member) => deviceId(m.sign, m.agree);

export function envelope(value: unknown): Envelope {
  const hasR = typeof value === 'object' && value !== null && 'r' in value;
  const o = object(value, hasR ? ['p', 's', 'r'] : ['p', 's'], 'envelope');
  if (typeof o.p !== 'string') return bad('envelope text');
  const signed = { p: o.p, s: hex(o.s, 64, 'signature') };
  return hasR ? { ...signed, r: hex(o.r, 64, 'recovery signature') } : signed;
}

function json(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return bad('not JSON');
  }
}

const versioned = (o: Obj, type: string) => (o.v === 1 && o.t === type ? undefined : bad(`version or type is not ${type} 1`));

function parseOp(value: unknown): Op {
  const kind = (value as Obj | null)?.k;
  if (kind === 'create') {
    const o = object(value, ['k', 'device', 'recovery', 'wraps', 'names'], 'create');
    return { k: 'create', device: member(o.device), recovery: member(o.recovery), wraps: boxes(o.wraps, 'wraps'), names: boxes(o.names, 'names') };
  }
  if (kind === 'add') {
    const o = object(value, ['k', 'device', 'wraps', 'names'], 'add');
    return { k: 'add', device: member(o.device), wraps: boxes(o.wraps, 'wraps'), names: boxes(o.names, 'names') };
  }
  if (kind === 'remove') {
    const o = object(value, ['k', 'device', 'cut', 'wraps', 'old'], 'remove');
    return { k: 'remove', device: hex(o.device, 16, 'device'), cut: head(o.cut), wraps: boxes(o.wraps, 'wraps'), old: hex(o.old, null, 'old key') };
  }
  return bad('unknown roster operation');
}

export function parseRoster(text: string): RosterEntry {
  const o = object(json(text), ['v', 't', 'vault', 'n', 'prev', 'author', 'seen', 'op'], 'roster entry');
  versioned(o, 'roster');
  return {
    v: 1, t: 'roster', vault: hex(o.vault, 16, 'vault'), n: count(o.n, 'n'), prev: hex(o.prev, 32, 'prev'),
    author: hex(o.author, 16, 'author'), seen: heads(o.seen), op: parseOp(o.op),
  };
}

export function parseItem(text: string): ItemEntry {
  const o = object(json(text), ['v', 't', 'vault', 'device', 'seq', 'prev', 'roster', 'epoch', 'seen', 'item', 'parents', 'wk', 'ct'], 'item entry');
  versioned(o, 'item');
  const roster = object(o.roster, ['n', 'hash'], 'roster position');
  return {
    v: 1, t: 'item', vault: hex(o.vault, 16, 'vault'), device: hex(o.device, 16, 'device'), seq: count(o.seq, 'seq'),
    prev: hex(o.prev, 32, 'prev'), roster: { n: count(roster.n, 'roster n'), hash: hex(roster.hash, 32, 'roster hash') },
    epoch: count(o.epoch, 'epoch'), seen: heads(o.seen), item: hex(o.item, 16, 'item'),
    parents: list(o.parents, 'parents').map((p) => hex(p, 32, 'parent')), wk: hex(o.wk, null, 'item key'), ct: hex(o.ct, null, 'content'),
  };
}

export function signEntry(entry: RosterEntry | ItemEntry, keys: DeviceKeys): Envelope {
  const p = JSON.stringify(entry);
  return { p, s: sign(entry.t === 'item' ? 'ztv/1/entry' : 'ztv/1/roster', p, keys.signSecret) };
}

export const entryHash = (e: Envelope) => hashText('ztv/1/entry', e.p);
export const rosterHash = (e: Envelope) => hashText('ztv/1/roster', e.p);
