// The honest server: it stores and orders bytes. It holds no key and reads no content.
// Everything it checks is for its own order. No client relies on these checks.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { Envelope } from '../src/protocol/format.ts';

type VaultRow = { roster: Envelope[]; logs: Record<string, Envelope[]> };
export type Data = { vaults: Record<string, VaultRow>; rooms: Record<string, { offer?: string; welcome?: string }> };

export class Store {
  data: Data = { vaults: {}, rooms: {} };
  private path: string | null;

  constructor(path: string | null = null) {
    this.path = path;
    if (path) {
      try {
        this.data = JSON.parse(readFileSync(path, 'utf8'));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
  }

  save() {
    if (!this.path) return;
    writeFileSync(`${this.path}.tmp`, JSON.stringify(this.data, null, 1));
    renameSync(`${this.path}.tmp`, this.path);
  }

  handle(path: string, body: any): unknown {
    const answer = this.answer(path, body);
    if (path !== 'sync' && path !== 'find' && path !== 'room/read') this.save();
    return structuredClone(answer);
  }

  private answer(path: string, body: any): unknown {
    const { vaults, rooms } = this.data;
    if (path === 'create') {
      if (vaults[body.vault]) return { ok: false };
      vaults[body.vault] = { roster: [body.entry], logs: {} };
      return { ok: true };
    }
    if (path === 'find') {
      // The recovery device id is not in the clear, so compare with the wrap list of "create".
      const found = Object.entries(vaults).find(([, v]) => body.recovery in JSON.parse(v.roster[0]!.p).op.wraps);
      return { vault: found?.[0] ?? null };
    }
    if (path === 'room/write') {
      // First writer wins, so nobody can replace an offer that is already there.
      const room = (rooms[body.room] ??= {});
      const slot = body.slot as 'offer' | 'welcome';
      room[slot] ??= body.box;
      return { ok: true };
    }
    if (path === 'room/read') return { box: rooms[body.room]?.[body.slot as 'offer' | 'welcome'] ?? null };

    const vault = vaults[body.vault];
    if (!vault) throw new Error('no such vault');
    if (path === 'sync') {
      return {
        have: { roster: vault.roster.length, logs: Object.fromEntries(Object.entries(vault.logs).map(([id, log]) => [id, log.length])) },
        roster: vault.roster.slice(body.have.roster),
        logs: Object.fromEntries(
          Object.entries(vault.logs)
            .map(([id, log]) => [id, log.slice(body.have.logs[id] ?? 0)] as const)
            .filter(([, log]) => log.length > 0),
        ),
      };
    }
    if (path === 'push') {
      const removed = vault.roster.some((e) => JSON.parse(e.p).op.device === body.device);
      if (removed) return { ok: false };
      const log = (vault.logs[body.device] ??= []);
      for (const envelope of body.entries as Envelope[]) {
        const { seq } = JSON.parse(envelope.p);
        if (seq <= log.length && log[seq - 1]!.p === envelope.p) continue; // sent twice
        if (seq !== log.length + 1) return { ok: false };
        log.push(envelope);
      }
      return { ok: true };
    }
    if (path === 'roster') {
      const entry = JSON.parse(body.entry.p);
      if (entry.n !== vault.roster.length) return { ok: false };
      if (entry.op.k === 'remove' && entry.op.cut.seq !== (vault.logs[entry.op.device]?.length ?? 0)) return { ok: false };
      vault.roster.push(body.entry);
      return { ok: true };
    }
    throw new Error(`unknown path ${path}`);
  }
}
