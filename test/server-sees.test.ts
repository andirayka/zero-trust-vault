// What the server's own storage contains after normal use of every feature.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { HostileServer } from '../server/hostile.ts';
import { Store } from '../server/store.ts';
import { Vault } from '../src/client.ts';
import { writeCode } from '../src/protocol/codes.ts';
import { bytesToHex } from '../src/protocol/crypto.ts';
import { Device, firstDevice, pair } from './world.ts';

test('the server file holds no title, body, device name, code or key', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ztv-'));
  const file = join(dir, 'server.json');
  const everything: string[] = [];
  const server = new HostileServer(new Store(file));
  const { device: phone, recovery } = await firstDevice(server, 'Phone of Sari');
  const record = (device: Device) => {
    device.wire = (path, send) => {
      const answer = send();
      everything.push(path, JSON.stringify(answer));
      return answer;
    };
  };
  record(phone);
  const laptop = await pair(phone, 'Laptop of Sari');
  const item = await phone.vault.add({ title: 'Kucing recipe', body: 'PIN 4471 fake' });
  await phone.vault.sync();
  await laptop.vault.sync();
  await laptop.vault.edit(item, { title: 'Kucing recipe 2', body: 'moved to drawer' }, laptop.vault.view(item).versions.map((v) => v.id));
  await laptop.vault.sync();
  await phone.vault.remove(laptop.vault.me);
  const fresh = new Device(server);
  fresh.vault = (await Vault.restore(fresh.secret, recovery, 'New phone of Sari', fresh.disk, fresh.post))!;
  assert.equal(fresh.titles()[0], 'Kucing recipe 2');

  const stored = readFileSync(file, 'utf8') + everything.join('\n');
  assert.ok(stored.includes(phone.vault.me), 'the search must be looking at the right data');
  const secrets = ['Kucing', 'recipe', 'PIN 4471', 'drawer', 'Sari', 'Laptop'];
  const encoded = secrets.flatMap((s) => [s, bytesToHex(new TextEncoder().encode(s)), Buffer.from(s).toString('base64').replace(/=*$/, '').slice(0, -1)]);
  const keys = [phone.secret, laptop.secret, fresh.secret, recovery].map((k) => bytesToHex(k));
  for (const needle of [...encoded, ...keys, writeCode('recovery', recovery)]) assert.ok(!stored.includes(needle), `found ${needle}`);
  rmSync(dir, { recursive: true });
});

test('the server cannot tell a deletion from a short edit by its size', async () => {
  const { server, device: phone } = await firstDevice();
  const item = await phone.vault.add({ title: 'a', body: 'b' });
  await phone.vault.sync();
  await phone.vault.edit(item, { deleted: true }, phone.vault.view(item).versions.map((v) => v.id));
  await phone.vault.sync();
  const [edit, deletion] = Object.values(server.store.data.vaults)[0]!.logs[phone.vault.me]!.map((e) => JSON.parse(e.p));
  assert.equal(edit.ct.length, deletion.ct.length);
  assert.deepEqual(Object.keys(edit), Object.keys(deletion));
});
