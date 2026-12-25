# Threat model

The server is the main attacker. It holds all stored data, sees all traffic and may answer
anything. It may also work together with a device that was removed.

Trusted: the person, the devices that are members right now, Android Keystore, the noble
libraries, and the app build itself.

Every test named here is in `test/`. "Attack" tests are in `test/attacks.test.ts`. Each one
checks that the attack really happened, that the client names it, and that the client keeps the
state it had, also after a restart.

## Attacks with a defence

| Attacker | Goal | Defence | Test | What remains |
| --- | --- | --- | --- | --- |
| Server | Read content, titles, device names | XChaCha20-Poly1305 with keys that only members can open | `server-sees`: the server file holds no title, body, device name, code or key | It sees metadata: who wrote when, how often, how many items and devices, sizes in steps of 256 bytes |
| Server | Tell deletions from edits | Same message type, same padding | `server-sees`: cannot tell a deletion from a short edit by its size | Timing may hint at it |
| Server | Change content | Ed25519 over the exact text | attack: change-content; any changed character in an answer is refused | None known |
| Server | Forge an entry | Same | attack: change-signature | None known |
| Server | Send an entry twice | Sequence number and hash chain | attack: replay | None known |
| Server | Change the order in one log | Hash chain | attack: reorder | Order between two devices has no meaning unless one had seen the other |
| Server | Drop an entry in the middle | Hash chain | attack: drop-middle | None known |
| Server | Say it has more than it gives | Counts are compared with what arrived | attack: claim-more | None known |
| Server | Hide everything one device wrote | `seen`: each entry names the newest entry of the other devices | attack: drop-and-hide | Only found once another device that saw it writes something |
| Server | Go back to an older state | The client remembers the last head of every log | attack: rollback of the whole server | A new or restored phone has no memory. See below |
| Server | Undo the removal of a device | The roster is a chain too, and its length is remembered | attack: rollback that undoes the removal | Same |
| Server | Confirm an entry and throw it away | The next answer must contain it | attack: accept-and-forget | Found at the next sync, not at once |
| Server | Invent entries from this phone | Own entries may only come from this phone | attack: fake-own-entry | None known |
| Server | Add its own device | Roster entries need the signature of a member | attack: add-own-device | None known |
| Server | Put its own key into a pairing | The offer is authenticated with the 128-bit secret in the pairing code | attack: the server puts its own key into the pairing | Someone who sees the code and works with the server can win the race |
| Server | Lead a new device into a vault that the server made | The welcome is authenticated with the same secret and fixes the roster hash | attack: the server leads a new device into a vault of its own | Same |
| Server | Show old data to a device that was just paired | The "add" entry names the newest entry of every log | attack: rollback shown to a device that has just been paired | None known |
| Server | Build a fake vault for someone who restores | "create" is also signed by the recovery key | attack: the server builds a fake vault for someone who restores | None known |
| Removed device and server | Read what is written later | New vault key, wrapped only for those who stay | attack: a removed device and the server work together | It keeps everything it had. A device that has not heard of the removal still writes under the old key |
| Removed device and server | Go on writing | "remove" fixes the last valid entry of that device | same test | None known |
| Removed device and server | Add itself again | Its signature no longer counts | same test | None known |
| Member device, buggy | Wrap the new key for the removed device too | The list of readers must match the members exactly | attack: a key list that still includes the removed device | It can still leak the key in another way |
| Copied device key and server | Show devices two histories, each validly signed | `seen` carries the hash, not only the number | attack: two histories from a copied device key | Only once an entry links them |
| Anyone | Use messages of another version | Unknown versions and fields are refused | attack: a version or a field this app does not know | None known |
| Other app or thief, phone locked | Read the files of the app | Keystore key that needs the person for each use; no backup | the state file: changed or cut short is refused. Keystore itself: `verify:emulator`, passed on an emulator, whose Keystore is software only | A thief who knows the screen lock can open the vault |
| Someone behind you, or a screen recorder | See a secret on the screen | FLAG_SECURE, hidden until "Show", hidden again after 20 s, lock after 30 s in the background | `verify:emulator`: FLAG_SECURE is set, and the vault locks in the background | A camera pointed at the screen |

## Attacks without a defence

| Attacker | Goal | Why it works | What helps |
| --- | --- | --- | --- |
| Server | Say "nothing new" forever | A client cannot prove that something it never heard of exists. Test: not detected: "nothing new" looks honest | Compare the codes of two devices |
| Server | Show two devices different histories | Until an entry links them, both look right | Compare the codes. Same test |
| Server | Show a restoring phone an old state | It remembers nothing. The roster gives a lower limit only. Test: not detected at restore | Compare with a device that still works. Without one, nothing |
| Server | Delete everything, or stop working | It holds the only shared copy | Each device keeps a full encrypted copy |
| Server | Fill the phone with huge answers | There is no size limit on an answer | Not built |
| Server | Learn when and from where you work | It carries the traffic | Not built. TLS would hide it from others, not from the server |
| Outsider who knows a vault id | Download ciphertext, or push junk that then sets off alarms | The demo server has no login | A real server must authenticate requests. Content stays safe without it |
| Finder of the recovery code | Read everything and add a device | The code is a full key by design, and it cannot be replaced yet | Keep it on paper. The new device shows up under "Devices" |
| Removed device | Keep what it had | It already had the keys and the text | Change the passwords it could see |
| Malicious member device | Anything a member can do: read all, remove others, sign two histories | Members are trusted | Remove it |
| Malware with root, or a changed app build | Read the keys while the vault is open | The keys are in the memory of this process | Out of scope |
| Someone with a memory dump | Find keys or text after locking | See "Memory" below | Restart the phone |
| Keyboard app | Learn what is typed | Android gives it every key press. The app only asks it not to suggest | Use a keyboard you trust |

## Memory: what JavaScript cannot promise

The app fills its key arrays with zeros when it locks. That is a best effort only:

- Hermes moves objects during garbage collection, so old copies can stay in memory.
- noble makes working copies, and BigInt values cannot be wiped at all.
- Strings cannot be changed. Titles, bodies, codes and the JSON text stay until the memory is used
  again. This includes the text that React Native copies to the native side to draw it.
- `saveSecret` wipes its own copy in Kotlin. The bridge may have made another.

So the promise is: after locking, the app holds no reference to a key or a text. The promise is
not that the bytes are gone.

## Clipboard

Copied text is marked as sensitive, so Android 13 and later hide it in the preview. It is cleared
after 30 seconds. The app may not look at the clipboard from the background, so it clears whatever
is there by then. If Android freezes or kills the app first, the text stays.
