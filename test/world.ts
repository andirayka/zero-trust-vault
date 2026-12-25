// A hostile server in memory and as many devices as a test wants.
import { HostileServer } from '../server/hostile.ts';
import { Vault, offerDevice } from '../src/client.ts';
import type { Post, Storage } from '../src/client.ts';
import { newCodeSecret } from '../src/protocol/codes.ts';
import { randomBytes } from '../src/protocol/crypto.ts';

export class Disk implements Storage {
  text: string | null = null;
  full = false;
  read = async () => this.text;
  write = async (text: string) => {
    if (this.full) throw new Error('disk full');
    this.text = text;
  };
}

export class Device {
  vault!: Vault;
  disk = new Disk();
  secret: ReturnType<typeof randomBytes>;
  online = true;
  /** Called with every request. Throw before `send` for a lost request, after it for a lost answer. */
  wire: (path: string, send: () => unknown, body: any) => unknown = (_path, send) => send();
  server: HostileServer;

  constructor(server: HostileServer, secret = randomBytes(32)) {
    this.server = server;
    this.secret = secret;
  }

  post: Post = async (path, body) => {
    if (!this.online) throw new Error('offline');
    // Through JSON, as on the network.
    return JSON.parse(JSON.stringify(this.wire(path, () => this.server.handle(path, JSON.parse(JSON.stringify(body))), body)));
  };

  /** The process dies and starts again from what is on disk. */
  async restart() {
    this.vault = await Vault.open(this.secret, this.disk, this.post);
  }

  titles() {
    return this.vault.items().flatMap((i) => i.versions.map((v) => ('title' in v.content ? v.content.title : '(deleted)'))).sort();
  }
}

export async function firstDevice(server = new HostileServer(), name = 'Phone') {
  const device = new Device(server);
  const recovery = newCodeSecret();
  device.vault = await Vault.create(device.secret, recovery, name, device.disk, device.post);
  return { server, device, recovery };
}

export async function pair(member: Device, name: string): Promise<Device> {
  const fresh = new Device(member.server);
  const { secret, pairing } = await offerDevice(name, fresh.post);
  fresh.secret = secret;
  const offer = await member.vault.readOffer(pairing);
  const result = await member.vault.approve(pairing, offer!);
  if (result !== 'synced') throw new Error(`pairing ended as ${result}`);
  fresh.vault = (await Vault.join(secret, pairing, fresh.disk, fresh.post))!;
  return fresh;
}

/** Everything a person can see, for comparing two devices. */
export const picture = (vault: Vault) =>
  vault.items().map((i) => ({ item: i.item, versions: i.versions.map((v) => ({ id: v.id, content: v.content, device: v.device })) }))
    .sort((a, b) => (a.item < b.item ? -1 : 1));
