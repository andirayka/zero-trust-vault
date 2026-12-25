// One item: read, edit, or choose between versions. Text is decrypted here and dropped on leaving.
import { useEffect, useState } from 'react';
import { Text, TextInput } from 'react-native';
import native from '../../modules/vault-native';
import type { Version, Vault } from '../client.ts';
import type { Content } from '../protocol/content.ts';
import { Body, Button, Page, styles } from './theme';

const SHOW_MS = 20_000;
const CLIPBOARD_MS = 30_000;

type Props = { vault: Vault; item: string | null; onBack: () => void; onSave: (content: Content, base: string[]) => Promise<void> };

const titleOf = (c: Content) => ('title' in c ? c.title : 'Deleted');

export function Item({ vault, item, onBack, onSave }: Props) {
  // Which versions the person looks at. A save replaces these and nothing else.
  const [versions] = useState<Version[]>(() => (item ? vault.view(item).versions : []));
  const [editing, setEditing] = useState(item === null);
  const only = versions[0];

  if (versions.length > 1) {
    const base = versions.map((v) => v.id);
    return (
      <Page title="Two versions" onBack={onBack}>
        <Body>This was changed on two devices at the same time. Both are safe. Which one do you want to keep?</Body>
        {versions.map((v, i) => (
          <VersionCard key={v.id} index={i} version={v} onKeep={() => onSave(v.content, base)} />
        ))}
      </Page>
    );
  }
  if (editing) {
    return <Editor content={only?.content} onBack={onBack} onSave={(content) => onSave(content, versions.map((v) => v.id))} />;
  }
  if (!only || !('title' in only.content)) return <Page title="Deleted" onBack={onBack}><Body>This item is gone.</Body></Page>;
  return (
    <Page title={only.content.title} onBack={onBack}>
      <Secret text={only.content.body} />
      <Body>{`Last change: ${only.device}${only.pending ? ', not sent yet' : ''}`}</Body>
      <Button id="edit" label="Edit" onPress={() => setEditing(true)} />
      <Button id="delete" label="Delete" kind="quiet" onPress={() => void onSave({ deleted: true }, [only.id])} />
    </Page>
  );
}

/** Hidden until asked for, and hidden again after 20 seconds. */
function Secret({ text }: { text: string }) {
  const [shown, setShown] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!shown) return;
    const timer = setTimeout(() => setShown(false), SHOW_MS);
    return () => clearTimeout(timer);
  }, [shown]);
  return (
    <>
      <Text style={styles.secret} testID="body">{shown ? text : '••••••••••'}</Text>
      <Button id="show" label={shown ? 'Hide' : 'Show'} kind="quiet" onPress={() => setShown(!shown)} />
      <Button id="copy" label={copied ? 'Copied for 30 seconds' : 'Copy'} kind="quiet"
        onPress={() => void native.copySecret(text, CLIPBOARD_MS).then(() => setCopied(true))} />
    </>
  );
}

function VersionCard(props: { index: number; version: Version; onKeep: () => void }) {
  const { content, device } = props.version;
  return (
    <>
      <Text style={styles.secret} testID={`version-${props.index}`}>
        {`${device}: ${titleOf(content)}${'body' in content ? `\n${content.body}` : ''}`}
      </Text>
      <Button id={`keep-${props.index}`} label={`Keep the one from ${device}`} onPress={props.onKeep} />
    </>
  );
}

function Editor(props: { content?: Content; onBack: () => void; onSave: (content: Content) => Promise<void> }) {
  const old = props.content && 'title' in props.content ? props.content : { title: '', body: '' };
  const [title, setTitle] = useState(old.title);
  const [body, setBody] = useState(old.body);
  const [busy, setBusy] = useState(false);
  // No autofill, no suggestions: a keyboard may learn what it sees.
  const quiet = { autoCorrect: false, autoComplete: 'off', importantForAutofill: 'no', placeholderTextColor: '#666' } as const;
  return (
    <Page title={props.content ? 'Edit' : 'New item'} onBack={props.onBack}>
      <TextInput testID="title-input" style={styles.input} value={title} onChangeText={setTitle} placeholder="Title" maxLength={80} {...quiet} />
      <TextInput testID="body-input" style={[styles.input, { minHeight: 140, textAlignVertical: 'top' }]} value={body} onChangeText={setBody}
        placeholder="Fake secret" multiline maxLength={4000} {...quiet} />
      <Button id="save" label="Save" disabled={busy || title.trim() === ''}
        onPress={() => { setBusy(true); void props.onSave({ title: title.trim(), body }); }} />
    </Page>
  );
}
