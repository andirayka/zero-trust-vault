// What each box and each signature is tied to.
import assert from 'node:assert/strict';
import test from 'node:test';
import { ed25519 } from '@noble/curves/ed25519.js';
import { compareCode } from '../src/protocol/codes.ts';
import { openContent, sealContent, sealFor, sealName } from '../src/protocol/content.ts';
import { aad, hashText, hexToBytes, open, randomBytes, seal, sign, utf8ToBytes, verify } from '../src/protocol/crypto.ts';
import type { ItemEntry } from '../src/protocol/format.ts';
import type { State } from '../src/protocol/state.ts';
import { firstDevice } from './world.ts';

const place = { vault: 'aa'.repeat(16), epoch: 1, item: 'bb'.repeat(16), device: 'cc'.repeat(16), seq: 1 };

test('a content box opens only in its own vault, epoch, item, device and place in the log', () => {
  const key = randomBytes(32);
  const keys = new Map([[1, key], [2, key]]);
  const sealed = sealContent(key, place, { title: 'a', body: 'b' });
  const entry = { ...place, ...sealed } as ItemEntry;
  assert.deepEqual(openContent(keys, entry), { title: 'a', body: 'b' });
  for (const other of [{ vault: 'dd'.repeat(16) }, { epoch: 2 }, { item: 'dd'.repeat(16) }, { device: 'dd'.repeat(16) }, { seq: 2 }]) {
    assert.throws(() => openContent(keys, { ...entry, ...other }), /unreadable/, JSON.stringify(other));
    // Each of the two boxes is tied on its own.
    const moved = sealContent(key, { ...place, ...other }, { title: 'c', body: 'd' });
    assert.throws(() => openContent(keys, { ...entry, wk: moved.wk }), /unreadable/);
    assert.throws(() => openContent(keys, { ...entry, ct: moved.ct }), /unreadable/);
  }
});

test('a content box can only be moved together with its own key: each version has a new one', () => {
  const key = randomBytes(32);
  const [a, b] = [1, 2].map(() => sealContent(key, place, { title: 'same', body: 'same' }));
  assert.throws(() => openContent(new Map([[1, key]]), { ...place, wk: a!.wk, ct: b!.ct } as ItemEntry), /unreadable/);
});

test('no nonce is used twice', () => {
  const key = randomBytes(32);
  const nonces = new Set(Array.from({ length: 50 }, () => seal(key, new Uint8Array(1), aad('x')).slice(0, 48)));
  assert.equal(nonces.size, 50);
});

test('the associated data counts, also for the state file', () => {
  const key = randomBytes(32);
  assert.throws(() => open(key, seal(key, new Uint8Array(1), aad('state')), aad('name')));
});

test('a signature or hash for one kind of message is worth nothing for another', () => {
  const secret = randomBytes(32);
  const key = Buffer.from(ed25519.getPublicKey(secret)).toString('hex');
  const signature = sign('ztv/1/entry', 'text', secret);
  assert.ok(verify('ztv/1/entry', 'text', signature, key));
  assert.ok(!verify('ztv/1/roster', 'text', signature, key));
  assert.notEqual(hashText('ztv/1/entry', 'text'), hashText('ztv/1/roster', 'text'));
});

test('signatures follow the strict rules: a key that fits every message is refused', () => {
  const key = `01${'00'.repeat(31)}`;
  const signature = key + '00'.repeat(32);
  assert.ok(ed25519.verify(hexToBytes(signature), utf8ToBytes('anything'), hexToBytes(key)), 'control: the loose rules accept it');
  assert.ok(!verify('ztv/1/entry', 'anything', signature, key));
});

test('the size of a box does not give away a name', () => {
  const key = randomBytes(32);
  const names = ['Sari', 'さり', '', 'あ'.repeat(40), '📱'.repeat(20)];
  assert.equal(new Set(names.map((name) => sealName(key, name, 'v', 'd').length)).size, 1);
  assert.equal(new Set(names.slice(0, 3).map((name) => sealFor(key, 'pair-offer', { name }).length)).size, 1);
});

test('the comparison code depends on the hashes, not only on the counts', async () => {
  const { device } = await firstDevice();
  await device.vault.add({ title: 'a', body: 'b' });
  await device.vault.sync();
  const { state } = device.vault as unknown as { state: State };
  const code = compareCode(state);
  const roster = structuredClone(state);
  roster.roster.at(-1)!.hash = '00'.repeat(32);
  const log = structuredClone(state);
  log.logs[state.me]!.at(-1)!.hash = '00'.repeat(32);
  assert.equal(new Set([code, compareCode(roster), compareCode(log)]).size, 3);
});
