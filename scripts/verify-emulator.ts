// The demo on a release build. Needs an emulator in DEVICE without a screen lock, and the APK.
// The phone is the first device. The second is scripts/device-cli.ts, a Node process with the same
// client code. The server is server/index.ts with its attacks switched on by name.
// Writes docs/evidence/verify-emulator.txt. With SCREENSHOTS=1 and an APK that was built with
// -PallowScreenshots=true it also writes docs/screenshots, and skips only the FLAG_SECURE check.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { PORT } from '../src/http.ts';
import {
  APP, adb, adbBytes, answerPrompt, enrolFingerprint, finger, kill, lockDevice, nodes, shell, start, tap, textOf, texts, type, waitFor, waitText, waitTitle,
} from './phone.ts';

const APK = process.env.APK ?? 'android/app/build/outputs/apk/release/app-release.apk';
const SCREENSHOTS = process.env.SCREENSHOTS === '1';
const DATA = '.verify/server.json';
const UNLOCK = 'Unlock your vault';
const PROTECT = 'Protect the vault on this phone';
// Fake content that appears nowhere else, so one hit in a search is a real leak.
const FROM_PHONE = { title: 'Kucingphone', body: 'Zebra4471' };
const FROM_LAPTOP = { title: 'Gajahlaptop', body: 'Walrus8820' };

const lines: string[] = [];
const say = (text: string) => {
  console.log(text);
  lines.push(text);
};

// ---- server and second device ----

let server: ChildProcess | null = null;
async function startServer() {
  server = spawn(process.execPath, ['server/index.ts'], { env: { ...process.env, HOSTILE: '1', DATA }, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.once('data', () => resolve());
    server!.once('exit', (code) => reject(new Error(`the server stopped with ${code}`)));
  });
}
type Control = { fired: number; counters: { refused: number; answersLost: number } };
// "close": while execFileSync blocks this process, the server ends an idle connection, and fetch would reuse it.
const control = async (path: string, body: object = {}) =>
  (await (await fetch(`http://127.0.0.1:${PORT}/control/${path}`, {
    method: 'POST', body: JSON.stringify(body), headers: { connection: 'close' },
  })).json()) as Control;

/** Read from the server's file, not through the server. */
const stored = () => JSON.parse(readFileSync(DATA, 'utf8'));
const vaultRow = () => Object.values(stored().vaults)[0] as { roster: { p: string }[]; logs: Record<string, { p: string }[]> };
const entryCount = () => Object.values(vaultRow().logs).flat().length;

type Report = {
  result: string; alarm: { reason: string } | null; unsent: number; epoch: number; code: string;
  devices: { name: string; removed: boolean }[]; items: { title?: string; body?: string; device: string }[][];
};
const laptopEnv = { ...process.env, DEVICE_DIR: '.verify/laptop' };
const laptop = (...args: string[]): Report =>
  JSON.parse(execFileSync(process.execPath, ['scripts/device-cli.ts', ...args, '--json'], { encoding: 'utf8', env: laptopEnv }));
const laptopTitles = (r: Report) => r.items.flat().map((v) => v.title).sort();

// ---- the phone ----

let shots = 0;
function shot(name: string) {
  if (!SCREENSHOTS) return;
  mkdirSync('docs/screenshots', { recursive: true });
  writeFileSync(`docs/screenshots/${++shots}-${name}.png`, adbBytes('exec-out', 'screencap', '-p'));
}

const synced = () => waitFor('the phone to have synced everything', () => {
  const all = texts().join('\n');
  return all.includes('In sync') && all.includes('The server confirmed everything');
});
const phoneShows = (title: string) => waitFor(`${title} in the list`, () => nodes().some((n) => n.id === `item-${title}`));

async function unlock() {
  start();
  await waitTitle('Locked');
  await tap('unlock');
  await answerPrompt(UNLOCK);
  await waitTitle('My vault');
}

async function write(title: string, body: string) {
  await tap('new');
  await type('title-input', title);
  await type('body-input', body);
  await tap('save');
  await waitTitle('My vault');
}

async function edit(title: string, body: string) {
  await tap(`item-${title}`);
  await tap('edit');
  await type('body-input', body);
  await tap('save');
  await waitTitle('My vault');
}

async function alarmThenHeal(reason: string, heal: () => Promise<unknown>) {
  await waitTitle('The server lied');
  assert.equal(textOf('alarm-reason'), `Reason: ${reason}`);
  await heal();
  await tap('alarm-retry');
  await waitTitle('My vault');
  await synced();
}

function assertSecureWindow() {
  if (SCREENSHOTS) return say('  SKIPPED FLAG_SECURE: this APK allows screenshots');
  const windows = shell('dumpsys window windows').split(/\n(?=\s*Window #)/).filter((w) => w.includes(`${APP}/`));
  assert.ok(windows.some((w) => /fl=[^\n]*\bSECURE\b/.test(w)), 'the window must have FLAG_SECURE');
  say('  PASS the window has FLAG_SECURE');
}

// ---- the run ----

async function run() {
  const prop = (name: string) => shell(`getprop ${name}`);
  const version = (name: string) => JSON.parse(readFileSync(`node_modules/${name}/package.json`, 'utf8')).version;
  say(`date      ${new Date().toISOString()}`);
  say(`device    ${prop('ro.product.model')} (emulator: ${prop('ro.kernel.qemu') === '1' || prop('ro.boot.qemu') === '1'}), API ${prop('ro.build.version.sdk')}`);
  say(`build     release APK, ${SCREENSHOTS ? 'screenshots allowed' : 'FLAG_SECURE on'}`);
  say(`versions  ${['react-native', 'expo', '@noble/curves', '@noble/ciphers', '@noble/hashes'].map((n) => `${n} ${version(n)}`).join(', ')}, node ${process.version}`);

  const logcatFrom = shell("date '+%m-%d %H:%M:%S.000'");
  adb('install', '-r', APK);
  shell(`pm clear ${APP}`);
  adb('reverse', `tcp:${PORT}`, `tcp:${PORT}`);
  start();
  await waitTitle('Zero Trust Vault');
  shot('start');

  say('\n1. The engine: published vectors and the random source, on Hermes');
  await tap('check');
  await waitTitle('All checks passed');
  const notes = new Set<string>();
  for (let i = 0; i < 6; i++) {
    texts().forEach((t) => notes.add(t));
    shell('input swipe 360 1200 360 500 300');
    await sleep(500);
  }
  assert.ok(!notes.has('FAILED'));
  const random = [...notes].find((n) => /^randomBytes\(32\) took 32 bytes from /.test(n));
  const blinding = [...notes].find((n) => /^One signature took \d+ random bytes/.test(n));
  assert.ok(random && blinding, 'both random checks must be on the screen');
  say(`  PASS ${random}\n  PASS ${blinding}`);
  kill();
  start();

  say('\n2. CONTROL: an honest server, a new vault, a second device, edits both ways');
  await tap('create');
  await answerPrompt(PROTECT);
  await waitTitle('Your recovery code');
  const recovery = textOf('recovery-code')!;
  assert.match(recovery, /^([0-9A-Z]{4}-){6}[0-9A-Z]{4}$/);
  assertSecureWindow();
  await tap('recovery-done');
  await waitTitle('My vault');
  await write(FROM_PHONE.title, FROM_PHONE.body);
  await synced();
  assert.equal(entryCount(), 1);

  const joining = spawn(process.execPath, ['scripts/device-cli.ts', 'join', 'Laptop', '--json'], { env: laptopEnv, stdio: ['ignore', 'pipe', 'inherit'] });
  let output = '';
  joining.stdout.on('data', (chunk) => (output += chunk));
  const joined = new Promise((resolve) => joining.once('exit', resolve));
  const code = await waitFor('the pairing code of the laptop', () => /^CODE (\S+)$/m.exec(output)?.[1]);
  await tap('devices');
  await tap('add-device');
  await type('code-input', code);
  await tap('find-device');
  await waitTitle('Add “Laptop”?');
  shot('approve');
  await tap('approve');
  await waitTitle('Devices');
  assert.equal(await joined, 0);
  const first = laptop('add', FROM_LAPTOP.title, FROM_LAPTOP.body);
  assert.deepEqual(laptopTitles(first), [FROM_LAPTOP.title, FROM_PHONE.title].sort());
  assert.equal(first.items.flat().find((v) => v.title === FROM_PHONE.title)!.body, FROM_PHONE.body);
  await tap('back');
  await phoneShows(FROM_LAPTOP.title);
  await synced();
  shot('list');
  await tap(`item-${FROM_LAPTOP.title}`);
  await tap('show');
  await waitText(new RegExp(`^${FROM_LAPTOP.body}$`));
  assertSecureWindow();
  shot('item');
  await tap('copy');
  await tap('back');
  await tap('devices');
  await tap('compare');
  const digits = await waitFor('the comparison code', () => textOf('compare-code'));
  assert.equal(digits, laptop('sync').code);
  shot('compare');
  say(`  PASS paired, synced both ways, and both devices show ${digits}`);
  await tap('back');
  await tap('back');

  say('\n3. The wrong screen lock');
  await tap('lock');
  await waitTitle('Locked');
  await tap('unlock');
  await answerPrompt(UNLOCK, '9999');
  await sleep(2000);
  assert.ok(!texts().some((t) => t === 'My vault' || t.includes(FROM_PHONE.title)), 'a wrong PIN must not open the vault');
  await answerPrompt(UNLOCK);
  await waitTitle('My vault');
  say('  PASS 9999 opened nothing, the right PIN opened the vault');

  say('\n4. Both devices edit one item while the server is down');
  await synced();
  await control('fault', { name: 'down' });
  await waitText(/Server not reached/);
  assert.equal(laptop('edit', FROM_PHONE.title, 'Laptopversion').result, 'offline');
  await edit(FROM_PHONE.title, 'Phoneversion');
  assert.ok((await control('state')).counters.refused > 0);
  assert.equal(entryCount(), 2, 'nothing may have reached the server');
  await control('fault', { name: 'none' });
  await synced();
  laptop('sync');
  await waitText(/Two versions/);
  await tap(`item-${FROM_PHONE.title}`);
  await waitTitle('Two versions');
  const shown = texts().join('\n');
  assert.ok(shown.includes('Laptopversion') && shown.includes('Phoneversion'));
  shot('conflict');
  const keep = /^Laptop:/.test(textOf('version-0') ?? '') ? 1 : 0;
  await tap(`keep-${keep}`);
  await synced();
  const settled = laptop('sync').items.find((i) => i.some((v) => v.title === FROM_PHONE.title))!;
  assert.deepEqual(settled.map((v) => v.body), ['Phoneversion']);
  say('  PASS both versions were kept, and the choice reached the laptop');

  say('\n5. Killed in the middle of a sync');
  const before = entryCount();
  await control('fault', { name: 'lose-push-answer' });
  await write('Survivor', 'fake');
  await waitFor('the server to have the entry and hang up', async () => (await control('state')).counters.answersLost > 0);
  kill();
  assert.equal(entryCount(), before + 1);
  await control('fault', { name: 'none' });
  await unlock();
  await synced();
  await phoneShows('Survivor');
  assert.equal(entryCount(), before + 1, 'the entry must be there once');
  assert.ok(laptopTitles(laptop('sync')).includes('Survivor'));
  say('  PASS the entry is on the server once and on both devices');

  say('\n6. ATTACK: the server changes one digit of an entry');
  await control('attack', { name: 'change-content' });
  laptop('add', 'Tampered', 'fake');
  await alarmThenHeal('bad-signature', async () => {
    assert.ok((await control('state')).fired > 0, 'the attack must have happened');
    shot('alarm');
    await tap('alarm-read');
    await waitTitle('My vault');
    await phoneShows('Survivor');
    assert.ok(!texts().includes('Tampered'));
    await tap('status');
    await waitTitle('The server lied');
    await control('attack', { name: null });
  });
  await phoneShows('Tampered');
  say('  PASS refused as bad-signature, the old items stayed, and an honest answer was accepted later');

  say('\n7. ATTACK: the server goes back to yesterday');
  await control('snapshot');
  laptop('add', 'Newest', 'fake');
  await phoneShows('Newest');
  await synced();
  await control('rollback');
  assert.equal(laptop('sync').alarm!.reason, 'rollback');
  await alarmThenHeal('rollback', () => control('undo-rollback'));
  await phoneShows('Newest');
  assert.equal(laptop('retry').result, 'synced');
  say('  PASS both devices refused the rollback and kept the newest item');

  say('\n8. Remove the laptop');
  await tap('devices');
  await tap('device-1');
  await waitTitle('Remove Laptop?');
  await tap('remove-confirm');
  await waitTitle('Devices');
  await waitText(/^Vault key number 2$/);
  await tap('back');
  await write('Afterwards', 'Hiddenfromlaptop');
  await synced();
  const out = laptop('sync');
  assert.equal(out.result, 'removed');
  assert.ok(!laptopTitles(out).includes('Afterwards'));
  assert.ok(laptopTitles(out).includes('Newest'), 'it keeps what it had: this is expected');
  const removal = vaultRow().roster.map((e) => JSON.parse(e.p).op).at(-1);
  assert.equal(removal.k, 'remove');
  assert.ok(!(removal.device in removal.wraps));
  say('  PASS new vault key, and the laptop cannot read the new item');

  say('\n9. Time in the background');
  shell('input keyevent KEYCODE_HOME');
  await sleep(5_000);
  start();
  await waitTitle('My vault');
  shell('input keyevent KEYCODE_HOME');
  await sleep(35_000);
  start();
  await waitTitle('Locked');
  say('  PASS open after 5 s, locked after 35 s');

  say('\n10. Search for the plaintext');
  const needles = [FROM_PHONE.title, FROM_PHONE.body, FROM_LAPTOP.title, FROM_LAPTOP.body, 'Phoneversion', 'Hiddenfromlaptop', recovery, recovery.replaceAll('-', '')]
    .flatMap((n) => [n, Buffer.from(n).toString('hex'), Buffer.from(n).toString('base64').replace(/=*$/, '').slice(0, -1)]);
  const search = (where: string, data: Buffer, mustContain: string) => {
    assert.ok(data.includes(mustContain), `${where}: the search must look at the right data`);
    for (const needle of needles) assert.ok(!data.includes(needle), `${where} contains ${needle}`);
    say(`  PASS ${where}: ${data.length} bytes, 0 hits for ${needles.length} needles`);
  };
  search('the server file', readFileSync(DATA), Object.keys(stored().vaults)[0]!);
  // A release app cannot be read with run-as, so this needs an emulator image that has su.
  const files = adbBytes('exec-out', `su 0 tar -cf - /data/data/${APP} /data/user_de/0/${APP} 2>/dev/null`);
  search('the files of the app', files, 'no_backup/device-secret');
  search('logcat', adbBytes('logcat', '-d', '-v', 'threadtime', '-T', logcatFrom), APP);

  say('\n11. A new phone and the recovery code');
  shell(`pm clear ${APP}`);
  start();
  await waitTitle('Zero Trust Vault');
  await tap('restore');
  await type('code-input', recovery);
  await tap('restore-go');
  await answerPrompt(PROTECT);
  await waitTitle('My vault', 90_000);
  await synced();
  for (const title of [FROM_LAPTOP.title, 'Newest', 'Afterwards']) await phoneShows(title);
  say('  PASS the items of both vault keys are back');

  say('\n12. A fingerprint');
  await tap('lock');
  await enrolFingerprint(1);
  start();
  await waitTitle('Locked');
  await tap('unlock');
  await waitFor('the prompt', () => texts().includes(UNLOCK));
  finger(1);
  await waitTitle('My vault');
  say('  PASS unlocked with a fingerprint');
}

assert.ok(existsSync(APK), `No APK at ${APK}. Build it with npm run build:apk`);
rmSync('.verify', { recursive: true, force: true });
mkdirSync('.verify', { recursive: true });
mkdirSync('docs/evidence', { recursive: true });
let unlockDevice: (() => void) | null = null;
let failure: unknown = null;
try {
  unlockDevice = lockDevice();
  await startServer();
  await run();
  say('\nALL STEPS PASSED');
} catch (error) {
  failure = error;
  say(`\nFAILED  ${(error as Error).stack}`);
} finally {
  (server as ChildProcess | null)?.kill();
  try {
    adb('uninstall', APP);
  } catch {
    say('the app was not installed');
  }
  try {
    unlockDevice?.();
  } catch (error) {
    failure ??= error;
    say(`CLEAN UP FAILED  ${(error as Error).message}\nBy hand: adb shell locksettings clear --old 1111`);
  }
  writeFileSync('docs/evidence/verify-emulator.txt', `${lines.join('\n')}\n`);
}
process.exit(failure ? 1 : 0);
