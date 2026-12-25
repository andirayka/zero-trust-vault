import type { ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

export function Page(props: { title: string; children: ReactNode; onBack?: () => void }) {
  return (
    <ScrollView style={styles.page} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      {props.onBack && (
        <Pressable testID="back" accessibilityRole="button" onPress={props.onBack} hitSlop={12}>
          <Text style={styles.back}>‹ Back</Text>
        </Pressable>
      )}
      <Text style={styles.title} testID="title">{props.title}</Text>
      {props.children}
    </ScrollView>
  );
}

type ButtonProps = { id: string; label: string; onPress: () => void; disabled?: boolean; kind?: 'main' | 'quiet' | 'danger' };

export function Button({ id, label, onPress, disabled = false, kind = 'main' }: ButtonProps) {
  return (
    <Pressable testID={id} accessibilityRole="button" disabled={disabled} onPress={onPress}
      style={[styles.button, kind === 'quiet' && styles.quiet, kind === 'danger' && styles.danger, disabled && styles.disabled]}>
      <Text style={[styles.buttonText, kind === 'quiet' && styles.quietText]}>{label}</Text>
    </Pressable>
  );
}

export const Body = (props: { children: ReactNode; id?: string }) => <Text style={styles.text} testID={props.id}>{props.children}</Text>;
export const ErrorText = (props: { children: ReactNode }) => <Text style={styles.error} testID="error">{props.children}</Text>;

export function Row(props: { id: string; title: string; note?: string; tone?: 'normal' | 'warn'; onPress?: () => void }) {
  return (
    <Pressable testID={props.id} disabled={!props.onPress} onPress={props.onPress} style={[styles.row, props.tone === 'warn' && styles.rowWarn]}>
      <Text style={styles.rowTitle}>{props.title}</Text>
      {props.note && <Text style={styles.rowNote}>{props.note}</Text>}
    </Pressable>
  );
}

export const Space = () => <View style={{ height: 4 }} />;

export const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: '#fff' },
  content: { paddingHorizontal: 24, paddingTop: 64, paddingBottom: 48, gap: 16 },
  back: { fontSize: 20, fontWeight: '700', color: '#0b57d0' },
  title: { fontSize: 32, fontWeight: '800', color: '#111' },
  text: { fontSize: 20, lineHeight: 28, color: '#333' },
  error: { fontSize: 20, lineHeight: 28, fontWeight: '700', color: '#b00020' },
  button: { backgroundColor: '#0b57d0', borderRadius: 12, paddingVertical: 18, paddingHorizontal: 12, alignItems: 'center' },
  buttonText: { fontSize: 22, fontWeight: '800', color: '#fff', textAlign: 'center' },
  quiet: { backgroundColor: '#e8e8e8' },
  quietText: { color: '#111' },
  danger: { backgroundColor: '#b00020' },
  disabled: { opacity: 0.4 },
  row: { borderWidth: 2, borderColor: '#111', borderRadius: 12, padding: 16, gap: 4 },
  rowWarn: { borderColor: '#b00020', backgroundColor: '#fff3f3' },
  rowTitle: { fontSize: 22, fontWeight: '800', color: '#111' },
  rowNote: { fontSize: 18, color: '#444' },
  input: { borderWidth: 2, borderColor: '#111', borderRadius: 12, fontSize: 22, paddingHorizontal: 16, paddingVertical: 12, color: '#111' },
  secret: { fontSize: 24, lineHeight: 34, color: '#111', backgroundColor: '#f2f2f2', borderRadius: 12, padding: 16 },
  code: { fontSize: 28, lineHeight: 40, fontWeight: '800', fontFamily: 'monospace', color: '#111', textAlign: 'center' },
});
