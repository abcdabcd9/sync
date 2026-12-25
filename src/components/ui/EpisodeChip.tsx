// --- START OF FILE src/components/ui/EpisodeChip.tsx ---
// 🎬 选集胶囊（公共复用层）
//
// Figma 来源（REST 版本固定 2429632016539896001）：
//   - `37:477` Player / Episode chip：50 × 42，圆角 12，白底，16/500 #17171a
//   - `37:485` 选中态：底 #E4EFFD，文本 #007AFF
// 所有数值来自真实图层，未确证项不写入。

import { Pressable, StyleSheet, Text, View } from 'react-native';
import { glassControlColors, glassControlMetrics, glassControlType, typeStyle } from './glassControls';
import { useSharedTypography } from './sharedTypography';

type EpisodeChipProps = {
  label: string;
  dark: boolean;
  /** 选中态：底 #E4EFFD / 文本 #007AFF（对应 `37:485`） */
  selected?: boolean;
  onPress?: () => void;
  disabled?: boolean;
  accessibilityLabel?: string;
  size?: { width: number; height: number };
  selectionColors?: { background: string; text: string };
};

export default function EpisodeChip({
  label,
  dark,
  selected = false,
  onPress,
  disabled = false,
  accessibilityLabel,
  size,
  selectionColors,
}: EpisodeChipProps) {
  const type = useSharedTypography();
  const palette = dark ? glassControlColors.dark : glassControlColors.light;
  const { radius } = glassControlMetrics.episodeChip;
  const { width, height } = size ?? glassControlMetrics.episodeChip;

  const background = selected ? (selectionColors?.background ?? palette.chipSelectedSurface) : palette.surface;
  const textColor = selected ? (selectionColors?.text ?? palette.chipSelectedText) : palette.primaryText;

  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || !onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: disabled || !onPress, selected }}
      style={({ pressed }) => [
        styles.chip,
        { width, height, borderRadius: radius, backgroundColor: background },
        pressed && styles.pressed,
        disabled && styles.disabled,
      ]}
    >
      <View pointerEvents="none" style={styles.center}>
        <Text
          numberOfLines={1}
          style={[typeStyle(glassControlType.chipLabel), type('500'), { color: textColor, lineHeight: 20 }]}
        >
          {label}
        </Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chip: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  center: { alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: 0.72 },
  disabled: { opacity: 0.4 },
});
// --- END OF FILE src/components/ui/EpisodeChip.tsx ---
