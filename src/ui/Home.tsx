import type { Alarm, SyncResult } from '../client.ts';
import type { Reason } from '../protocol/format.ts';
import { Body, Button, Page, Row } from './theme';

export type Line = { item: string; title: string; conflict: boolean; pending: boolean };

const TOLD: Partial<Record<Reason, string>> = {
  'bad-signature': 'The server sent something that none of your devices signed.',
  'broken-chain': 'The server left out, repeated or reordered changes.',
  'missing-entry': 'The server is hiding a change that another device has seen.',
  rollback: 'The server went back to an older state.',
  'split-history': 'The server showed your devices different histories.',
  'own-history': 'The server claims changes from this phone that this phone did not make.',
  'after-removal': 'The server accepted changes from a device you removed.',
};

export function AlarmScreen(props: { alarm: Alarm; onRetry: () => void; onRead: () => void }) {
  return (
    <Page title="The server lied">
      <Body id="alarm-text">{TOLD[props.alarm.reason] ?? 'The server sent something that cannot be true.'}</Body>
      <Body>Nothing from that answer was used. What you had on this phone is unchanged, and sync is off.</Body>
      <Body id="alarm-reason">{`Reason: ${props.alarm.reason}`}</Body>
      <Button id="alarm-retry" label="Try again" onPress={props.onRetry} />
      <Button id="alarm-read" label="Read my items, stay offline" kind="quiet" onPress={props.onRead} />
    </Page>
  );
}

const STATUS: Record<SyncResult, string> = {
  synced: 'In sync',
  offline: 'Server not reached',
  alarm: 'Sync is off: the server lied',
  removed: 'This phone was removed',
};

type Props = {
  lines: Line[];
  status: SyncResult | null;
  unsent: number;
  onOpen: (item: string | null) => void;
  onSync: () => void;
  onDevices: () => void;
  onCheck: () => void;
  onLock: () => void;
};

export function Home(p: Props) {
  return (
    <Page title="My vault">
      <Row id="status" title={p.status ? STATUS[p.status] : 'Syncing…'} tone={p.status === 'alarm' ? 'warn' : 'normal'}
        note={p.unsent > 0 ? `${p.unsent} not sent · tap to sync` : 'The server confirmed everything · tap to sync'} onPress={p.onSync} />
      {p.lines.length === 0 && <Body>Nothing here yet. Use fake content only.</Body>}
      {p.lines.map((line) => (
        <Row key={line.item} id={`item-${line.title}`} title={line.title} tone={line.conflict ? 'warn' : 'normal'}
          note={line.conflict ? 'Two versions · tap to choose' : line.pending ? 'Not sent yet' : undefined} onPress={() => p.onOpen(line.item)} />
      ))}
      <Button id="new" label="New item" onPress={() => p.onOpen(null)} />
      <Button id="devices" label="Devices" kind="quiet" onPress={p.onDevices} />
      <Button id="check" label="Check this app" kind="quiet" onPress={p.onCheck} />
      <Button id="lock" label="Lock" kind="quiet" onPress={p.onLock} />
    </Page>
  );
}
