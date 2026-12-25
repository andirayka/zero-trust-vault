# Zero Trust Vault

Status: built, unit tested, and checked on an Android 16 emulator. Nothing has run on a phone yet.

> **Nobody has audited this app. Do not put real secrets in it.** It is a demo of a design, with
> fake content.

Notes that sync between your devices pass through a server, and that server can be hacked, sold or
curious. This Android app assumes the worst: the server never sees content, and it cannot change,
forge or reorder anything without the app noticing. Leaving something out is harder to notice, and
the section after the next one says exactly when the app can and when it cannot.

## How it works

```
 phone                          server (hostile)                 laptop
 ┌──────────────────────┐       ┌───────────────────┐            ┌──────────────────┐
 │ Keystore key         │       │ ciphertext        │            │ own key pairs    │
 │  └ device secret     │       │ signatures        │            │ own signed log   │
 │     ├ signing key    │ ────► │ who, when, size   │ ◄────────► │ checks every     │
 │     └ agreement key  │       │                   │            │ answer           │
 │ vault key            │       │ no key            │            └──────────────────┘
 │  └ item key          │       └───────────────────┘                     ▲
 │     └ title and text │                                                 │
 └──────────────────────┘ ◄─── pairing code, screen to camera ────────────┘
```

- A random vault key wraps a new item key for every version. Each device gets the vault key
  wrapped for its own public key (HPKE, RFC 9180).
- Each device writes a signed log in which every entry points to the one before it. Every entry
  also names the newest entries its author had seen, so leaving something out shows.
- A pairing code carries 128 random bits past the server. Both sides authenticate their keys with
  it, so the server cannot put in its own.
- Removing a device makes a new vault key. The removed device keeps what it already had.
- Two offline edits of one item both survive, and the person chooses.

Read next: [the protocol](docs/protocol.md), [the threat model](docs/threat-model.md) with the
test for each attack, [the decisions](docs/decisions.md).

## What it cannot detect

The app remembers how much it has seen, so a server that shows less is caught. A server that repeats
back what the phone claims to have can hide a rollback, throw away a new entry or show two devices
different histories, and it looks honest until an entry from another device links them. For that case
both devices show a 20-digit code to compare. A phone that restores from the recovery code cannot know whether the server left out the newest entries.
The [second table](docs/threat-model.md#attacks-without-a-defence) has the full list.

## Run it

Node 24 and the Android SDK are needed.

```sh
npm ci
npm run check             # types and tests
npm run server            # http://127.0.0.1:4315, open it to see what the server sees
npm run build:apk         # release APK for arm64
adb install android/app/build/outputs/apk/release/app-release.apk
adb reverse tcp:4315 tcp:4315
```

The server is a local stand-in, not a deployed service. The second device is a Node process that
runs the same client code:

```sh
npm run device -- join Laptop      # prints a QR code and a pairing code, then waits
npm run device -- add "Title" "Fake text"
npm run device -- code             # the digits to compare
```

To see it lie, start the server with `HOSTILE=1 npm run server` and switch on an attack. The names
are in `server/hostile.ts`.

```sh
curl -X POST localhost:4315/control/attack -d '{"name":"change-content"}'
curl -X POST localhost:4315/control/attack -d '{"name":null}'
```

## Verify it

```sh
npm run check
DEVICE=emulator-5554 npm run verify:emulator
```

`check` runs the published test vectors of every primitive, a test for each attack, crash and full disk
tests, and property tests with random edits and random corruption. I also took 28 checks out of the
code, one at a time, and [at least one test failed each time](docs/evidence/break-check.txt).

`verify:emulator` needs an emulator with `su` and without a screen lock. It pairs a second device,
syncs both ways, tampers, rolls back, kills the app during a sync, tries a wrong screen lock,
removes a device, restores with the recovery code, and searches the server's file, the app's files
and logcat for the plaintext. The last run passed
every step ([output](docs/evidence/verify-emulator.txt)).

### Still to do on a real phone

An emulator does not prove phone behaviour. These need a phone, with the server running and
`adb reverse tcp:4315 tcp:4315` set:

1. Unlock with a real fingerprint, and look at "Check this app" for the security level of the key.
2. Scan the pairing code from the laptop screen with the camera. The emulator check only types it.
3. Copy a secret and check that the preview hides it and that it is gone after 30 seconds.
4. Open the recent apps list and check that the preview is blank.
5. Leave the app for more than 30 seconds and come back.

## Known limits

- Android only. Nothing here says anything about iOS.
- Plain HTTP to a local server, on purpose: the protocol must not depend on the transport. A real
  app still needs TLS, to hide metadata from the network, and a login on the server.
- The state file and the server grow with every edit. The whole file is written on each save.
- The recovery code cannot be replaced. If the app is closed while it shows the code, the code is
  lost: erase and make a new vault. The background lock does not run on that screen.
- JavaScript cannot promise that keys leave memory after locking. See the
  [threat model](docs/threat-model.md#memory-what-javascript-cannot-promise).
- Speed on a phone has not been measured. The cryptography runs in JavaScript.

MIT license.
