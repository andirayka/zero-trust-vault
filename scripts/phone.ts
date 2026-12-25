// What the emulator check needs from adb: read the screen, tap, type, and use the screen lock.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

export const APP = 'com.andirayka.zerotrustvault';
export const DEVICE_PIN = '1111';
const serial = process.env.DEVICE;
if (!serial) throw new Error('Set DEVICE to the serial of the emulator, for example DEVICE=emulator-5554');
const BIG = 256 * 1024 * 1024;

export const adb = (...args: string[]) =>
  execFileSync('adb', ['-s', serial, ...args], { encoding: 'utf8', maxBuffer: BIG, stdio: ['ignore', 'pipe', 'pipe'] });
export const adbBytes = (...args: string[]) =>
  execFileSync('adb', ['-s', serial, ...args], { maxBuffer: BIG, stdio: ['ignore', 'pipe', 'pipe'] });
export const shell = (command: string) => adb('shell', command).trim();

export async function waitFor<T>(what: string, probe: () => T | Promise<T>, ms = 45_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value) return value as NonNullable<T>;
    if (Date.now() > end) throw new Error(`Timed out after ${ms} ms: ${what}\nOn screen: ${texts().join(' | ')}`);
    await sleep(300);
  }
}

const unescape = (s: string) =>
  s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&');

export function nodes() {
  let xml = '';
  try {
    shell('uiautomator dump /sdcard/ztv-ui.xml');
    xml = adb('exec-out', 'cat', '/sdcard/ztv-ui.xml');
  } catch {
    return []; // Fails while something animates. The callers poll.
  }
  return [...xml.matchAll(/<node [^>]*>/g)].map(([node]) => {
    const get = (name: string) => unescape(new RegExp(` ${name}="([^"]*)"`).exec(node)?.[1] ?? '');
    const [x1 = 0, y1 = 0, x2 = 0, y2 = 0] = (get('bounds').match(/\d+/g) ?? []).map(Number);
    return { text: get('text'), id: get('resource-id'), desc: get('content-desc'), enabled: get('enabled') === 'true', x: (x1 + x2) / 2, y: (y1 + y2) / 2 };
  });
}

export const texts = () => nodes().map((n) => n.text || n.desc).filter(Boolean);
export const textOf = (id: string) => nodes().find((n) => n.id === id)?.text;
export const waitTitle = (title: string, ms?: number) => waitFor(`the screen "${title}"`, () => textOf('title') === title, ms);
export const waitText = (pattern: RegExp, ms?: number) => waitFor(`${pattern}`, () => texts().find((t) => pattern.test(t)), ms);

/** Finds an enabled element by testID, scrolling down and then up again. */
async function find(id: string) {
  for (let attempt = 0; attempt < 24; attempt++) {
    const node = nodes().find((n) => n.id === id && n.enabled);
    if (node) return node;
    if (attempt >= 4) shell(attempt < 14 ? 'input swipe 360 1100 360 500 300' : 'input swipe 360 500 360 1100 300');
    await sleep(400);
  }
  throw new Error(`No enabled element ${id}. On screen: ${texts().join(' | ')}`);
}

/** A finger can stop a scroll in the middle, so the position is read twice. */
export async function tap(id: string) {
  let node = await find(id);
  await sleep(200);
  node = nodes().find((n) => n.id === id && n.enabled) ?? node;
  shell(`input tap ${Math.round(node.x)} ${Math.round(node.y)}`);
}

export async function type(id: string, text: string) {
  assert.match(text, /^[\w-]+$/, 'adb can only type simple text here');
  await tap(id);
  await sleep(500);
  shell('input keyevent KEYCODE_MOVE_END');
  const old = textOf(id) ?? '';
  // A placeholder is reported as text too. Deleting into an empty field does nothing.
  if (old) shell(`input keyevent ${Array(old.length).fill('KEYCODE_DEL').join(' ')}`);
  // Typing while the app still answers the deletes can lose the first character.
  let seen: string | undefined;
  await waitFor(`${id} to settle`, () => {
    const last = seen;
    seen = textOf(id) ?? '';
    return seen === last;
  });
  shell(`input text ${text}`);
  await waitFor(`${id} to contain the typed text`, () => textOf(id) === text);
  if (/mInputShown=true/.test(shell('dumpsys input_method'))) shell('input keyevent KEYCODE_BACK');
  await sleep(500);
}

/** Answers Android's own screen lock prompt. */
export async function answerPrompt(title: string, pin = DEVICE_PIN) {
  await waitFor(`Android's prompt "${title}"`, () => texts().includes(title));
  await sleep(700);
  shell(`input text ${pin}`);
  shell('input keyevent KEYCODE_ENTER');
}

export const start = () => shell(`am start -W -n ${APP}/.MainActivity`);
export const kill = () => shell(`am force-stop ${APP}`);
export const finger = (id: number) => {
  adb('emu', 'finger', 'touch', String(id));
  adb('emu', 'finger', 'remove');
};

const fingerprintCount = () => {
  const json = /^\{"service":.*\}$/m.exec(shell('dumpsys fingerprint'))?.[0];
  assert.ok(json, 'dumpsys fingerprint should report the enrolled prints');
  return (JSON.parse(json).prints as { count: number }[]).reduce((sum, user) => sum + user.count, 0);
};

/** Drives the Android Settings screens until one print is stored. */
export async function enrolFingerprint(id: number) {
  shell('am force-stop com.android.settings');
  shell('am start -W -a android.settings.FINGERPRINT_ENROLL');
  const end = Date.now() + 120_000;
  while (fingerprintCount() === 0) {
    if (Date.now() > end) throw new Error(`No fingerprint after 120 s. On screen: ${texts().join(' | ')}`);
    const all = nodes();
    const button = all.find((n) => /^(more|i agree|agree|next|start|continue)$/i.test(n.text) && n.enabled);
    if (all.some((n) => /password_entry|lockPassword|pinEntry/.test(n.id))) {
      shell(`input text ${DEVICE_PIN}`);
      shell('input keyevent KEYCODE_ENTER');
    } else if (button) shell(`input tap ${button.x} ${button.y}`);
    else if (all.some((n) => /touch|lift|sensor/i.test(n.text || n.desc))) finger(id);
    await sleep(700);
  }
  shell('input keyevent KEYCODE_HOME');
  shell('am force-stop com.android.settings');
}

/** The emulator is shared: refuses one that already has a lock or a print, and returns the undo. */
export function lockDevice() {
  assert.equal(fingerprintCount(), 0, 'the emulator already has a fingerprint, so it is not ours to change');
  assert.match(shell('locksettings verify 2>&1'), /verified successfully/, 'the emulator already has a screen lock');
  const disabled = shell('locksettings get-disabled');
  shell(`locksettings set-pin ${DEVICE_PIN}`);
  return () => {
    shell('am force-stop com.android.settings');
    shell(`locksettings clear --old ${DEVICE_PIN}`); // Removes every fingerprint too.
    shell(`locksettings set-disabled ${disabled}`);
    for (let i = 0; fingerprintCount() > 0 && i < 20; i++) execFileSync('sleep', ['0.5']);
    assert.equal(fingerprintCount(), 0, 'fingerprints must be gone');
    assert.match(shell('locksettings verify 2>&1'), /verified successfully/, 'the screen lock must be gone');
    shell('rm -f /sdcard/ztv-ui.xml');
  };
}
