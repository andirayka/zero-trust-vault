import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import { HostileServer } from '../server/hostile.ts';
import { Device, firstDevice, pair, picture } from './world.ts';

const step = fc.record({
  who: fc.nat({ max: 2 }),
  what: fc.constantFrom('add', 'edit', 'delete', 'sync', 'sync', 'lose-answer', 'restart'),
  pick: fc.nat(),
});

test('after any mix of edits, lost answers and restarts, all devices agree and no version is lost', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(step, { minLength: 5, maxLength: 25 }), async (steps) => {
      const { device: phone } = await firstDevice();
      const devices = [phone, await pair(phone, 'Laptop'), await pair(phone, 'Tablet')];
      let n = 0;
      for (const { who, what, pick } of steps) {
        const device = devices[who]!;
        const items = device.vault.items();
        const target = items[pick % Math.max(items.length, 1)];
        if (what === 'add') await device.vault.add({ title: `t${n++}`, body: '' });
        if (what === 'edit' && target) await device.vault.edit(target.item, { title: `t${n++}`, body: '' }, target.versions.map((v) => v.id));
        if (what === 'delete' && target) await device.vault.edit(target.item, { deleted: true }, target.versions.map((v) => v.id));
        if (what === 'restart') await device.restart();
        if (what === 'sync') assert.equal(await device.vault.sync(), 'synced');
        if (what === 'lose-answer') {
          device.wire = (path, send) => {
            const answer = send();
            if (path === 'push') throw new Error('lost');
            return answer;
          };
          await device.vault.sync();
          device.wire = (_path, send) => send();
        }
      }
      // Nobody else knows an unsent version, so nothing can replace it: it must be there at the end.
      const unsent = devices.flatMap((d) => d.vault.items().flatMap((i) => i.versions.filter((v) => v.pending)));
      const titles = unsent.flatMap((v) => ('title' in v.content ? [v.content.title] : []));
      for (let round = 0; round < 2; round++) for (const d of devices) assert.equal(await d.vault.sync(), 'synced');
      for (const d of devices) {
        assert.equal(d.vault.unsent, 0);
        for (const title of titles) assert.ok(d.titles().includes(title), `lost ${title}`);
        assert.deepEqual(picture(d.vault), picture(phone.vault));
        assert.equal(d.vault.compareCode, phone.vault.compareCode);
      }
    }),
    { numRuns: 25 },
  );
});

test('any changed character in an answer is refused, or changes nothing', async () => {
  const { server, device: phone } = await firstDevice();
  const laptop = await pair(phone, 'Laptop');
  const tablet = await pair(phone, 'Tablet');
  await laptop.vault.add({ title: 'One', body: 'x' });
  await laptop.vault.sync();
  await phone.vault.remove(tablet.vault.me);
  await laptop.vault.add({ title: 'Two', body: 'y' });
  await laptop.vault.sync();
  const goodDisk = laptop.disk.text; // the laptop's file, from before the next change
  await phone.vault.add({ title: 'Three', body: 'z' });
  await phone.vault.sync();
  const clean = await reopen(server, laptop, goodDisk);
  assert.equal(await clean.vault.sync(), 'synced');
  const truth = picture(clean.vault);

  await fc.assert(
    fc.asyncProperty(fc.nat(), fc.integer({ min: 32, max: 126 }), async (position, code) => {
      const device = await reopen(server, laptop, goodDisk);
      const before = picture(device.vault);
      let changed = false;
      const real = device.post;
      const vault = (device.vault as any);
      vault.post = async (path: string, body: unknown) => {
        const text = JSON.stringify(await real(path, body));
        if (path !== 'sync') return JSON.parse(text);
        const at = position % text.length;
        const broken = text.slice(0, at) + String.fromCharCode(code) + text.slice(at + 1);
        changed = broken !== text;
        return JSON.parse(broken); // not JSON any more: the app sees that as a failed request
      };
      const result = await device.vault.sync();
      const after = picture(device.vault);
      if (!changed) return;
      assert.ok(result === 'alarm' || result === 'offline', `accepted a change at ${position} to ${code}`);
      assert.deepEqual(after, before);
      assert.notDeepEqual(after, truth);
    }),
    { numRuns: 300 },
  );
});

async function reopen(server: HostileServer, from: Device, disk: string | null) {
  const device = new Device(server, from.secret);
  device.disk.text = disk;
  await device.restart();
  return device;
}
