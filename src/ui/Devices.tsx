import { CameraView, useCameraPermissions } from 'expo-camera';
import { useState } from 'react';
import { Text, View } from 'react-native';
import type { Offer, Vault } from '../client.ts';
import { readCode } from '../protocol/codes.ts';
import { errorText } from './session';
import { CodeInput } from './Setup';
import { Body, Button, ErrorText, Page, Row, styles } from './theme';

type Props = { vault: Vault; onBack: () => void; onChanged: () => void };

export function Devices({ vault, onBack, onChanged }: Props) {
  const [screen, setScreen] = useState<'list' | 'add' | 'compare'>('list');
  const [removing, setRemoving] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (screen === 'add') return <AddDevice vault={vault} onBack={() => setScreen('list')} onChanged={onChanged} />;
  if (screen === 'compare') {
    return (
      <Page title="Compare codes" onBack={() => setScreen('list')}>
        <Body>Sync both devices, then hold them side by side.</Body>
        <Text style={styles.code} testID="compare-code">{vault.compareCode}</Text>
        {vault.unsent > 0 && <ErrorText>This device has changes that are not sent yet. Sync first.</ErrorText>}
        <Body>Same digits: both devices have the same history.</Body>
        <Body>Different digits after syncing both again: the server is showing them different histories.</Body>
      </Page>
    );
  }

  const target = vault.devices().find((d) => d.id === removing);
  if (target) {
    return (
      <Page title={`Remove ${target.name}?`} onBack={() => setRemoving(null)}>
        <Body>It cannot read anything you write from now on.</Body>
        <Body>It can still read everything it already had. Change any password it could see.</Body>
        <Button id="remove-confirm" label={busy ? 'Making a new key…' : 'Remove it'} kind="danger" disabled={busy}
          onPress={async () => {
            setBusy(true);
            const result = await vault.remove(target.id).catch(() => 'offline' as const);
            setBusy(false);
            setRemoving(null);
            setError(result === 'offline' ? 'The removal is not confirmed yet. Sync, then look here again.' : null);
            onChanged();
          }} />
      </Page>
    );
  }

  return (
    <Page title="Devices" onBack={onBack}>
      {vault.devices().map((d, i) => (
        <Row key={d.id} id={`device-${i}`} title={d.name} note={d.removed ? 'Removed' : d.me ? 'This device' : 'Tap to remove'}
          onPress={d.removed || d.me ? undefined : () => setRemoving(d.id)} />
      ))}
      <Body id="epoch">{`Vault key number ${vault.epoch}`}</Body>
      {error && <ErrorText>{error}</ErrorText>}
      <Button id="add-device" label="Add a device" onPress={() => setScreen('add')} />
      <Button id="compare" label="Compare codes" kind="quiet" onPress={() => setScreen('compare')} />
    </Page>
  );
}

function AddDevice({ vault, onBack, onChanged }: Props) {
  const [typed, setTyped] = useState('');
  const [scanning, setScanning] = useState(false);
  const [found, setFound] = useState<{ pairing: Uint8Array; offer: Offer } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [permission, askPermission] = useCameraPermissions();

  async function look(text: string) {
    const pairing = readCode('pair', text);
    setScanning(false);
    if (!pairing) return setError('This is not a pairing code. Check for a typing mistake.');
    setBusy(true);
    setError(null);
    try {
      const offer = await vault.readOffer(pairing);
      if (offer) setFound({ pairing, offer });
      else setError('No device is waiting with this code.');
    } catch (e) {
      const lied = (e as { reason?: string }).reason === 'fake-pairing';
      setError(lied ? 'The server changed the pairing message. Nothing was added.' : errorText(e));
    }
    setBusy(false);
  }

  if (found) {
    return (
      <Page title={`Add “${found.offer.name}”?`} onBack={onBack}>
        <Body>It will be able to read everything in this vault. Its key was checked with the code you entered.</Body>
        <Button id="approve" label={busy ? 'Adding…' : 'Add it'} disabled={busy}
          onPress={async () => {
            setBusy(true);
            try {
              const result = await vault.approve(found.pairing, found.offer);
              if (result === 'offline') setError('The server cannot be reached. Try again.');
              else onBack();
            } catch (e) {
              setError(errorText(e));
            }
            setBusy(false);
            onChanged();
          }} />
        {error && <ErrorText>{error}</ErrorText>}
      </Page>
    );
  }

  return (
    <Page title="Add a device" onBack={onBack}>
      <Body>On the new device choose “Join my other device”. Scan or type the code it shows.</Body>
      {scanning ? (
        <View style={{ height: 320, borderRadius: 12, overflow: 'hidden' }}>
          <CameraView style={{ flex: 1 }} barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onBarcodeScanned={({ data }) => void look(data)} />
        </View>
      ) : (
        <Button id="scan" label="Scan the code"
          onPress={async () => {
            const granted = permission?.granted || (await askPermission()).granted;
            if (granted) setScanning(true);
            else setError('Without the camera you can still type the code.');
          }} />
      )}
      <CodeInput value={typed} onChange={setTyped} />
      <Button id="find-device" label={busy ? 'Looking…' : 'Use this code'} kind="quiet" disabled={busy || typed.length === 0} onPress={() => void look(typed)} />
      {error && <ErrorText>{error}</ErrorText>}
    </Page>
  );
}
