import { useState } from 'react';
import { Platform, View, type TextStyle } from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { iconRegistry, type SemanticIconName } from './semanticIcons';

export default function SemanticIcon({ name, size, color, weight = '500' }: {
  name: SemanticIconName;
  size: number;
  color: string;
  weight?: TextStyle['fontWeight'];
}) {
  const definition = iconRegistry[name];
  const [unavailable, setUnavailable] = useState('');
  return (
    <View pointerEvents="none" accessible={false} importantForAccessibility="no-hide-descendants"
      style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      {Platform.OS === 'ios' && unavailable !== definition.ios ? (
        <Image key={`${definition.ios}:${color}`} source={definition.ios} contentFit="contain" tintColor={color}
          onError={() => setUnavailable(definition.ios)}
          style={{ width: size, height: size, fontSize: size * 0.88, fontWeight: weight }} />
      ) : <Ionicons name={definition.android} color={color} size={size * 0.9} />}
    </View>
  );
}
