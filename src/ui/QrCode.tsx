import qrcode from 'qrcode-generator';
import { useMemo } from 'react';
import { View } from 'react-native';

const DOT = 8;

export function QrCode({ text }: { text: string }) {
  const rows = useMemo(() => {
    const qr = qrcode(0, 'M');
    qr.addData(text, 'Alphanumeric');
    qr.make();
    const size = qr.getModuleCount();
    return Array.from({ length: size }, (_, y) => Array.from({ length: size }, (_, x) => qr.isDark(y, x)));
  }, [text]);
  return (
    <View testID="qr" accessibilityLabel="QR code with the pairing code" style={{ alignSelf: 'center', padding: DOT * 4, backgroundColor: '#fff' }}>
      {rows.map((row, y) => (
        <View key={y} style={{ flexDirection: 'row' }}>
          {row.map((dark, x) => <View key={x} style={{ width: DOT, height: DOT, backgroundColor: dark ? '#000' : '#fff' }} />)}
        </View>
      ))}
    </View>
  );
}
