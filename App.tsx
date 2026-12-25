import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, BackHandler } from 'react-native';
import native from './modules/vault-native';
import type { SyncResult, Vault } from './src/client.ts';
import { selfCheck } from './src/platform/selfCheck';
import type { Check } from './src/platform/selfCheck';
import { Devices } from './src/ui/Devices';
import { AlarmScreen, Home } from './src/ui/Home';
import type { Line } from './src/ui/Home';
import { Item } from './src/ui/Item';
import { hasVault } from './src/ui/session';
import { Locked, Start } from './src/ui/Setup';
import { Body, Button, Page, Row } from './src/ui/theme';

const SYNC_EVERY_MS = 5_000;
const LOCK_AFTER_MS = 30_000;

type Gate = 'loading' | 'start' | 'locked' | 'open';
type Screen = { name: 'home' } | { name: 'item'; item: string | null } | { name: 'devices' };

export default function App() {
  const [gate, setGate] = useState<Gate>('loading');
  const [screen, setScreen] = useState<Screen>({ name: 'home' });
  const [lines, setLines] = useState<Line[]>([]);
  const [status, setStatus] = useState<SyncResult | null>(null);
  const [alarmRead, setAlarmRead] = useState(false);
  const [checks, setChecks] = useState<Check[] | null>(null);
  // The open vault holds keys, so it stays in a ref and out of React state.
  const vault = useRef<Vault | null>(null);

  const refresh = useCallback(() => {
    if (!vault.current) return;
    setLines(
      vault.current.items()
        .map(({ item, versions }) => {
          const content = versions.map((v) => v.content).find((c) => 'title' in c);
          return { item, title: content && 'title' in content ? content.title : 'Deleted', conflict: versions.length > 1, pending: versions.some((v) => v.pending) };
        })
        .sort((a, b) => a.title.localeCompare(b.title)),
    );
  }, []);

  const sync = useCallback(async () => {
    const open = vault.current;
    if (!open) return;
    const result = await open.sync().catch(() => null);
    if (vault.current !== open || result === null) return; // locked in the meantime
    setStatus(result);
    refresh();
  }, [refresh]);

  const lock = useCallback(() => {
    const open = vault.current;
    if (!open) return;
    vault.current = null;
    void open.lock();
    // Unmounts every screen that holds decrypted text.
    setLines([]);
    setStatus(null);
    setAlarmRead(false);
    setScreen({ name: 'home' });
    setGate('locked');
  }, []);

  const opened = useCallback((open: Vault) => {
    // Secure the window first, so a secret is never drawn on a window that can be captured.
    void native.setScreenSecure(true).then(() => {
      vault.current = open;
      setGate('open');
      refresh();
      void sync();
    });
  }, [refresh, sync]);

  const lookForVault = useCallback(() => {
    void hasVault().then((yes) => setGate(yes ? 'locked' : 'start'));
  }, []);
  useEffect(lookForVault, [lookForVault]);

  useEffect(() => {
    if (gate !== 'open') return;
    const timer = setInterval(() => void sync(), SYNC_EVERY_MS);
    return () => clearInterval(timer);
  }, [gate, sync]);

  // Two ways to lock in the background: the native timer, and the clock on return, because
  // Android may freeze the whole process before the timer runs.
  useEffect(() => {
    let leftAt = 0;
    const timeout = native.addListener('onBackgroundTimeout', lock);
    const state = AppState.addEventListener('change', (next) => {
      if (next === 'background') leftAt = Date.now();
      if (next === 'active' && leftAt > 0) {
        if (Date.now() - leftAt >= LOCK_AFTER_MS) lock();
        leftAt = 0;
      }
    });
    return () => {
      timeout.remove();
      state.remove();
    };
  }, [lock]);

  useEffect(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      if (checks) setChecks(null);
      else if (gate === 'open' && screen.name !== 'home') setScreen({ name: 'home' });
      else return false;
      return true;
    });
    return () => back.remove();
  }, [checks, gate, screen.name]);

  const home = () => {
    refresh();
    setScreen({ name: 'home' });
  };

  function content() {
    if (checks) {
      const ok = checks.every((c) => c.ok);
      return (
        <Page title={ok ? 'All checks passed' : 'A check failed'} onBack={() => setChecks(null)}>
          {checks.map((c) => <Row key={c.id} id={`check-${c.id}`} title={c.ok ? 'OK' : 'FAILED'} note={c.label} tone={c.ok ? 'normal' : 'warn'} />)}
        </Page>
      );
    }
    if (gate === 'loading') return null;
    if (gate === 'start') return <Start onVault={opened} onCheck={() => setChecks(selfCheck())} />;
    const open = vault.current;
    if (gate === 'locked' || !open) return <Locked onVault={opened} onErased={lookForVault} />;

    if (status === 'removed') {
      return (
        <Page title="This phone was removed">
          <Body>Another device removed it. It gets nothing new. What it already had is still here until you erase it.</Body>
          <Button id="erase-removed" label="Erase this phone’s copy" kind="danger"
            onPress={() => { lock(); void native.eraseAll().then(lookForVault); }} />
        </Page>
      );
    }
    // Not over an open item: the person may be typing. The alarm waits for the way back.
    if (open.alarm && !alarmRead && screen.name !== 'item') {
      return <AlarmScreen alarm={open.alarm} onRead={() => setAlarmRead(true)}
        onRetry={() => { setStatus(null); void open.clearAlarm().then(sync); }} />;
    }
    if (screen.name === 'item') {
      return (
        <Item vault={open} item={screen.item} onBack={home}
          onSave={async (next, base) => {
            if (screen.item) await open.edit(screen.item, next, base);
            else await open.add(next);
            home();
            void sync();
          }} />
      );
    }
    if (screen.name === 'devices') return <Devices vault={open} onBack={home} onChanged={() => void sync()} />;
    return (
      <Home lines={lines} status={status} unsent={open.unsent} onOpen={(item) => setScreen({ name: 'item', item })}
        onSync={() => { if (open.alarm) setAlarmRead(false); else void sync(); }}
        onDevices={() => setScreen({ name: 'devices' })} onCheck={() => setChecks(selfCheck())} onLock={lock} />
    );
  }

  return (
    <>
      <StatusBar style="dark" />
      {content()}
    </>
  );
}
