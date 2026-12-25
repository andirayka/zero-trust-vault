// One device's vault. The same code runs in the app, in the tests and in scripts/device-cli.ts.
import { compareCode, newCodeSecret } from './protocol/codes.ts';
import { deviceNames, openContent, openFrom, sealContent, sealFor, sealName, sealOldKey, vaultKeys, wrapKey } from './protocol/content.ts';
import type { Content, VaultKeys } from './protocol/content.ts';
import { aad, bytesToHex, derive, deviceKeys, open, randomBytes, seal, sign, utf8ToBytes, wipe } from './protocol/crypto.ts';
import type { DeviceKeys } from './protocol/crypto.ts';
import { START, Refused, count, dictionary, envelope, hex, idOf, list, object, signEntry } from './protocol/format.ts';
import type { Envelope, Op, Reason } from './protocol/format.ts';
import { activeMembers, currentVersions, emptyState, epochOf, extend, headsOf, isMember } from './protocol/state.ts';
import type { LoggedItem, State } from './protocol/state.ts';

/** Sends JSON and returns the parsed answer. Throws when the server cannot be reached. */
export type Post = (path: string, body: unknown) => Promise<unknown>;
/** `write` must replace the old content completely or not at all. */
export type Storage = { read(): Promise<string | null>; write(text: string): Promise<void> };

export type Alarm = { reason: Reason; detail: string };
export type SyncResult = 'synced' | 'offline' | 'alarm' | 'removed';
export type Version = { id: string; content: Content; device: string; pending: boolean };
export type ItemView = { item: string; versions: Version[] };
export type Offer = { name: string; sign: string; agree: string };

type Draft = { id: string; parents: string[]; content: Content };
type Have = { roster: number; logs: Record<string, number> };

const newId = () => bytesToHex(randomBytes(16));

function parseSync(value: unknown) {
  const o = object(value, ['have', 'roster', 'logs'], 'sync answer');
  const have = object(o.have, ['roster', 'logs'], 'have');
  return {
    have: { roster: count(have.roster, 'have'), logs: dictionary(have.logs, (n) => count(n, 'have'), 'have') } as Have,
    roster: list(o.roster, 'roster').map(envelope),
    logs: dictionary(o.logs, (log) => list(log, 'log').map(envelope), 'logs'),
  };
}

export class Vault {
  alarm: Alarm | null = null;
  private keys: DeviceKeys;
  private vaultKeys: VaultKeys = new Map();
  private names: Record<string, string> = {};
  private drafts: Record<string, Draft> = {};
  /** Which entry each draft became, for an editor that was open while a sync ran. */
  private sealedAs = new Map<string, string>();
  /** How many of our own entries the server has confirmed. */
  private acked = 0;
  private locked = false;
  private queue: Promise<unknown> = Promise.resolve();
  private state: State;
  private storage: Storage;
  private post: Post;
  /** What the file holds. */
  private saved: ReturnType<Vault['current']>;

  private constructor(keys: DeviceKeys, state: State, storage: Storage, post: Post) {
    this.keys = keys;
    this.state = state;
    this.storage = storage;
    this.post = post;
    this.saved = this.current();
  }

  // ---- three ways to get a vault, and one to reopen it ----

  static async create(secret: Uint8Array, recovery: Uint8Array, name: string, storage: Storage, post: Post): Promise<Vault> {
    const keys = deviceKeys(secret);
    const recoveryKeys = deviceKeys(recovery);
    const vault = newId();
    const vaultKey = randomBytes(32);
    const entry = signEntry(
      {
        v: 1, t: 'roster', vault, n: 0, prev: START, author: keys.id, seen: {},
        op: {
          k: 'create',
          device: { sign: keys.sign, agree: keys.agree },
          recovery: { sign: recoveryKeys.sign, agree: recoveryKeys.agree },
          wraps: Object.fromEntries([keys, recoveryKeys].map((k) => [k.id, wrapKey(vaultKey, k.agree, vault, 1, k.id)])),
          names: { [keys.id]: sealName(vaultKey, name, vault, keys.id) },
        },
      },
      keys,
    );
    const signed = { ...entry, r: sign('ztv/1/roster', entry.p, recoveryKeys.signSecret) };
    const self = new Vault(keys, extend(emptyState(keys.id, vault), { roster: [signed], logs: {} }), storage, post);
    self.readKeys();
    await post('create', { vault, entry: signed });
    await self.save();
    return self;
  }

  static async open(secret: Uint8Array, storage: Storage, post: Post): Promise<Vault> {
    const keys = deviceKeys(secret);
    const file = await storage.read();
    if (file === null) throw new Error('there is no vault on this device');
    const saved = JSON.parse(new TextDecoder().decode(open(keys.local, file, aad('state'))));
    const state = extend(emptyState(keys.id, saved.vault), { roster: saved.roster, logs: saved.logs }, true);
    const self = new Vault(keys, state, storage, post);
    self.acked = saved.acked;
    self.drafts = saved.drafts;
    self.alarm = saved.alarm;
    self.readKeys();
    self.saved = self.current();
    return self;
  }

  /** The new device calls this after a member has added it. */
  static async join(secret: Uint8Array, pairing: Uint8Array, storage: Storage, post: Post): Promise<Vault | null> {
    // Before the first wait: the caller wipes both secrets when the person goes back.
    const keys = deviceKeys(secret);
    const welcomeKey = derive(pairing, 'ztv/1/pair-welcome');
    const answer = object(await post('room/read', { room: room(pairing), slot: 'welcome' }), ['box'], 'room');
    if (answer.box === null) return null;
    const box = openFrom(welcomeKey, 'pair-welcome', hex(answer.box, null, 'welcome'));
    const welcome = object(box, ['v', 'vault', 'n', 'hash'], 'welcome');
    if (welcome.v !== 1) throw new Refused('bad-format', 'welcome version');
    const self = await Vault.fetch(keys, hex(welcome.vault, 16, 'vault'), storage, post);
    if (self.state.roster[count(welcome.n, 'n')]?.hash !== hex(welcome.hash, 32, 'hash')) {
      throw new Refused('split-history', 'this is not the vault that the other device described');
    }
    if (!isMember(self.state, keys.id)) throw new Refused('not-a-member', 'this device is not in the vault');
    await self.save();
    return self;
  }

  static async restore(secret: Uint8Array, recovery: Uint8Array, name: string, storage: Storage, post: Post): Promise<Vault | null> {
    const recoveryKeys = deviceKeys(recovery);
    const found = object(await post('find', { recovery: recoveryKeys.id }), ['vault'], 'find');
    if (found.vault === null) return null;
    const id = hex(found.vault, 16, 'vault');
    for (let attempt = 0; attempt < 3; attempt++) {
      const reader = await Vault.fetch(recoveryKeys, id, storage, post);
      if (reader.state.members[recoveryKeys.id]?.kind !== 'recovery') throw new Refused('not-a-member', 'this vault has another recovery key');
      const keys = deviceKeys(secret);
      if (!(await reader.commit(reader.addOp({ name, sign: keys.sign, agree: keys.agree })))) continue;
      await reader.lock();
      const self = await Vault.fetch(keys, id, storage, post);
      if (!isMember(self.state, keys.id)) throw new Refused('rollback', 'the server dropped this device again');
      await self.save();
      return self;
    }
    throw new Error('the vault kept changing, try again');
  }

  private static async fetch(keys: DeviceKeys, vault: string, storage: Storage, post: Post): Promise<Vault> {
    const self = new Vault(keys, emptyState(keys.id, vault), storage, post);
    await self.pull();
    if (self.state.roster.length === 0) throw new Refused('missing-entry', 'the vault is empty');
    return self;
  }

  // ---- reading ----

  get me() {
    return this.keys.id;
  }
  get removed() {
    return !isMember(this.state, this.keys.id);
  }
  /** Entries and drafts that the server has not confirmed. */
  get unsent() {
    return (this.state.logs[this.me]?.length ?? 0) - this.acked + Object.keys(this.drafts).length;
  }
  get compareCode() {
    return compareCode(this.state);
  }
  get epoch() {
    return epochOf(this.state);
  }

  devices() {
    return Object.entries(this.state.members)
      .filter(([, m]) => m.kind === 'device')
      .map(([id, m]) => ({ id, name: this.names[id] ?? 'Unknown', removed: m.removedAt !== undefined, me: id === this.me }));
  }

  /** Decrypts one item. Nothing is cached, so the text lives only as long as the caller keeps it. */
  view(item: string): ItemView {
    return this.build(item, currentVersions(this.state).get(item) ?? []);
  }

  /** Items that are not deleted. A deletion that conflicts with an edit still shows. */
  items(): ItemView[] {
    const current = currentVersions(this.state);
    return [...new Set([...current.keys(), ...Object.keys(this.drafts)])]
      .map((item) => this.build(item, current.get(item) ?? []))
      .filter((view) => view.versions.some((v) => !('deleted' in v.content)));
  }

  private build(item: string, logged: LoggedItem[]): ItemView {
    const draft = this.drafts[item];
    const versions = logged
      .filter((l) => !draft?.parents.includes(l.hash) && this.vaultKeys.has(l.entry.epoch))
      .map((l): Version => ({ id: l.hash, content: openContent(this.vaultKeys, l.entry), device: this.names[l.entry.device] ?? 'Unknown', pending: false }));
    if (draft) versions.push({ id: draft.id, content: draft.content, device: this.names[this.me] ?? 'This device', pending: true });
    return { item, versions };
  }

  // ---- writing ----

  add(content: Content): Promise<string> {
    const item = newId();
    return this.edit(item, content, []).then(() => item);
  }

  /**
   * Saves a draft that replaces exactly the versions the person was looking at (`base`). A version
   * that arrived in the meantime is not in `base`, so it survives as a conflict.
   */
  edit(item: string, content: Content, base: string[]): Promise<void> {
    return this.exclusive(async () => {
      const draft = this.drafts[item];
      if (draft && !base.includes(draft.id)) throw new Error('this item has a newer draft');
      const parents = base.flatMap((id) => (id === draft?.id ? draft.parents : [this.sealedAs.get(id) ?? id]));
      this.drafts = { ...this.drafts, [item]: { id: newId(), parents: [...new Set(parents)], content } };
      await this.save();
    });
  }

  // ---- sync ----

  sync(): Promise<SyncResult> {
    return this.exclusive(async () => {
      if (this.alarm) return 'alarm';
      try {
        const before = this.state;
        const have = await this.pull();
        if (this.state !== before) await this.save();
        if (this.removed) return 'removed';
        await this.sealDrafts();
        return (await this.push(have)) ? 'synced' : 'offline';
      } catch (error) {
        return this.failed(error);
      }
    });
  }

  /** The person has read the alarm and wants to ask the server again. */
  clearAlarm(): Promise<void> {
    return this.exclusive(async () => {
      this.alarm = null;
      await this.save();
    });
  }

  private async failed(error: unknown): Promise<SyncResult> {
    if (!(error instanceof Refused)) return 'offline';
    const alarm = { reason: error.reason, detail: error.message };
    this.alarm = alarm;
    await this.save().catch(() => (this.alarm = alarm)); // a full disk must not hide it
    return 'alarm';
  }

  /** Takes in the server's answer completely, or throws and leaves the state as it was. */
  private async pull(): Promise<Have> {
    const mine = Object.fromEntries(Object.entries(headsOf(this.state)).map(([id, head]) => [id, head.seq]));
    const answer = parseSync(await this.post('sync', { vault: this.state.vault, have: { roster: this.state.roster.length, logs: mine } }));

    if (answer.have.roster < this.state.roster.length) throw new Refused('rollback', 'the list of devices got shorter');
    for (const [id, seq] of Object.entries(mine)) {
      const known = id === this.me ? this.acked : seq;
      if ((answer.have.logs[id] ?? 0) < known) throw new Refused('rollback', `the server had ${known} entries and now shows ${answer.have.logs[id] ?? 0}`);
    }
    if ((answer.have.logs[this.me] ?? 0) > (mine[this.me] ?? 0) || (answer.logs[this.me]?.length ?? 0) > 0) {
      throw new Refused('own-history', 'the server has entries from this device that this device did not write');
    }

    const quiet = answer.roster.length === 0 && Object.keys(answer.logs).length === 0;
    const next = quiet ? this.state : extend(this.state, answer);
    for (const [id, seq] of Object.entries(answer.have.logs)) {
      if (id !== this.me && (next.logs[id]?.length ?? 0) !== seq) throw new Refused('missing-entry', 'the server says it has more than it gave');
    }
    if (next.roster.length !== answer.have.roster) throw new Refused('missing-entry', 'part of the list of devices');

    if (quiet) return answer.have;

    const keys = next.roster.length === this.state.roster.length ? this.vaultKeys : vaultKeys(next, this.keys);
    const names = deviceNames(next, keys);
    for (const [id, log] of Object.entries(next.logs)) {
      for (const { entry } of log.slice(this.state.logs[id]?.length ?? 0)) {
        // Only a removed device may meet a key that it was not given.
        if (keys.has(entry.epoch) || isMember(next, this.me)) openContent(keys, entry);
      }
    }
    this.state = next;
    this.vaultKeys = keys;
    this.names = names;
    return answer.have;
  }

  /** Drafts become signed entries under the newest vault key, and are saved before they are sent. */
  private async sealDrafts() {
    const drafts = Object.entries(this.drafts);
    if (drafts.length === 0) return;
    let next = this.state;
    const seen = headsOf(this.state);
    delete seen[this.me];
    const position = next.roster.at(-1)!;
    const sealed: [string, string][] = [];
    for (const [item, draft] of drafts) {
      const log = next.logs[this.me] ?? [];
      const at = { vault: next.vault, epoch: position.epoch, item, device: this.me, seq: log.length + 1 };
      const entry = signEntry(
        {
          v: 1, t: 'item', ...at, prev: log.at(-1)?.hash ?? START, roster: { n: position.entry.n, hash: position.hash }, seen,
          parents: draft.parents, ...sealContent(this.vaultKeys.get(at.epoch)!, at, draft.content),
        },
        this.keys,
      );
      next = extend(next, { roster: [], logs: { [this.me]: [entry] } }, true);
      sealed.push([draft.id, next.logs[this.me]!.at(-1)!.hash]);
    }
    this.state = next;
    this.drafts = {};
    for (const [id, hash] of sealed) this.sealedAs.set(id, hash);
    await this.save();
  }

  private async push(have: Have): Promise<boolean> {
    const own = this.state.logs[this.me] ?? [];
    const missing = own.slice(have.logs[this.me] ?? 0).map((logged) => logged.envelope);
    if (missing.length > 0) {
      const answer = object(await this.post('push', { vault: this.state.vault, device: this.me, entries: missing }), ['ok'], 'push answer');
      if (answer.ok !== true) return false; // The roster changed under us. The next sync says how.
    }
    if (this.acked !== own.length) {
      this.acked = own.length;
      await this.save();
    }
    return true;
  }

  // ---- devices ----

  /** Opens the offer that the new device left for this pairing code. Null: nothing there yet. */
  async readOffer(pairing: Uint8Array): Promise<Offer | null> {
    const answer = object(await this.post('room/read', { room: room(pairing), slot: 'offer' }), ['box'], 'room');
    if (answer.box === null) return null;
    const box = openFrom(derive(pairing, 'ztv/1/pair-offer'), 'pair-offer', hex(answer.box, null, 'offer'));
    const offer = object(box, ['v', 'sign', 'agree', 'name'], 'offer');
    if (offer.v !== 1 || typeof offer.name !== 'string') throw new Refused('bad-format', 'offer');
    return { name: offer.name, sign: hex(offer.sign, 32, 'sign'), agree: hex(offer.agree, 32, 'agree') };
  }

  /** The person has confirmed the offer. Adds the device, then tells it which vault it joined. */
  async approve(pairing: Uint8Array, offer: Offer): Promise<SyncResult> {
    const id = idOf(offer);
    // Every device refuses an id that was used before, so signing a removed one in again would stop them all.
    const result = await this.change(() => (this.state.members[id] ? null : this.addOp(offer)));
    if (result !== 'synced') return result;
    if (!isMember(this.state, id)) throw new Error('This device was removed before. Erase its copy and pair it again.');
    const last = this.state.roster.at(-1)!;
    const box = sealFor(derive(pairing, 'ztv/1/pair-welcome'), 'pair-welcome', { v: 1, vault: this.state.vault, n: last.entry.n, hash: last.hash });
    await this.post('room/write', { room: room(pairing), slot: 'welcome', box });
    return 'synced';
  }

  /** New vault key for everyone who stays. The removed device keeps what it already had. */
  remove(device: string): Promise<SyncResult> {
    return this.change(() => {
      if (!isMember(this.state, device)) return null;
      const { vault } = this.state;
      const epoch = this.epoch + 1;
      const vaultKey = randomBytes(32);
      const staying = activeMembers(this.state).filter(([id]) => id !== device);
      return {
        k: 'remove',
        device,
        cut: headsOf(this.state)[device] ?? { seq: 0, hash: START },
        wraps: Object.fromEntries(staying.map(([id, m]) => [id, wrapKey(vaultKey, m.agree, vault, epoch, id)])),
        old: sealOldKey(vaultKey, this.vaultKeys.get(epoch - 1)!, vault, epoch),
      };
    });
  }

  private addOp(offer: Offer): Op {
    const { vault } = this.state;
    const vaultKey = this.vaultKeys.get(this.epoch)!;
    const id = idOf(offer);
    return {
      k: 'add',
      device: { sign: offer.sign, agree: offer.agree },
      wraps: { [id]: wrapKey(vaultKey, offer.agree, vault, this.epoch, id) },
      names: { [id]: sealName(vaultKey, offer.name, vault, id) },
    };
  }

  /** Signs one roster entry on top of what we know. False: someone else was first. */
  private async commit(op: Op): Promise<boolean> {
    const last = this.state.roster.at(-1)!;
    const entry = signEntry(
      { v: 1, t: 'roster', vault: this.state.vault, n: last.entry.n + 1, prev: last.hash, author: this.me, seen: this.confirmedHeads(), op },
      this.keys,
    );
    const answer = object(await this.post('roster', { vault: this.state.vault, entry }), ['ok'], 'roster answer');
    return answer.ok === true;
  }

  /** Never point at our own unsent entries: the others would think that the server dropped them. */
  private confirmedHeads() {
    const heads = headsOf(this.state);
    delete heads[this.me];
    if (this.acked > 0) heads[this.me] = { seq: this.acked, hash: this.state.logs[this.me]![this.acked - 1]!.hash };
    return heads;
  }

  /** Sync, sign the change on top of the newest roster, and sync again until it is in there. */
  private async change(next: () => Op | null): Promise<SyncResult> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const result = await this.sync();
      if (result !== 'synced') return result;
      const failure = await this.exclusive(async () => {
        const op = next();
        if (op === null) return 'synced';
        // A lost answer or a "no" both mean: look at the roster again.
        await this.commit(op);
        return null;
      }).catch((error) => this.failed(error));
      if (failure) return failure;
    }
    const result = await this.sync();
    return result === 'synced' && next() !== null ? 'offline' : result;
  }

  // ---- housekeeping ----

  /**
   * Refuses new work at once, lets running work finish, then wipes the keys. Wiping under a
   * running sync would encrypt the state file with a key of zeros.
   */
  lock(): Promise<void> {
    const done = this.exclusive(async () => {
      wipe(this.keys.signSecret, this.keys.agreeSecret, this.keys.local, ...this.vaultKeys.values());
      this.vaultKeys.clear();
      this.drafts = {};
    });
    this.locked = true;
    return done;
  }

  private readKeys() {
    this.vaultKeys = vaultKeys(this.state, this.keys);
    this.names = deviceNames(this.state, this.vaultKeys);
  }

  private current() {
    const { state, vaultKeys, names, drafts, acked, alarm } = this;
    return { state, vaultKeys, names, drafts, acked, alarm };
  }

  /**
   * A failed save goes back to what the file holds. Otherwise an entry could be sent that a restart
   * forgets, and its number would be used again.
   */
  private async save(): Promise<void> {
    const text = JSON.stringify({
      vault: this.state.vault,
      roster: this.state.roster.map((l) => l.envelope),
      logs: Object.fromEntries(Object.entries(this.state.logs).map(([id, log]) => [id, log.map((l) => l.envelope)])),
      acked: this.acked,
      drafts: this.drafts,
      alarm: this.alarm,
    });
    try {
      await this.storage.write(seal(this.keys.local, utf8ToBytes(text), aad('state')));
    } catch (error) {
      Object.assign(this, this.saved);
      throw error;
    }
    this.saved = this.current();
  }

  /** One change at a time, so a tap during a sync cannot interleave with it. */
  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    if (this.locked) return Promise.reject(new Error('the vault is locked'));
    const run = this.queue.then(work, work);
    this.queue = run.catch(() => undefined);
    return run;
  }
}

const room = (pairing: Uint8Array) => bytesToHex(derive(pairing, 'ztv/1/pair-room'));

/** The new device's half of pairing: keys, a one-time secret, and an offer only that secret can make. */
export async function offerDevice(name: string, post: Post) {
  const secret = randomBytes(32);
  const pairing = newCodeSecret();
  const keys = deviceKeys(secret);
  const box = sealFor(derive(pairing, 'ztv/1/pair-offer'), 'pair-offer', { v: 1, sign: keys.sign, agree: keys.agree, name });
  await post('room/write', { room: room(pairing), slot: 'offer', box });
  return { secret, pairing };
}
