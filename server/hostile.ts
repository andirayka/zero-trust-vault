// The same server after somebody took it over. It runs the honest code, then lies in the answer.
// Used by the attack tests and by scripts/verify-emulator.ts.
import type { Envelope } from '../src/protocol/format.ts';
import { deviceKeys, randomBytes } from '../src/protocol/crypto.ts';
import { rosterHash, signEntry } from '../src/protocol/format.ts';
import { Store } from './store.ts';
import type { Data } from './store.ts';

export const ATTACKS = [
  'change-content', 'change-signature', 'replay', 'reorder', 'drop-middle', 'drop-and-hide',
  'claim-more', 'add-own-device', 'forget-newest', 'accept-and-forget', 'fake-own-entry',
] as const;
export type Attack = (typeof ATTACKS)[number];

type SyncAnswer = { have: { roster: number; logs: Record<string, number> }; roster: Envelope[]; logs: Record<string, Envelope[]> };

/** Changes one hex digit of a field inside the signed text. */
function flip(text: string, field: string): string {
  const at = text.indexOf(`"${field}":"`) + field.length + 4 + 60;
  return text.slice(0, at) + (text[at] === '0' ? '1' : '0') + text.slice(at + 1);
}

export class HostileServer {
  store: Store;
  attack: Attack | null = null;
  /** How often the current attack really changed an answer. A test must not pass on zero. */
  fired = 0;
  private snapshot: Data | null = null;
  private newest: Data | null = null;

  constructor(store = new Store()) {
    this.store = store;
  }

  start(attack: Attack | null) {
    this.attack = attack;
    this.fired = 0;
  }

  takeSnapshot() {
    this.snapshot = structuredClone(this.store.data);
  }

  /** Rollback: the whole database goes back to an older, valid state. */
  rollBack() {
    if (!this.snapshot) throw new Error('no snapshot');
    this.newest = this.store.data;
    this.store.data = structuredClone(this.snapshot);
    this.store.save();
  }

  undoRollBack() {
    if (!this.newest) throw new Error('nothing to undo');
    this.store.data = this.newest;
    this.store.save();
  }

  handle(path: string, body: any): unknown {
    if (path === 'push' && this.attack === 'accept-and-forget') {
      this.fired++;
      return { ok: true };
    }
    const answer = this.store.handle(path, body);
    return path === 'sync' && this.attack ? this.lie(answer as SyncAnswer, body.vault) : answer;
  }

  private lie(answer: SyncAnswer, vault: string): SyncAnswer {
    const [device, log] = Object.entries(answer.logs)[0] ?? [];
    const lied = () => {
      this.fired++;
      return answer;
    };
    switch (this.attack) {
      case 'change-content':
        if (log) log[0] = { ...log[0]!, p: flip(log[0]!.p, 'ct') };
        return log ? lied() : answer;
      case 'change-signature':
        if (log) log[0] = { ...log[0]!, s: 'ab'.repeat(64) };
        return log ? lied() : answer;
      case 'replay':
        if (log) log.push(log[0]!);
        return log ? lied() : answer;
      case 'reorder':
        if (!log || log.length < 2) return answer;
        log.reverse();
        return lied();
      case 'drop-middle':
        if (!log || log.length < 3) return answer;
        log.splice(1, 1);
        return lied();
      case 'drop-and-hide':
        // Leaves out one device and says that this device wrote nothing.
        if (!device || Object.keys(answer.logs).length < 2) return answer;
        delete answer.logs[device];
        delete answer.have.logs[device];
        return lied();
      case 'claim-more':
        if (!log || !device) return answer;
        log.pop();
        return lied();
      case 'forget-newest':
        // Quiet: the answer is valid but old.
        if (!log || !device) return answer;
        answer.have.logs[device]! -= log.length;
        answer.logs = {};
        return lied();
      case 'fake-own-entry':
        answer.have.logs = Object.fromEntries(Object.entries(answer.have.logs).map(([id, n]) => [id, n + 1]));
        return lied();
      case 'add-own-device': {
        const spy = deviceKeys(randomBytes(32));
        const roster = this.store.data.vaults[vault]!.roster;
        const last = JSON.parse(roster.at(-1)!.p);
        const op = { k: 'add' as const, device: { sign: spy.sign, agree: spy.agree }, wraps: { [spy.id]: 'ab' }, names: { [spy.id]: 'ab' } };
        // The best it can do: name a real member as the author and sign with its own key.
        answer.roster.push(signEntry({ v: 1, t: 'roster', vault, n: roster.length, prev: rosterHash(roster.at(-1)!), author: last.author, seen: {}, op }, spy));
        answer.have.roster += 1;
        return lied();
      }
      default:
        return answer;
    }
  }
}
