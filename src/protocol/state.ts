// What this device has checked and believes. `extend` is the gate: every byte from the server
// passes through it, and it returns a new state or throws `Refused` and changes nothing.
import { verify } from './crypto.ts';
import { START, Refused, entryHash, idOf, parseItem, parseRoster, rosterHash } from './format.ts';
import type { Envelope, Head, Heads, ItemEntry, Member, RosterEntry } from './format.ts';

export type LoggedItem = { envelope: Envelope; hash: string; entry: ItemEntry };
export type LoggedRoster = { envelope: Envelope; hash: string; entry: RosterEntry; epoch: number };
export type MemberState = Member & { kind: 'device' | 'recovery'; addedAt: number; removedAt?: number; cut?: Head };

export type State = {
  me: string;
  vault: string;
  roster: LoggedRoster[];
  members: Record<string, MemberState>;
  logs: Record<string, LoggedItem[]>;
};

export type Batch = { roster: Envelope[]; logs: Record<string, Envelope[]> };

export const emptyState = (me: string, vault: string): State => ({ me, vault, roster: [], members: {}, logs: {} });

export const headsOf = (state: State): Heads =>
  Object.fromEntries(
    Object.entries(state.logs)
      .filter(([, log]) => log.length > 0)
      .map(([id, log]) => [id, { seq: log.length, hash: log.at(-1)!.hash }]),
  );

export const epochOf = (state: State) => state.roster.at(-1)!.epoch;
export const isMember = (state: State, id: string) => state.members[id] !== undefined && state.members[id].removedAt === undefined;
export const activeMembers = (state: State) => Object.entries(state.members).filter(([id]) => isMember(state, id));

const sameKeys = (box: Record<string, string>, ids: string[]) =>
  Object.keys(box).length === ids.length && ids.every((id) => id in box);

function addRoster(state: State, envelope: Envelope, trusted: boolean) {
  const entry = parseRoster(envelope.p);
  const { op } = entry;
  const last = state.roster.at(-1);
  if (entry.vault !== state.vault) throw new Refused('wrong-vault', 'roster entry');
  if (entry.n !== state.roster.length || entry.prev !== (last?.hash ?? START)) throw new Refused('broken-chain', `roster entry ${entry.n}`);
  if ((op.k === 'create') !== (entry.n === 0) || (op.k === 'create') !== (envelope.r !== undefined)) {
    throw new Refused('bad-format', 'create must be the first roster entry');
  }

  const author = op.k === 'create' ? { ...op.device, kind: 'device' } : state.members[entry.author];
  if (!author || (op.k === 'create' ? idOf(op.device) !== entry.author : !isMember(state, entry.author))) {
    throw new Refused('not-a-member', `author of roster entry ${entry.n}`);
  }
  if (author.kind === 'recovery' && op.k !== 'add') throw new Refused('not-a-member', 'the recovery key may only add a device');
  if (!trusted) {
    if (!verify('ztv/1/roster', envelope.p, envelope.s, author.sign)) throw new Refused('bad-signature', `roster entry ${entry.n}`);
    if (op.k === 'create' && !verify('ztv/1/roster', envelope.p, envelope.r!, op.recovery.sign)) {
      throw new Refused('bad-signature', 'the recovery key did not sign this vault');
    }
  }

  let epoch = last?.epoch ?? 1;
  if (op.k === 'remove') {
    const target = state.members[op.device];
    if (!target || !isMember(state, op.device) || target.kind === 'recovery' || op.device === entry.author) {
      throw new Refused('not-a-member', 'removed device');
    }
    state.members[op.device] = { ...target, removedAt: entry.n, cut: op.cut };
    epoch += 1;
    if (!sameKeys(op.wraps, activeMembers(state).map(([id]) => id))) throw new Refused('wrong-key-list', 'remove');
  } else {
    const id = idOf(op.device);
    if (state.members[id]) throw new Refused('not-a-member', 'a device id can be added only once');
    state.members[id] = { ...op.device, kind: 'device', addedAt: entry.n };
    const readers = [id];
    if (op.k === 'create') {
      const recovery = idOf(op.recovery);
      state.members[recovery] = { ...op.recovery, kind: 'recovery', addedAt: 0 };
      readers.push(recovery);
    }
    if (!sameKeys(op.wraps, readers) || !sameKeys(op.names, [id])) throw new Refused('wrong-key-list', op.k);
  }
  state.roster.push({ envelope, hash: rosterHash(envelope), entry, epoch });
}

function addItem(state: State, device: string, envelope: Envelope, trusted: boolean) {
  const entry = parseItem(envelope.p);
  const member = state.members[device];
  const log = (state.logs[device] ??= []);
  const last = log.at(-1);
  if (entry.vault !== state.vault) throw new Refused('wrong-vault', 'item entry');
  if (envelope.r !== undefined) throw new Refused('bad-format', 'recovery signature on an item entry');
  if (!member || member.kind !== 'device' || entry.device !== device) throw new Refused('not-a-member', 'author of an entry');
  if (entry.seq !== log.length + 1 || entry.prev !== (last?.hash ?? START)) {
    throw new Refused('broken-chain', `expected entry ${log.length + 1}, got ${entry.seq}`);
  }
  if (!trusted && !verify('ztv/1/entry', envelope.p, envelope.s, member.sign)) throw new Refused('bad-signature', `entry ${entry.seq}`);

  const position = state.roster[entry.roster.n];
  if (!position) throw new Refused('missing-entry', `roster entry ${entry.roster.n}`);
  if (position.hash !== entry.roster.hash) throw new Refused('split-history', `roster entry ${entry.roster.n}`);
  if (entry.roster.n < member.addedAt || entry.roster.n < (last?.entry.roster.n ?? 0)) throw new Refused('not-a-member', 'roster position went back');
  if (member.removedAt !== undefined && entry.roster.n >= member.removedAt) throw new Refused('after-removal', `entry ${entry.seq}`);
  if (entry.epoch !== position.epoch) throw new Refused('bad-format', 'epoch does not match the roster');
  log.push({ envelope, hash: entryHash(envelope), entry });
}

function checkHead(state: State, id: string, head: Head) {
  if (head.seq === 0 && head.hash === START) return;
  const found = state.logs[id]?.[head.seq - 1];
  if (!found) throw new Refused('missing-entry', `another device has seen entry ${head.seq}`);
  if (found.hash !== head.hash) throw new Refused('split-history', `entry ${head.seq} has two versions`);
}

/**
 * Adds a batch or throws. Entries point at each other by hash, so the pointers are checked once
 * at the end, on the whole result.
 * `trusted` skips only the signatures: for the local file, which the local key authenticates.
 */
export function extend(before: State, batch: Batch, trusted = false): State {
  const state: State = {
    ...before,
    roster: [...before.roster],
    members: { ...before.members },
    logs: Object.fromEntries(Object.entries(before.logs).map(([id, log]) => [id, [...log]])),
  };
  for (const envelope of batch.roster) addRoster(state, envelope, trusted);
  for (const [device, log] of Object.entries(batch.logs)) for (const envelope of log) addItem(state, device, envelope, trusted);

  for (const { entry } of state.roster.slice(before.roster.length)) {
    for (const [id, head] of Object.entries(entry.seen)) checkHead(state, id, head);
  }
  const itemOf = new Map(Object.values(state.logs).flat().map((logged) => [logged.hash, logged.entry.item]));
  for (const [device, log] of Object.entries(state.logs)) {
    for (const { entry } of log.slice(before.logs[device]?.length ?? 0)) {
      for (const [id, head] of Object.entries(entry.seen)) checkHead(state, id, head);
      for (const parent of entry.parents) {
        if (itemOf.get(parent) !== entry.item) throw new Refused('missing-entry', 'a version that this edit replaces');
      }
    }
  }
  for (const [id, member] of Object.entries(state.members)) {
    // Our own entries that never left this phone may lie after the cut. They die with the removal.
    if (!member.cut) continue;
    checkHead(state, id, member.cut);
    if (id !== state.me && (state.logs[id]?.length ?? 0) > member.cut.seq) throw new Refused('after-removal', 'entries after the cut');
  }
  return state;
}

/** The versions of each item that no other version replaces. More than one is a conflict. */
export function currentVersions(state: State): Map<string, LoggedItem[]> {
  const all = Object.values(state.logs).flat();
  const replaced = new Set(all.flatMap((logged) => logged.entry.parents));
  const items = new Map<string, LoggedItem[]>();
  for (const logged of all) {
    if (replaced.has(logged.hash)) continue;
    items.set(logged.entry.item, [...(items.get(logged.entry.item) ?? []), logged]);
  }
  for (const versions of items.values()) versions.sort((a, b) => (a.hash < b.hash ? -1 : 1));
  return items;
}
