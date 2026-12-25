// Normal use, crashes and conflicts. The server behaves here.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Vault } from '../src/client.ts';
import { readCode, writeCode } from '../src/protocol/codes.ts';
import { randomBytes } from '../src/protocol/crypto.ts';
import { Device, firstDevice, pair, picture } from './world.ts';

const note = (title: string, body = 'fake body') => ({ title, body });

test('two devices see each other\'s edits and show the same comparison code', async () => {
  const { device: phone } = await firstDevice();
  const laptop = await pair(phone, 'Laptop');
  const item = await phone.vault.add(note('Wifi'));
  assert.equal(phone.vault.unsent, 1);
  assert.equal(await phone.vault.sync(), 'synced');
  assert.equal(phone.vault.unsent, 0);
  await laptop.vault.sync();
  const [seen] = laptop.vault.view(item).versions;
  assert.deepEqual([seen!.content, seen!.device], [note('Wifi'), 'Phone']);

  await laptop.vault.edit(item, note('Wifi at home'), [seen!.id]);
  await laptop.vault.sync();
  await phone.vault.sync();
  assert.deepEqual(phone.titles(), ['Wifi at home']);
  assert.equal(phone.vault.compareCode, laptop.vault.compareCode);
});

test('offline edits of one item: both versions stay, and the person\'s choice reaches both', async () => {
  const { device: phone } = await firstDevice();
  const laptop = await pair(phone, 'Laptop');
  const item = await phone.vault.add(note('Door code', 'old'));
  await phone.vault.sync();
  await laptop.vault.sync();
  const base = phone.vault.view(item).versions.map((v) => v.id);
  await phone.vault.edit(item, note('Door code', 'from phone'), base);
  await laptop.vault.edit(item, note('Door code', 'from laptop'), base);
  await phone.vault.sync();
  await laptop.vault.sync();
  await phone.vault.sync();
  for (const d of [phone, laptop]) {
    const bodies = d.vault.view(item).versions.map((v) => ('body' in v.content ? v.content.body : ''));
    assert.deepEqual(bodies.sort(), ['from laptop', 'from phone']);
  }
  await phone.vault.edit(item, note('Door code', 'from laptop'), phone.vault.view(item).versions.map((v) => v.id));
  await phone.vault.sync();
  await laptop.vault.sync();
  assert.equal(laptop.vault.view(item).versions.length, 1);
  assert.deepEqual(picture(laptop.vault), picture(phone.vault));
});

test('a version that arrives while the editor is open is not overwritten', async () => {
  const { device: phone } = await firstDevice();
  const laptop = await pair(phone, 'Laptop');
  const item = await phone.vault.add(note('List', '1'));
  const base = phone.vault.view(item).versions.map((v) => v.id); // a draft: sealed by the sync below
  await phone.vault.sync();
  await laptop.vault.sync();
  await laptop.vault.edit(item, note('List', '2'), laptop.vault.view(item).versions.map((v) => v.id));
  await laptop.vault.sync();
  await phone.vault.sync();
  await phone.vault.edit(item, note('List', '3'), base);
  assert.equal(phone.vault.view(item).versions.length, 2);
});

test('deleting removes the item everywhere; deleting against an edit is a conflict', async () => {
  const { device: phone } = await firstDevice();
  const laptop = await pair(phone, 'Laptop');
  const [gone, kept] = [await phone.vault.add(note('Gone')), await phone.vault.add(note('Kept'))];
  await phone.vault.sync();
  await laptop.vault.sync();
  const ids = (d: Device, item: string) => d.vault.view(item).versions.map((v) => v.id);
  await phone.vault.edit(gone, { deleted: true }, ids(phone, gone));
  await phone.vault.edit(kept, { deleted: true }, ids(phone, kept));
  await laptop.vault.edit(kept, note('Kept, edited'), ids(laptop, kept));
  await phone.vault.sync();
  await laptop.vault.sync();
  assert.deepEqual(laptop.titles(), ['(deleted)', 'Kept, edited']);
});

for (const [name, wire] of Object.entries({
  'before the server got the entry': () => {
    throw new Error('killed');
  },
  'after the server got the entry but before the answer': (send: () => unknown) => {
    send();
    throw new Error('killed');
  },
})) {
  test(`killed in the middle of a sync, ${name}: nothing is lost or written twice`, async () => {
    const { device: phone } = await firstDevice();
    const laptop = await pair(phone, 'Laptop');
    await phone.vault.add(note('Survives'));
    phone.wire = (path, send) => (path === 'push' ? wire(send) : send());
    assert.equal(await phone.vault.sync(), 'offline');
    phone.wire = (_path, send) => send();
    await phone.restart();
    assert.equal(phone.vault.unsent, 1);
    assert.equal(await phone.vault.sync(), 'synced');
    assert.equal(await laptop.vault.sync(), 'synced');
    assert.deepEqual(laptop.titles(), ['Survives']);
    assert.equal(Object.values(phone.server.store.data.vaults)[0]!.logs[phone.vault.me]!.length, 1);
  });
}

test('killed before the draft is sealed: the draft is still there', async () => {
  const { device: phone } = await firstDevice();
  phone.online = false;
  await phone.vault.add(note('Draft'));
  await phone.restart();
  assert.deepEqual(phone.titles(), ['Draft']);
  assert.equal(await phone.vault.sync(), 'offline');
});

test('a removed device learns it, and a later device can still read the old items', async () => {
  const { device: phone } = await firstDevice();
  const laptop = await pair(phone, 'Laptop');
  await phone.vault.add(note('Before'));
  assert.equal(await phone.vault.remove(laptop.vault.me), 'synced');
  assert.equal(phone.vault.epoch, 2);
  await phone.vault.add(note('After'));
  await phone.vault.sync();
  assert.equal(await laptop.vault.sync(), 'removed');
  assert.deepEqual(laptop.titles(), ['Before']);
  const tablet = await pair(phone, 'Tablet');
  assert.deepEqual(tablet.titles(), ['After', 'Before']);
  assert.deepEqual(tablet.vault.devices().map((d) => [d.name, d.removed]), [['Phone', false], ['Laptop', true], ['Tablet', false]]);
});

test('the recovery code brings the vault back on a new phone, also after a key change', async () => {
  const { server, device: phone, recovery } = await firstDevice();
  const laptop = await pair(phone, 'Laptop');
  await phone.vault.add(note('Old epoch'));
  await phone.vault.remove(laptop.vault.me);
  await phone.vault.add(note('New epoch'));
  await phone.vault.sync();

  const typed = readCode('recovery', writeCode('recovery', recovery).toLowerCase())!;
  const fresh = new Device(server);
  fresh.vault = (await Vault.restore(fresh.secret, typed, 'New phone', fresh.disk, fresh.post))!;
  assert.deepEqual(fresh.titles(), ['New epoch', 'Old epoch']);
  await fresh.vault.add(note('From the new phone'));
  assert.equal(await fresh.vault.sync(), 'synced');
  assert.equal(await phone.vault.sync(), 'synced');
  assert.equal(phone.titles().length, 3);
  assert.equal(await Vault.restore(randomBytes(32), randomBytes(16), 'x', fresh.disk, fresh.post), null);
});

test('two devices change the roster at once: one waits, both changes land', async () => {
  const { device: phone } = await firstDevice();
  const laptop = await pair(phone, 'Laptop');
  const tablet = await pair(phone, 'Tablet');
  await laptop.vault.sync();
  let once = true;
  phone.wire = (path, send) => {
    if (path === 'roster' && once) {
      once = false;
      return { ok: false }; // the honest server's answer when somebody else was first
    }
    return send();
  };
  assert.equal(await phone.vault.remove(tablet.vault.me), 'synced');
  assert.equal(await laptop.vault.sync(), 'synced');
  assert.equal(laptop.vault.epoch, 2);
});

test('codes: a typing mistake, the wrong kind and look-alike letters', () => {
  const secret = randomBytes(16);
  const code = writeCode('pair', secret);
  assert.deepEqual(readCode('pair', code), secret);
  assert.deepEqual(readCode('pair', code.replace(/0/g, 'o').replace(/1/g, 'l').replace(/-/g, ' ')), secret);
  assert.equal(readCode('recovery', code), null);
  assert.equal(readCode('pair', code.slice(0, -1)), null);
  const wrong = [...code].map((c, i) => code.slice(0, i) + (c === '7' ? '8' : '7') + code.slice(i + 1)).filter((c) => c !== code);
  // Ten check bits miss about 1 typing mistake in 1024. A miss only means "no such offer".
  assert.ok(wrong.filter((c) => readCode('pair', c) !== null).length <= 1);
});

test('locking during a sync lets it finish, then refuses all work and never saves with wiped keys', async () => {
  const { device: phone } = await firstDevice();
  await phone.vault.add(note('Kept'));
  const running = phone.vault.sync();
  const locking = phone.vault.lock();
  assert.equal(await running, 'synced');
  await locking;
  await assert.rejects(phone.vault.add(note('Too late')), /locked/);
  await phone.restart();
  assert.deepEqual(phone.titles(), ['Kept']);
});

test('a full disk: nothing is sent that a restart would forget', async () => {
  const { server, device: phone } = await firstDevice();
  const laptop = await pair(phone, 'Laptop');
  await phone.vault.add(note('Draft'));
  phone.disk.full = true;
  for (let i = 0; i < 3; i++) assert.equal(await phone.vault.sync(), 'offline');
  assert.equal(phone.vault.unsent, 1);
  assert.equal(Object.values(server.store.data.vaults)[0]!.logs[phone.vault.me], undefined);
  await assert.rejects(phone.vault.add(note('Lost')), /disk full/);
  assert.deepEqual(phone.titles(), ['Draft']);
  phone.disk.full = false;
  await phone.restart();
  assert.equal(await phone.vault.sync(), 'synced');
  await laptop.vault.sync();
  assert.deepEqual(laptop.titles(), ['Draft']);

  // The same for news: what could not be saved is asked for again.
  await laptop.vault.add(note('News'));
  await laptop.vault.sync();
  phone.disk.full = true;
  assert.equal(await phone.vault.sync(), 'offline');
  phone.disk.full = false;
  assert.equal(await phone.vault.sync(), 'synced');
  phone.online = false;
  await phone.restart();
  assert.deepEqual(phone.titles(), ['Draft', 'News']);
});

test('after locking, the keys are zeros and nothing more can be done', async () => {
  const { device: phone } = await firstDevice();
  const { keys, vaultKeys } = phone.vault as unknown as { keys: Record<string, Uint8Array>; vaultKeys: Map<number, Uint8Array> };
  const held = [keys.signSecret!, keys.agreeSecret!, keys.local!, ...vaultKeys.values()];
  assert.ok(held.length === 4 && held.every((key) => key.some((byte) => byte !== 0)));
  await phone.vault.lock();
  assert.ok(held.every((key) => key.every((byte) => byte === 0)));
  await assert.rejects(phone.vault.sync(), /locked/);
});
