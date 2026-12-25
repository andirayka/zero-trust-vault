// The second device: a Node process that runs the same client code as the app.
// It keeps its secret in a plain file, because a computer has no Android Keystore. Fake data only.
//   node scripts/device-cli.ts join [name]        prints a pairing code and waits
//   node scripts/device-cli.ts sync | list | add <title> <body> | edit <title> <body>
//   node scripts/device-cli.ts add-device <code> | remove <name> | code
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import qrcode from 'qrcode-generator';
import { Vault, offerDevice } from '../src/client.ts';
import type { Storage, SyncResult } from '../src/client.ts';
import { httpPost } from '../src/http.ts';
import { readCode, writeCode } from '../src/protocol/codes.ts';
import { bytesToHex, hexToBytes } from '../src/protocol/crypto.ts';

const dir = process.env.DEVICE_DIR ?? '.device';
const json = process.argv.includes('--json');
const [command = 'list', ...args] = process.argv.slice(2).filter((a) => a !== '--json');
const post = httpPost();
mkdirSync(dir, { recursive: true });

const storage: Storage = {
  read: async () => {
    try {
      return readFileSync(`${dir}/state`, 'utf8');
    } catch {
      return null;
    }
  },
  write: async (text) => {
    writeFileSync(`${dir}/state.tmp`, text);
    renameSync(`${dir}/state.tmp`, `${dir}/state`);
  },
};
const say = (text: string) => json || console.log(text);

async function join(name: string): Promise<Vault> {
  rmSync(`${dir}/state`, { force: true });
  const { secret, pairing } = await offerDevice(name, post);
  writeFileSync(`${dir}/secret`, bytesToHex(secret), { mode: 0o600 });
  const code = writeCode('pair', pairing);
  const qr = qrcode(0, 'M');
  qr.addData(code, 'Alphanumeric');
  qr.make();
  say(qr.createASCII(2, 2));
  console.log(`CODE ${code}`);
  for (;;) {
    const vault = await Vault.join(secret, pairing, storage, post);
    if (vault) return vault;
    await sleep(500);
  }
}

const vault = command === 'join'
  ? await join(args[0] ?? 'Laptop')
  : await Vault.open(hexToBytes(readFileSync(`${dir}/secret`, 'utf8')), storage, post);

let result: SyncResult | null = null;
const find = (title: string) => {
  const found = vault.items().find((i) => i.versions.some((v) => 'title' in v.content && v.content.title === title));
  if (!found) throw new Error(`no item called ${title}`);
  return found;
};
if (command === 'add') await vault.add({ title: args[0]!, body: args[1]! });
if (command === 'edit') await vault.edit(find(args[0]!).item, { title: args[0]!, body: args[1]! }, find(args[0]!).versions.map((v) => v.id));
if (command === 'add-device') {
  const pairing = readCode('pair', args[0]!);
  const offer = pairing && (await vault.readOffer(pairing));
  if (!pairing || !offer) throw new Error('no device is waiting with this code');
  result = await vault.approve(pairing, offer);
}
if (command === 'remove') result = await vault.remove(vault.devices().find((d) => d.name === args[0])!.id);
if (command === 'retry') await vault.clearAlarm();
if (command !== 'list' && command !== 'code') result ??= await vault.sync();

const items = vault.items().map((i) => i.versions.map((v) => ({ ...v.content, device: v.device })));
const report = {
  result, alarm: vault.alarm, unsent: vault.unsent, epoch: vault.epoch, code: vault.compareCode,
  devices: vault.devices().map((d) => ({ name: d.name, removed: d.removed })), items,
};
console.log(json ? JSON.stringify(report) : JSON.stringify(report, null, 2));
