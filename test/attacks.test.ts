// One test per attack in docs/threat-model.md. Each checks that the attack really happened, that
// the client names it, and that the client keeps the good state it had.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Attack } from '../server/hostile.ts';
import { Vault, offerDevice } from '../src/client.ts';
import { newCodeSecret } from '../src/protocol/codes.ts';
import { openContent, sealContent, sealFor, vaultKeys } from '../src/protocol/content.ts';
import { bytesToHex, derive, deviceKeys, hexToBytes, randomBytes } from '../src/protocol/crypto.ts';
import { Refused, START, entryHash, parseItem, parseRoster, rosterHash, signEntry } from '../src/protocol/format.ts';
import type { Envelope, ItemEntry, Reason } from '../src/protocol/format.ts';
import type { State } from '../src/protocol/state.ts';
import { Device, firstDevice, pair, picture } from './world.ts';

const note = (title: string) => ({ title, body: 'fake body' });
const refused = (reason: Reason) => (error: unknown) => error instanceof Refused && error.reason === reason;

/** A phone with one known item, a laptop that has just pushed three more, and an honest server. */
async function scene() {
  const { server, device: phone, recovery } = await firstDevice();
  const laptop = await pair(phone, 'Laptop');
  await phone.vault.add(note('Known'));
  await phone.vault.sync();
  await laptop.vault.sync();
  for (const title of ['One', 'Two', 'Three']) await laptop.vault.add(note(title));
  await laptop.vault.sync();
  return { server, phone, laptop, recovery };
}

/** The alarm is raised, the state is as before, it survives a restart, and an honest answer heals it. */
async function refuses(phone: Device, reason: Reason, heal: () => void = () => phone.server.start(null)) {
  const before = picture(phone.vault);
  assert.equal(await phone.vault.sync(), 'alarm');
  assert.equal(phone.vault.alarm!.reason, reason);
  assert.deepEqual(picture(phone.vault), before);
  await phone.restart();
  assert.equal(phone.vault.alarm!.reason, reason);
  assert.deepEqual(picture(phone.vault), before);
  heal();
  assert.equal(await phone.vault.sync(), 'alarm', 'sync stays off until the person decides');
  await phone.vault.clearAlarm();
  assert.equal(await phone.vault.sync(), 'synced');
}

const lies: [Attack, Reason][] = [
  ['change-content', 'bad-signature'],
  ['change-signature', 'bad-signature'],
  ['replay', 'broken-chain'],
  ['reorder', 'broken-chain'],
  ['drop-middle', 'broken-chain'],
  ['claim-more', 'missing-entry'],
  ['add-own-device', 'bad-signature'],
  ['fake-own-entry', 'own-history'],
];
for (const [attack, reason] of lies) {
  test(`attack: ${attack}`, async () => {
    const { server, phone } = await scene();
    server.start(attack);
    await refuses(phone, reason, () => {
      assert.ok(server.fired > 0, 'the attack must really have happened');
      server.start(null);
    });
    assert.equal(phone.titles().length, 4);
  });
}

test('attack: drop-and-hide, a whole device left out, is found because another device saw it', async () => {
  const { server, device: phone } = await firstDevice();
  const laptop = await pair(phone, 'Laptop');
  const tablet = await pair(phone, 'Tablet');
  // The tablet writes after it has seen the laptop's entry. The order in the answer decides which
  // log is hidden, and the laptop wrote first.
  await laptop.vault.add(note('From laptop'));
  await laptop.vault.sync();
  await tablet.vault.sync();
  await tablet.vault.add(note('From tablet'));
  await tablet.vault.sync();
  server.start('drop-and-hide');
  await refuses(phone, 'missing-entry');
  assert.equal(server.store.data.vaults[Object.keys(server.store.data.vaults)[0]!]!.roster.length, 3);
});

test('attack: rollback of the whole server to an older valid state', async () => {
  const { server, phone, laptop } = await scene();
  server.takeSnapshot();
  await laptop.vault.add(note('Newest'));
  await laptop.vault.sync();
  await phone.vault.sync();
  const newest = structuredClone(server.store.data);
  server.rollBack();
  await refuses(phone, 'rollback', () => (server.store.data = newest));
  assert.ok(phone.titles().includes('Newest'));
});

test('attack: rollback that undoes the removal of a device', async () => {
  const { server, phone, laptop } = await scene();
  server.takeSnapshot();
  await phone.vault.remove(laptop.vault.me);
  const newest = structuredClone(server.store.data);
  server.rollBack();
  await refuses(phone, 'rollback', () => (server.store.data = newest));
  assert.equal(phone.vault.epoch, 2);
});

test('attack: accept-and-forget, the server confirms an entry and throws it away', async () => {
  const { server, phone } = await scene();
  await phone.vault.sync();
  await phone.vault.add(note('Swallowed'));
  server.start('accept-and-forget');
  assert.equal(await phone.vault.sync(), 'synced');
  assert.equal(server.fired, 1);
  server.start(null);
  assert.equal(await phone.vault.sync(), 'alarm');
  assert.equal(phone.vault.alarm!.reason, 'rollback');
  assert.ok(phone.titles().includes('Swallowed'));
});

/** The same log with every entry about another item, signed again with the device's own key. */
function forkLog(log: Envelope[], secret: Uint8Array): Envelope[] {
  const keys = deviceKeys(secret);
  let prev = START;
  return log.map((envelope) => {
    const signed = signEntry({ ...parseItem(envelope.p), item: 'ab'.repeat(16), parents: [], prev }, keys);
    prev = entryHash(signed);
    return signed;
  });
}

test('attack: two histories from a copied device key, found when an entry links them', async () => {
  const { server, phone, laptop } = await scene();
  await phone.vault.sync();
  const vault = Object.values(server.store.data.vaults)[0]!;
  const real = vault.logs[laptop.vault.me]!;
  // Every signature in the second history is valid. Only the phone's "seen" list gives it away.
  const error = await pairAgainst(phone, () => (vault.logs[laptop.vault.me] = forkLog(real, laptop.secret)), () => (vault.logs[laptop.vault.me] = real));
  assert.ok(refused('split-history')(error), String(error));
});

/** Pairs a device while the server shows it something else, and returns the error it stops with. */
async function pairAgainst(member: Device, lie: () => void, stop: () => void): Promise<unknown> {
  const fresh = new Device(member.server);
  const { secret, pairing } = await offerDevice('New', fresh.post);
  await member.vault.approve(pairing, (await member.vault.readOffer(pairing))!);
  lie();
  try {
    await Vault.join(secret, pairing, fresh.disk, fresh.post);
    return null;
  } catch (error) {
    assert.equal(fresh.disk.text, null, 'nothing may be saved');
    return error;
  } finally {
    stop();
  }
}

test('attack: rollback shown to a device that has just been paired', async () => {
  const { server, phone, laptop } = await scene();
  await phone.vault.sync();
  const vault = Object.values(server.store.data.vaults)[0]!;
  const full = vault.logs[laptop.vault.me]!;
  const error = await pairAgainst(phone, () => (vault.logs[laptop.vault.me] = full.slice(0, 1)), () => (vault.logs[laptop.vault.me] = full));
  assert.ok(refused('missing-entry')(error), String(error));
});

test('attack: the server puts its own key into the pairing', async () => {
  const { server, phone } = await scene();
  const before = server.store.data.vaults[Object.keys(server.store.data.vaults)[0]!]!.roster.length;
  const { pairing } = await offerDevice('Laptop 2', phone.post);
  const room = Object.values(server.store.data.rooms).at(-1)!;
  const spy = deviceKeys(randomBytes(32));
  const guess = newCodeSecret(); // the server never saw the code
  room.offer = sealFor(derive(guess, 'ztv/1/pair-offer'), 'pair-offer', { v: 1, sign: spy.sign, agree: spy.agree, name: 'Laptop 2' });
  await assert.rejects(phone.vault.readOffer(pairing), refused('fake-pairing'));
  assert.equal(server.store.data.vaults[Object.keys(server.store.data.vaults)[0]!]!.roster.length, before);
});

test('attack: the server leads a new device into a vault of its own', async () => {
  const { server, phone } = await scene();
  const { device: spy } = await firstDevice(server, 'Phone');
  const fresh = new Device(server);
  const { secret, pairing } = await offerDevice('Laptop 2', fresh.post);
  await phone.vault.approve(pairing, (await phone.vault.readOffer(pairing))!);
  const spyVault = Object.keys(server.store.data.vaults)[1]!;
  // It cannot write a welcome of its own...
  const room = Object.values(server.store.data.rooms).at(-1)!;
  const real = room.welcome!;
  room.welcome = sealFor(derive(newCodeSecret(), 'ztv/1/pair-welcome'), 'pair-welcome', { v: 1, vault: spyVault, n: 0, hash: '00'.repeat(32) });
  await assert.rejects(Vault.join(secret, pairing, fresh.disk, fresh.post), refused('fake-pairing'));
  // ...and it cannot answer the real welcome with another vault.
  room.welcome = real;
  fresh.wire = (path, send) =>
    path === 'sync' ? server.store.handle('sync', { vault: spyVault, have: { roster: 0, logs: {} } }) : send();
  await assert.rejects(Vault.join(secret, pairing, fresh.disk, fresh.post), refused('wrong-vault'));
  assert.ok(spy);
});

test('attack: the server builds a fake vault for someone who restores', async () => {
  const { server, phone, recovery } = await scene();
  const [id, vault] = Object.entries(server.store.data.vaults)[0]!;
  const genesis = JSON.parse(vault.roster[0]!.p);
  const spy = deviceKeys(randomBytes(32));
  // It knows the public recovery key, so it can name it, but it cannot sign with it.
  const fake = signEntry({ ...genesis, author: spy.id, op: { ...genesis.op, device: { sign: spy.sign, agree: spy.agree },
    wraps: { [spy.id]: 'ab', [deviceKeys(recovery).id]: 'ab' }, names: { [spy.id]: 'ab' } } }, spy);
  server.store.data.vaults[id] = { roster: [{ ...fake, r: fake.s }], logs: {} };
  const fresh = new Device(server);
  await assert.rejects(Vault.restore(fresh.secret, recovery, 'New', fresh.disk, fresh.post), refused('bad-signature'));
  assert.equal(fresh.disk.text, null);
  assert.ok(phone);
});

test('attack: a removed device and the server work together', async () => {
  const { server, phone, laptop, recovery } = await scene();
  const tablet = await pair(phone, 'Tablet');
  const keys = deviceKeys(laptop.secret);
  await phone.vault.remove(laptop.vault.me);
  await phone.vault.add(note('Not for the laptop'));
  await phone.vault.sync();
  await tablet.vault.sync();
  const [id, vault] = Object.entries(server.store.data.vaults)[0]!;

  // It cannot read what was written later: no wrap for it, and the old key does not open the new one.
  const removal = JSON.parse(vault.roster.at(-1)!.p);
  assert.ok(!(keys.id in removal.op.wraps));
  assert.equal(await laptop.vault.sync(), 'removed');
  assert.ok(!laptop.titles().includes('Not for the laptop'));
  assert.ok(laptop.titles().includes('Known'), 'it does keep what it had');

  // Not even when it ignores the epoch and tries every key it holds on the new entry.
  const newest = parseItem(vault.logs[phone.vault.me]!.at(-1)!.p);
  const held = vaultKeys((laptop.vault as unknown as { state: State }).state, keys);
  assert.deepEqual([newest.epoch, [...held.keys()]], [2, [1]]);
  assert.throws(() => openContent(new Map([[2, held.get(1)!]]), newest), refused('unreadable'));

  // It cannot write either: not by going on with its log under the old roster position...
  const last = JSON.parse(vault.logs[keys.id]!.at(-1)!.p);
  vault.logs[keys.id]!.push(signEntry({ ...last, seq: last.seq + 1, prev: entryHash(vault.logs[keys.id]!.at(-1)!) }, keys));
  await refuses(tablet, 'after-removal', () => vault.logs[keys.id]!.pop());

  // ...and not by adding itself again.
  const spy = deviceKeys(randomBytes(32));
  vault.roster.push(signEntry({ v: 1, t: 'roster', vault: id, n: vault.roster.length, prev: rosterHash(vault.roster.at(-1)!), author: keys.id, seen: {},
    op: { k: 'add', device: { sign: spy.sign, agree: spy.agree }, wraps: { [spy.id]: 'ab' }, names: { [spy.id]: 'ab' } } }, keys));
  await refuses(tablet, 'not-a-member', () => vault.roster.pop());
  assert.ok(recovery);
});

test('attack: a key list that still includes the removed device', async () => {
  const { server, phone, laptop } = await scene();
  await phone.vault.sync();
  const tablet = await pair(phone, 'Tablet');
  await phone.vault.remove(laptop.vault.me);
  // Even with the phone's own signature, everyone else refuses the change.
  const roster = Object.values(server.store.data.vaults)[0]!.roster;
  const honest = roster.at(-1)!;
  const removal = parseRoster(honest.p);
  if (removal.op.k !== 'remove') throw new Error('expected the removal');
  removal.op.wraps[laptop.vault.me] = removal.op.wraps[phone.vault.me]!;
  roster[roster.length - 1] = signEntry(removal, deviceKeys(phone.secret));
  await refuses(tablet, 'wrong-key-list', () => (roster[roster.length - 1] = honest));
});

test('attack: a signed message with a version or a field this app does not know', async () => {
  const { server, phone, laptop } = await scene();
  const log = Object.values(server.store.data.vaults)[0]!.logs[laptop.vault.me]!;
  const honest = log[0]!;
  const entry = parseItem(honest.p);
  const before = picture(phone.vault);
  for (const odd of [{ ...entry, v: 2 }, { ...entry, note: 'hidden' }, { ...entry, epoch: 0.5 }]) {
    log[0] = signEntry(odd as ItemEntry, deviceKeys(laptop.secret));
    assert.equal(await phone.vault.sync(), 'alarm');
    assert.equal(phone.vault.alarm!.reason, 'bad-format');
    assert.deepEqual(picture(phone.vault), before);
    await phone.vault.clearAlarm();
  }
  log[0] = honest;
  assert.equal(await phone.vault.sync(), 'synced');
});

test('not detected: "nothing new" looks honest until the codes are compared', async () => {
  const { server, phone, laptop } = await scene();
  server.start('forget-newest');
  assert.equal(await phone.vault.sync(), 'synced');
  assert.ok(server.fired > 0);
  assert.deepEqual(phone.titles(), ['Known']);
  // The person holds both screens side by side.
  server.start(null);
  await laptop.vault.sync();
  assert.notEqual(phone.vault.compareCode, laptop.vault.compareCode);
  await phone.vault.sync();
  assert.equal(phone.vault.compareCode, laptop.vault.compareCode);
});

test('not detected at restore: a server that leaves out entries newer than the last roster change', async () => {
  const { server, phone, laptop, recovery } = await scene();
  const vault = Object.values(server.store.data.vaults)[0]!;
  vault.logs[laptop.vault.me] = vault.logs[laptop.vault.me]!.slice(0, 1);
  const fresh = new Device(server);
  fresh.vault = (await Vault.restore(fresh.secret, recovery, 'New', fresh.disk, fresh.post))!;
  assert.deepEqual(fresh.titles(), ['Known', 'One']);
  assert.ok(phone);
});

test('the state file on the phone: changed or cut short is refused', async () => {
  const { phone } = await scene();
  const good = phone.disk.text!;
  const bytes = hexToBytes(good);
  bytes[100]! ^= 1;
  phone.disk.text = bytesToHex(bytes);
  await assert.rejects(phone.restart());
  phone.disk.text = good.slice(0, -64);
  await assert.rejects(phone.restart());
});

test('not detected: a server that answers with our own counts hides a rollback and a swallowed entry', async () => {
  const { server, phone, laptop, recovery } = await scene();
  await phone.vault.sync();
  server.takeSnapshot();
  await phone.vault.add(note('Swallowed'));
  const echo: Device['wire'] = (path, send, body) => {
    if (path === 'push') return { ok: true };
    return path === 'sync' ? { have: body.have, roster: [], logs: {} } : send();
  };
  phone.wire = echo;
  assert.equal(await phone.vault.sync(), 'synced');
  await phone.restart();
  assert.equal(await phone.vault.sync(), 'synced');
  assert.equal(phone.vault.unsent, 0);
  // The person holds both screens side by side.
  await laptop.vault.sync();
  assert.ok(!laptop.titles().includes('Swallowed'));
  assert.notEqual(phone.vault.compareCode, laptop.vault.compareCode);
  assert.ok(recovery);
});

test('attack: a removed device asks to be added again with its old keys', async () => {
  const { server, phone, laptop } = await scene();
  const tablet = await pair(phone, 'Tablet');
  await phone.vault.remove(laptop.vault.me);
  const keys = deviceKeys(laptop.secret);
  const roster = Object.values(server.store.data.vaults)[0]!.roster;
  const length = roster.length;
  await assert.rejects(phone.vault.approve(newCodeSecret(), { name: 'Laptop', sign: keys.sign, agree: keys.agree }), /removed before/);
  assert.equal(roster.length, length);
  for (const device of [phone, tablet]) assert.equal(await device.vault.sync(), 'synced');
});

test('attack: the person goes back while a device joins, and the secrets are wiped under it', async () => {
  const { server, phone } = await scene();
  const spyVault = (await firstDevice(server, 'Phone')).device;
  const fresh = new Device(server);
  const { secret, pairing } = await offerDevice('New', fresh.post);
  await phone.vault.approve(pairing, (await phone.vault.readOffer(pairing))!);
  const [id, vault] = Object.entries(server.store.data.vaults)[1]!;
  fresh.wire = (path, send) => {
    if (path !== 'room/read') return send();
    secret.fill(0);
    pairing.fill(0);
    // What a server can make when the key is known to be zeros.
    return { box: sealFor(derive(new Uint8Array(16), 'ztv/1/pair-welcome'), 'pair-welcome', { v: 1, vault: id, n: 0, hash: rosterHash(vault.roster[0]!) }) };
  };
  await assert.rejects(Vault.join(secret, pairing, fresh.disk, fresh.post), refused('fake-pairing'));
  assert.equal(fresh.disk.text, null);
  assert.ok(spyVault);
});

test('attack: roster changes that nobody was allowed to make', async () => {
  const { server, phone, laptop, recovery } = await scene();
  await phone.vault.sync();
  const [id, vault] = Object.entries(server.store.data.vaults)[0]!;
  const tablet = deviceKeys(randomBytes(32));
  const head = { seq: 3, hash: entryHash(vault.logs[laptop.vault.me]!.at(-1)!) };
  const recoveryKeys = deviceKeys(recovery);
  const at = (author: string) => ({ v: 1 as const, t: 'roster' as const, vault: id, n: vault.roster.length, prev: rosterHash(vault.roster.at(-1)!), author, seen: {} });
  const remove = { k: 'remove' as const, device: laptop.vault.me, cut: head, wraps: { [phone.vault.me]: 'ab', [recoveryKeys.id]: 'ab' }, old: 'ab' };
  const add = { k: 'add' as const, device: { sign: tablet.sign, agree: tablet.agree }, wraps: { [tablet.id]: 'ab', [laptop.vault.me]: 'ab' }, names: { [tablet.id]: 'ab' } };
  const cases: [string, Envelope, Reason][] = [
    ['a removal in the phone\'s name, signed by somebody else', signEntry({ ...at(phone.vault.me), op: remove }, tablet), 'bad-signature'],
    ['a removal by the recovery key', signEntry({ ...at(recoveryKeys.id), op: remove }, recoveryKeys), 'not-a-member'],
    ['an added device with a key for one more reader', signEntry({ ...at(phone.vault.me), op: add }, deviceKeys(phone.secret)), 'wrong-key-list'],
  ];
  for (const [what, envelope, reason] of cases) {
    vault.roster.push(envelope);
    assert.equal(await phone.vault.sync(), 'alarm', what);
    assert.equal(phone.vault.alarm!.reason, reason, what);
    vault.roster.pop();
    await phone.vault.clearAlarm();
  }
  assert.equal(await phone.vault.sync(), 'synced');
});

test('attack: a welcome for the right vault with another history', async () => {
  const { server, phone } = await scene();
  const fresh = new Device(server);
  const { secret, pairing } = await offerDevice('New', fresh.post);
  await phone.vault.approve(pairing, (await phone.vault.readOffer(pairing))!);
  const [id, vault] = Object.entries(server.store.data.vaults)[0]!;
  Object.values(server.store.data.rooms).at(-1)!.welcome =
    sealFor(derive(pairing, 'ztv/1/pair-welcome'), 'pair-welcome', { v: 1, vault: id, n: vault.roster.length - 1, hash: '00'.repeat(32) });
  await assert.rejects(Vault.join(secret, pairing, fresh.disk, fresh.post), refused('split-history'));
});

test('a member that writes something that is not a note sets off an alarm, not a crash', async () => {
  const { server, phone, laptop } = await scene();
  const [id, vault] = Object.entries(server.store.data.vaults)[0]!;
  const log = vault.logs[laptop.vault.me]!;
  const last = parseItem(log.at(-1)!.p);
  const at = { vault: id, epoch: 1, item: 'ab'.repeat(16), device: laptop.vault.me, seq: 4 };
  const key = vaultKeys((laptop.vault as unknown as { state: State }).state, deviceKeys(laptop.secret)).get(1)!;
  const odd = signEntry({ ...last, ...at, parents: [], prev: entryHash(log.at(-1)!), ...sealContent(key, at, null as never) }, deviceKeys(laptop.secret));
  log.push(odd);
  await refuses(phone, 'unreadable', () => log.pop());
});
