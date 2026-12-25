// A local stand-in for a sync server, with an admin page that shows all it holds.
// npm run server                        honest
// HOSTILE=1 npm run server              also accepts POST /control/... to make it lie
import { createServer } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { PORT } from '../src/http.ts';
import { adminPage } from './admin.ts';
import { ATTACKS, HostileServer } from './hostile.ts';
import type { Attack } from './hostile.ts';
import { Store } from './store.ts';

const server = new HostileServer(new Store(process.env.DATA ?? 'server/data/vaults.json'));
const hostile = process.env.HOSTILE === '1';
const counters = { requests: 0, refused: 0, answersLost: 0 };
/** "down": answers nothing. "lose-push-answer": does the work, then hangs up. */
let fault: 'none' | 'down' | 'lose-push-answer' = 'none';

async function read(request: IncomingMessage) {
  let text = '';
  for await (const chunk of request) text += chunk;
  return text === '' ? {} : JSON.parse(text);
}

function control(path: string, body: any) {
  if (path === 'attack') {
    if (body.name !== null && !ATTACKS.includes(body.name)) throw new Error('unknown attack');
    server.start(body.name as Attack | null);
  } else if (path === 'fault') fault = body.name;
  else if (path === 'snapshot') server.takeSnapshot();
  else if (path === 'rollback') server.rollBack();
  else if (path === 'undo-rollback') server.undoRollBack();
  else if (path !== 'state') throw new Error('unknown control');
  return { attack: server.attack, fired: server.fired, fault, counters };
}

createServer(async (request, response) => {
  const url = request.url ?? '/';
  const json = (status: number, value: unknown) =>
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
  try {
    if (request.method === 'GET') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(adminPage(server.store.data, server.attack));
      return;
    }
    const body = await read(request);
    if (url.startsWith('/control/') && hostile) return void json(200, control(url.slice('/control/'.length), body));
    counters.requests++;
    if (fault === 'down') {
      counters.refused++;
      return void request.socket.destroy();
    }
    const path = url.replace(/^\/v1\//, '');
    const answer = server.handle(path, body);
    if (fault === 'lose-push-answer' && path === 'push') {
      counters.answersLost++;
      return void request.socket.destroy();
    }
    json(200, answer);
  } catch (error) {
    json(400, { error: (error as Error).message });
  }
}).listen(PORT, '127.0.0.1', () => console.log(`Server with ${hostile ? 'attacks' : 'honest answers'}: http://127.0.0.1:${PORT}`));
