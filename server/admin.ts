// Everything the server knows, for the left half of the video.
import type { Data } from './store.ts';

const escape = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const short = (hex: string) => escape(`${hex.slice(0, 72)}…`);

export function adminPage(data: Data, attack: string | null): string {
  const rows = Object.values(data.vaults).flatMap((vault) => {
    const names = new Map<string, string>();
    const nick = (id: string) => names.get(id) ?? names.set(id, `device ${names.size + 1}`).get(id)!;
    const roster = vault.roster.map((e) => {
      const { op, author } = JSON.parse(e.p);
      return `<tr><td>devices</td><td>${nick(author)}</td><td>${escape(op.k)}</td><td><code>${short(Object.values(op.wraps)[0] as string)}</code></td></tr>`;
    });
    const items = Object.entries(vault.logs).flatMap(([id, log]) =>
      log.map((e) => {
        const entry = JSON.parse(e.p);
        return `<tr><td>item ${escape(entry.item.slice(0, 6))}</td><td>${nick(id)}</td><td>change ${entry.seq}</td><td><code>${short(entry.ct)}</code></td></tr>`;
      }),
    );
    return [...roster, ...items];
  });
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="2"><title>What the server sees</title>
<style>body{font:20px system-ui;margin:32px;background:#111;color:#eee}h1{font-size:36px;margin:0 0 8px}td,th{text-align:left;padding:8px 16px 8px 0;border-bottom:1px solid #444;vertical-align:top}
code{color:#ffb84d;font-size:18px;word-break:break-all}.bad{background:#b00020;padding:8px 16px;border-radius:8px;display:inline-block}</style>
<h1>What the server sees</h1><p>Everything it holds, with long values cut short. There is no key on this side.</p>${attack ? `<p class="bad">Attack running: ${escape(attack)}</p>` : ''}
<table><tr><th>What</th><th>Written by</th><th>Kind</th><th>Content</th></tr>${rows.join('') || '<tr><td colspan="4">Empty</td></tr>'}</table>`;
}
