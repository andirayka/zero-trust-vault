// Everything before there is a vault on this phone, and the lock screen.
import { useEffect, useRef, useState } from 'react';
import { Text, TextInput } from 'react-native';
import native from '../../modules/vault-native';
import type { Vault } from '../client.ts';
import { readCode, writeCode } from '../protocol/codes.ts';
import { QrCode } from './QrCode';
import { createVault, errorText, restoreVault, startJoining, unlockVault } from './session';
import { Body, Button, ErrorText, Page, styles } from './theme';

type Done = { onVault: (vault: Vault) => void };

/** Runs one action at a time and shows its error. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

export function Start({ onVault, onCheck }: Done & { onCheck: () => void }) {
  const [step, setStep] = useState<'choose' | 'join' | 'restore'>('choose');
  const [recovery, setRecovery] = useState<{ code: string; vault: Vault } | null>(null);
  const { busy, error, run } = useAction();

  if (recovery) {
    return (
      <Page title="Your recovery code">
        <Body>Write this on paper. It opens your vault when every device is lost. It is shown only now.</Body>
        <Text style={styles.code} testID="recovery-code">{recovery.code}</Text>
        <Body>Anyone who has this code and can reach the server can read everything.</Body>
        <Button id="recovery-done" label="I wrote it down" onPress={() => onVault(recovery.vault)} />
      </Page>
    );
  }
  if (step === 'join') return <Join onVault={onVault} onBack={() => setStep('choose')} />;
  if (step === 'restore') return <Restore onVault={onVault} onBack={() => setStep('choose')} />;

  const ready = native.canAuthenticate();
  return (
    <Page title="Zero Trust Vault">
      <Body>Notes that sync between your devices. The server in between cannot read them, and when it lies you see it.</Body>
      <ErrorText>A demo that nobody has audited. Use fake content only.</ErrorText>
      {!ready && <ErrorText>Set a screen lock in Android Settings first. It protects the key of your vault.</ErrorText>}
      <Button id="create" label="New vault" disabled={busy || !ready}
        onPress={() => run(async () => {
          await native.setScreenSecure(true);
          const { vault, recovery: secret } = await createVault('Phone');
          setRecovery({ code: writeCode('recovery', secret), vault });
        })} />
      <Button id="join" label="Join my other device" kind="quiet" disabled={busy || !ready} onPress={() => setStep('join')} />
      <Button id="restore" label="Use a recovery code" kind="quiet" disabled={busy || !ready}
        onPress={() => run(async () => {
          await native.setScreenSecure(true); // before a code can be typed
          setStep('restore');
        })} />
      <Button id="check" label="Check this app" kind="quiet" onPress={onCheck} />
      {error && <ErrorText>{error}</ErrorText>}
    </Page>
  );
}

function Join({ onVault, onBack }: Done & { onBack: () => void }) {
  const [code, setCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    let stopped = false;
    let joining: Awaited<ReturnType<typeof startJoining>> | null = null;
    const start = async () => {
      if (started.current) return;
      started.current = true;
      await native.setScreenSecure(true);
      joining = await startJoining('Second phone');
      setCode(writeCode('pair', joining.pairing));
      while (!stopped) {
        const vault = await joining.check().catch((e) => {
          if ((e as { reason?: string }).reason) throw e; // the server lied: stop
          return null; // no network: keep trying
        });
        if (vault && !stopped) return onVault(vault);
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
    };
    start().catch((e) => {
      setCode(null);
      setError(errorText(e) ?? 'Pairing was stopped.');
    });
    return () => {
      stopped = true;
      joining?.stop();
    };
  }, [onVault]);

  return (
    <Page title="Join my other device" onBack={onBack}>
      {code && (
        <>
          <Body>On your other device choose “Add a device” and scan this, or type it there.</Body>
          <QrCode text={code} />
          <Text style={styles.code} testID="pairing-code">{code}</Text>
          <Body>Do not show it to anyone else. Waiting…</Body>
        </>
      )}
      {error && <ErrorText>{error}</ErrorText>}
    </Page>
  );
}

function Restore({ onVault, onBack }: Done & { onBack: () => void }) {
  const [typed, setTyped] = useState('');
  const { busy, error, run } = useAction();
  const secret = readCode('recovery', typed);
  return (
    <Page title="Use a recovery code" onBack={onBack}>
      <Body>Type the 28 characters from your paper.</Body>
      <CodeInput value={typed} onChange={setTyped} />
      <Button id="restore-go" label={busy ? 'Looking for your vault…' : 'Restore'} disabled={busy || !secret}
        onPress={() => run(async () => {
          const vault = await restoreVault(secret!, 'Restored phone');
          setTyped('');
          onVault(vault);
        })} />
      <Body>A new phone cannot know whether the server shows an old state. Afterwards look at “Devices” for one you had removed, and compare codes if you still have another device.</Body>
      {error && <ErrorText>{error}</ErrorText>}
    </Page>
  );
}

export function CodeInput(props: { value: string; onChange: (text: string) => void }) {
  return (
    <TextInput testID="code-input" style={styles.input} value={props.value} onChangeText={props.onChange} placeholder="XXXX-XXXX-…"
      placeholderTextColor="#666" autoCapitalize="characters" autoCorrect={false} autoComplete="off" importantForAutofill="no" multiline />
  );
}

export function Locked({ onVault, onErased }: Done & { onErased: () => void }) {
  const { busy, error, run } = useAction();
  const [asking, setAsking] = useState(false);
  return (
    <Page title="Locked">
      <Body>The key is inside this phone and opens only for your fingerprint or your screen lock.</Body>
      <Button id="unlock" label="Unlock" disabled={busy} onPress={() => run(async () => onVault(await unlockVault()))} />
      {error && <ErrorText>{error}</ErrorText>}
      <Button id="erase" label={asking ? 'Really erase it from this phone' : 'Erase this phone’s copy'} kind={asking ? 'danger' : 'quiet'}
        onPress={() => (asking ? run(async () => { await native.eraseAll(); onErased(); }) : setAsking(true))} />
    </Page>
  );
}
