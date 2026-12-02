import { Text, View } from 'react-native';
import Svg, { Circle, Rect } from 'react-native-svg';
import { C } from '@/lib/theme';

export default function Logo({ size = 32, compact = false }: { size?: number; compact?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
      <Svg width={size} height={size} viewBox="0 0 32 32">
        <Rect x={0.5} y={0.5} width={31} height={31} rx={8} fill="#0d1628" stroke="#2dd4bf" strokeOpacity={0.45} />
        <Circle cx={16} cy={16} r={3.5} fill="#2dd4bf" />
        <Circle cx={16} cy={16} r={8.5} fill="none" stroke="#e9c46a" strokeWidth={1.8} strokeDasharray="4 3" />
        <Circle cx={24.5} cy={16} r={1.6} fill="#2dd4bf" />
        <Circle cx={10} cy={10} r={1.3} fill="#e9c46a" />
      </Svg>
      {!compact && (
        <View>
          <Text style={{ fontSize: 16, fontWeight: '600', color: C.textStrong, letterSpacing: -0.2 }}>
            Sensor<Text style={{ color: C.brand }}>Ops</Text>
          </Text>
          <Text style={{ fontSize: 9.5, fontWeight: '500', letterSpacing: 1.4, color: C.faint, textTransform: 'uppercase' }}>ESP32 Fleet Intelligence</Text>
        </View>
      )}
    </View>
  );
}
