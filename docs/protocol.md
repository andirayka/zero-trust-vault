# Protocol, version 1

Written before the code. `src/protocol/` follows this file. If they disagree, that is a bug.

The server is assumed to be hostile. It stores bytes, orders them, and may lie about all of it.
Every rule below exists so that a client can check an answer without trusting who sent it.

## Primitives

Nothing here is invented. Every primitive comes from the noble libraries.

| Use | Construction | Standard |
| --- | --- | --- |
| Hash, chain links | SHA-256 | FIPS 180-4 |
| Key derivation, code MACs | HKDF-SHA256, HMAC-SHA256 | RFC 5869, RFC 2104 |
| Signatures | Ed25519, strict verification (not ZIP-215) | RFC 8032 |
| Encryption with a shared key | XChaCha20-Poly1305, random 24-byte nonce | draft-irtf-cfrg-xchacha-03 |
| Wrapping a key for one device | HPKE base mode, one message: DHKEM(X25519, HKDF-SHA256), HKDF-SHA256, ChaCha20-Poly1305 | RFC 9180 |
| Random bytes | `crypto.getRandomValues`. On the phone this is Android `SecureRandom`, installed by our native module before noble loads | platform |

XChaCha20-Poly1305 is an expired IRTF draft, not an RFC. It is used because its nonce is long
enough to pick at random for the life of a vault key.

HPKE is composed in `src/protocol/hpke.ts` (about 40 lines) from noble's X25519, HKDF and
ChaCha20-Poly1305, and checked against the RFC 9180 A.2.1 vector.

## Keys

| Key | Made from | Protects | Where it lives |
| --- | --- | --- | --- |
| Keystore key (AES-256-GCM) | Android Keystore | the device secret | Keystore. Not exportable. Every use needs a fingerprint or the screen lock |
| Device secret, 32 bytes | `SecureRandom` | everything on this phone | on disk only as Keystore ciphertext; in JS memory while unlocked |
| Device signing key (Ed25519) | HKDF(device secret, `ztv/1/sign`) | who wrote an entry | derived while unlocked |
| Device agreement key (X25519) | HKDF(device secret, `ztv/1/agree`) | vault keys sent to this device | derived while unlocked |
| Local file key | HKDF(device secret, `ztv/1/local`) | the state file: log copy, heads, drafts | derived while unlocked |
| Vault key, one per epoch | `SecureRandom` | item keys, device names | HPKE-wrapped for each member, in the roster |
| Item key, one per item version | `SecureRandom` | the content of that version | wrapped by the vault key, in the entry |
| Recovery secret, 16 bytes | `SecureRandom` | a member key pair that no device holds | on the owner's paper. Shown once, never stored |
| Pairing secret, 16 bytes | `SecureRandom` | one pairing | in the QR code or typed. Memory only |

Every edit makes a new item key, so no item key is ever used for two contents.

A device id is the first 16 bytes of SHA-256(`ztv/1/device-id` ‖ 0 ‖ sign public key ‖ agree
public key). An id cannot be kept while its keys are swapped.

## The envelope

Everything signed travels as `{ "p": string, "s": hex }`. `p` is the exact JSON text that was
signed, so nobody has to agree on a canonical form. `s` is Ed25519 over
`domain ‖ 0 ‖ utf8(p)`. The domain is `ztv/1/entry` or `ztv/1/roster`, so one kind can never be
used as the other. The hash of an envelope is SHA-256(`domain ‖ 0 ‖ utf8(p)`).

Every parsed object must have exactly the listed fields. Unknown fields, missing fields and any
other version number are refused. Hex is lower case only.

## The roster: who may write

One hash chain for the whole vault. The server puts it in order; clients check it.

```
{ v: 1, t: "roster", vault, n, prev, author, seen, op }
op = { k: "create", device: Member, recovery: Member, wraps, names }
   | { k: "add",    device: Member, wraps, names }
   | { k: "remove", device: id, cut: Head, wraps, old }
Member = { sign, agree }        Head = { seq, hash }
seen   = { deviceId: Head }     the author's view of every device log
wraps  = { deviceId: HPKE box } the vault key of this epoch
names  = { deviceId: box }      device names, encrypted with the vault key
old    = box                    the previous vault key, encrypted with the new one
```

- `n` starts at 0 and `prev` is the hash of the entry before it (64 zeros for the first).
- `create` also carries `r`, a signature by the recovery key over the same bytes. Without it, a
  server that knows the public recovery key could build a fake vault for someone who restores.
- `add` and `remove` must be signed by a member at that point. `remove` starts a new epoch.
- `wraps` must name exactly the members who may read: all remaining ones after `remove`, the new
  one after `add`. An extra or missing name is refused.
- `cut` is the last entry of the removed device. Anything it signs after that is refused, even
  with an older roster position.
- The recovery key is a member that may only add a device.

## Item entries: what was written

One hash chain per device.

```
{ v: 1, t: "item", vault, device, seq, prev, roster: { n, hash }, epoch, seen,
  item, parents: [hash], wk, ct }
```

- `seq` starts at 1 and `prev` links to the entry before it from the same device.
- `roster` is the roster position the author wrote under. The author must be a member there, and
  `epoch` must be the epoch of that position. It never goes down within one log.
- `seen` is the author's last known head of every other device. If it names an entry the client
  was not given, the server dropped one. If the hash differs, the server split the history.
- `parents` are the versions this edit replaces. Two versions that do not know each other are a
  conflict, and both stay until a person picks.
- `wk` is the item key under the vault key. `ct` is the content under the item key.
- The content is JSON `{ title, body }` or `{ deleted: true }`, padded with spaces to a multiple
  of 256 bytes. A deletion looks like a short edit. Device names are padded to 120 bytes, and the
  pairing messages to a multiple of 256.

## Authenticated but not encrypted

The server can read, but not change: vault id, device ids and public keys, how many devices and
items there are, item ids, which device wrote which entry and in what order, who had seen what,
which epoch, which version replaces which, and the length of the content in steps of 256 bytes.
It also sees times and network addresses.

Associated data, all as text joined with `|`:

| Box | Associated data |
| --- | --- |
| `wk` | `ztv/1/item-key`, vault, epoch, item, device, seq |
| `ct` | `ztv/1/content`, vault, epoch, item, device, seq |
| `names` | `ztv/1/name`, vault, device id |
| `old` | `ztv/1/old-key`, vault, new epoch |
| `wraps` (HPKE `info`) | `ztv/1/wrap`, vault, epoch, recipient |
| state file | `ztv/1/state` |
| Keystore blob | none; the key has one use |

A box is `nonce ‖ ciphertext ‖ tag` in hex. An HPKE box is `enc ‖ ciphertext ‖ tag`.

## Pairing

The new device shows a 16-byte secret as a QR code and as 28 characters (26 for the secret, 2 to
catch typing mistakes). The code never touches the server.

```
new device                         server                      member
 make keys, secret s
 room = HKDF(s, "ztv/1/pair-room")
 offer  {v, sign, agree, name}  ->  room  ->   gets s from the screen
        boxed with HKDF(s, "ztv/1/pair-offer")  opens the offer: only s can have made it
                                               the person confirms the name
                                               roster "add" + wraps
 welcome {v, vault, n, hash}    <-  room  <-   boxed with HKDF(s, "ztv/1/pair-welcome")
 checks the roster against n and hash
```

The offer box authenticates the new device's keys to the member. The welcome box authenticates
the vault to the new device. A server without `s` can forge neither. `s` has 128 random bits, so
it cannot be guessed offline and no PAKE is needed. Anyone who sees the code while it is on
the screen, and who works with the server, can take over that pairing.

## Sync

```
client -> { have: { roster: count, logs: { id: seq } } }
server -> { have: the same for its side, roster: [envelopes], logs: { id: [envelopes] } }
```

1. The server must say that it has at least what this client knows it had. Less is a rollback. These
   are the server's own words: if it repeats the client's numbers, nothing shows.
2. All new envelopes are checked together. One bad byte refuses the whole answer, and the state
   from before is kept.
3. Drafts are sealed now, under the newest vault key, and saved before they are sent. A sealed
   entry is never sealed again, so a crash cannot make two entries with the same number. If saving
   fails, the drafts are drafts again and nothing is sent.
4. The client sends whatever the server does not have. Sending twice changes nothing.

A failed check sets an alarm. It is saved, and sync stays off until the person presses "Try
again". A network error is not an alarm.

## Removing a device

A member syncs, makes a new vault key, wraps it for everyone who stays and for recovery, and
stores the old key under the new one so that a later device can read old items.

The removed device keeps every key and every item it already had, and it can still open any old
ciphertext the server gives it. It cannot open anything sealed after the removal. A device that
has not yet heard of the removal still writes under the old key until its next sync.

A device id can be added only once, so a removed device comes back only with new keys.

## Recovery

The recovery secret derives a member key pair and a device id. The server finds the vault by
that id. The client checks that `create` carries the recovery signature, walks the roster, and
adds the new phone with an `add` entry signed by the recovery key.

A restoring phone remembers nothing, so it cannot see that the server left out the newest
entries. `seen` in the last roster entry gives it a lower limit, nothing more.

## Comparison code

SHA-256 over `ztv/1/compare`, the vault, the roster head and all device heads, shown as 20 digits.
Two devices that have both just synced must show the same digits. If they differ, sync both again.
If they still differ, the server is showing them different histories.

20 digits are about 66 bits. That stops a server, which cannot sign anything. Somebody who also holds
a device key could search for two histories with the same digits, in roughly 10^10 tries for each.

## What this protocol cannot detect

- A server that shows two devices different histories, until one entry links them or a person
  compares the codes.
- A server that says "nothing new" when there is. It can delay forever.
- A server that forgot something and repeats the client's own numbers.
- A member device that is itself malicious or has malware.
