# Decisions

## 1. The noble libraries, and our random source before them

`@noble/curves` 2.5.2, `@noble/ciphers` 2.5.0 and `@noble/hashes` 2.5.1, with exact versions.

Audits, as listed in the README of each installed package:

| Package | Last audit | Installed |
| --- | --- | --- |
| curves | 2.3.0, Trail of Bits with OpenAI, August 2026, everything. Before that 1.6.0, Cure53, September 2024 | 2.5.2 |
| ciphers | 1.0.0, Cure53, September 2024, everything | 2.5.0 |
| hashes | 1.0.0, Cure53, January 2022 | 2.5.1 |

**No installed version is exactly an audited one.** For curves, the release notes after 2.3.0 list more
hardening, which is why the newest version was preferred over an exact match.

Reason: no native code, so nothing depends on the React Native version. The same code runs in the
app, in Node tests and in the second device. That is what makes the attack tests honest.

There is a trap. Since 2.3.0 noble-curves mixes random bytes into secret-key operations to hide
their timing. It looks for `crypto.getRandomValues` **once, when it loads**. React Native does not
have it (the name does not occur in the Hermes binary of React Native 0.88.2), and then noble leaves the protection out without an error. So `index.ts` installs Android
`SecureRandom` before any other import. `test/random.test.ts` shows both cases, and "Check this
app" counts the bytes on the phone.

Rejected: `react-native-libsodium` and `react-native-quick-crypto`. Native code is faster and has
better control of timing and memory. But a second binding would be needed for Node, and each React
Native release can break it. For a real product with large vaults this is worth another look.

## 2. A signed log per device, and one shared chain for members

Each device writes only its own chain, so two offline devices never fight over the next number.
Changes to the member list are rare and must have one order, so they share a chain and need the
server.

Rejected: one chain for everything. Every offline edit would have to be signed again after someone
else was first, and a crash in between could make two entries with one number. Also rejected: MLS
(RFC 9420). It gives stronger keys for large groups, but it is far more than the few devices of one
person need.

## 3. The pairing code is a secret, not a fingerprint of a key

The code holds 128 random bits. Both sides use them to authenticate their message through the
server, so one code covers both directions, and typing works the same way as scanning.

Rejected: a QR code with the public key of the new device. It proves the device to the member, but
not the vault to the device, so the server could lead the new device into a vault of its own.
Also rejected: a short code of six digits. It can be guessed, so it
needs a PAKE, which is one more protocol to get right.

## 4. Edits are signed at sync, not when they are saved

An edit waits as a draft in the encrypted file. Sync first takes in news, then signs drafts under
the newest vault key, saves them, and only then sends them. A signed entry is never signed again.
So a removal that is already known is respected by edits made before it, and a crash cannot make
two different entries with one number.

Rejected: signing at once. Every offline edit made before a removal would use the old key.

## 5. A lie stops sync until the person decides

A failed check refuses the whole answer, saves an alarm and turns sync off. A network error does
none of this.

Rejected: skipping the bad entry and going on. The person would not know, and the devices would
drift apart. The price: a server that honestly restores an old backup looks like an attack,
because to the client it is the same thing.

## What I did not build

- I did build HPKE from noble in 40 lines (`src/protocol/hpke.ts`), although a maintained package
  exists: `hpke` with `@panva/hpke-noble`. Its README mentions no audit, it covers far more than the one
  mode used here, and it is asynchronous, while the checks here run in one step. The package is used
  in the tests instead: both open each other's boxes, and the RFC 9180 vector matches. Nobody has
  reviewed `hpke.ts`. Switching to the package would be a fair choice too.
- No replacement of the recovery code, no size limits, no login on the server, no cleanup of old
  entries. The file and the server grow with every edit, and each save writes the whole file.
- The QR scanner is `expo-camera` and the QR drawing is `qrcode-generator`.
