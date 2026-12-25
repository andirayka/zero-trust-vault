// Why src/platform/random.ts must be the first import. Each case is a new process, because noble
// looks for the random source only once, when it loads.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';

const count = `let bytes = 0;
const real = globalThis.crypto;
const install = () => Object.defineProperty(globalThis, 'crypto', { configurable: true, value: {
  getRandomValues: (a) => { bytes += a.length; return real.getRandomValues(a); } } });
Object.defineProperty(globalThis, 'crypto', { configurable: true, value: undefined });`;
const sign = `const { ed25519 } = await import('@noble/curves/ed25519.js');`;
const finish = `ed25519.sign(new Uint8Array(1), new Uint8Array(32).fill(7)); console.log(bytes);`;
const run = (code: string) =>
  Number(execFileSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' }));

test('random source installed before noble loads: a signature is blinded', () => {
  assert.ok(run(`${count} install(); ${sign} bytes = 0; ${finish}`) >= 16);
});

test('random source installed after noble loads: it signs without blinding and says nothing', () => {
  assert.equal(run(`${count} ${sign} install(); ${finish}`), 0);
});

test('the app imports its random source first, and nothing in it uses Math.random', () => {
  const imports = readFileSync('index.ts', 'utf8').match(/^import .*$/gm)!;
  assert.match(imports[0]!, /'\.\/src\/platform\/random'/);
  const files = ['App.tsx', ...readdirSync('src', { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f)).map((f) => `src/${f}`)];
  for (const file of files) {
    const code = readFileSync(file, 'utf8');
    assert.ok(!code.includes('Math.random'), file);
    assert.doesNotMatch(code, /console\./, `${file} must not log`);
  }
});
