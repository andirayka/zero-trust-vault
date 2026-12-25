# Interview notes

**1. The server is hostile. What can it still do?**
Stay silent, delete, and watch metadata. It can also show two devices different histories until
one entry links them or a person compares the codes. The second table in `docs/threat-model.md`
lists all of it, and two tests in `test/attacks.test.ts` show the undetected cases on purpose.

**2. How does the client notice a missing entry?**
In three ways. A gap breaks the hash chain of that device. A shorter log than last time is a
rollback. And each entry names the newest entries its author had seen, so hiding a whole device
shows as soon as another device refers to it. All three are in `extend` in `src/protocol/state.ts`
and `pull` in `src/client.ts`.

**3. Why can the server not add its own device?**
Two gates. The member list needs the signature of a member. And the pairing messages are encrypted
with a 128-bit secret that only travels from screen to camera. The server passes the messages on
but cannot make one. It would need to see the code.

**4. What can a removed device read?**
Everything it had, forever. Removal only protects what is written later, because the new vault key
is not wrapped for it. The app says so before you confirm. The first mutation run found that no
test would notice if the key stayed the same. The test for that now exists.

**5. Why noble, and what went wrong?**
Pure JavaScript, audited, and the same code in Node and on the phone. The trap was that
noble-curves drops its timing protection silently when there is no random source at load time.
React Native has none. See `src/platform/random.ts` and `test/random.test.ts`.

**6. What does the Keystore protect here?**
One 32-byte secret on disk. All other keys derive from it. The Keystore key cannot be exported and
each use needs a fingerprint or the screen lock, tied to that one cipher. While the vault is open
the secrets are in JS memory, and Keystore cannot help there.

**7. Can you wipe secrets from memory in JavaScript?**
No. I overwrite the arrays I own, but the engine may have copied them, and strings and BigInts
cannot be overwritten. So I keep text out of state unless it is on the screen, and I say what is
not guaranteed.

**8. What happens if the app is killed in the middle of a sync?**
Drafts are signed and saved before they are sent. After a restart the client asks what the server
has and sends the rest. The server ignores an entry it already has. Tests in `test/sync.test.ts`
kill it before and after the server got the entry.
