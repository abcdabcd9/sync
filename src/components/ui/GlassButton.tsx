// --- START OF FILE src/components/ui/GlassButton.tsx ---
import { useMemo } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import GlassSurface from './GlassSurface';
import { glassControlColors, glassControlType, typeStyle } from './glassControls';
import { useSharedTypography } from './sharedTypography';

export type GlassButtonShape = 'circle' | 'pill';
export type GlassButtonSize = 'sm' | 'md' | 'lg';

export interface GlassButtonProps {
  /** 圆形按钮直径 / 胶囊按钮高度基准 */
  shape?: GlassButtonShape;
  size?: GlassButtonSize;
  /** Ionicons 图标名（Android 与 iOS 回退统一使用） */
  icon?: keyof typeof Ionicons.glyphMap;
  /** 文本标签；与 icon 同时存在时图标在左 */
  label?: string;
  dark?: boolean;
  disabled?: boolean;
  loading?: boolean;
  /** 选中态：使用强调色描边与文字 */
  active?: boolean;
  onPress?: () => void;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}

const SIZE_MAP: Record<GlassButtonSize, { diameter: number; pillHeight: number; icon: number; padH: number }> = {
  sm: { diameter: 32, pillHeight: 32, icon: 16, padH: 12 },
  md: { diameter: 44, pillHeight: 40, icon: 20, padH: 16 },
  lg: { diameter: 56, pillHeight: 48, icon: 24, padH: 20 },
};

export default function GlassButton({
  shape = 'circle',
  size = 'md',
  icon,
  label,
  dark = false,
  disabled = false,
  loading = false,
  active = false,
  onPress,
  accessibilityLabel,
  style,
}: GlassButtonProps) {
  const palette = dark ? glassControlColors.dark : glassControlColors.light;
  const metrics = SIZE_MAP[size];
  const type = useSharedTypography();

  const shellStyle = useMemo<StyleProp<ViewStyle>>(() => {
    if (shape === 'circle') {
      return {
        width: metrics.diameter,
        height: metrics.diameter,
        borderRadius: metrics.diameter / 2,
      };
    }
    return {
      height: metrics.pillHeight,
      borderRadius: metrics.pillHeight / 2,
      paddingHorizontal: metrics.padH,
    };
  }, [shape, metrics]);

  const tint = active ? palette.actionText : palette.primaryText;
  const blocked = disabled || loading;

  return (
    <Pressable
      onPress={blocked ? undefined : onPress}
      disabled={blocked}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: blocked, selected: active }}
      style={({ pressed }) => [
        { opacity: blocked ? 0.4 : pressed ? 0.72 : 1 },
        style,
      ]}
    >
      <GlassSurface
        dark={dark}
        radius={shape === 'circle' ? metrics.diameter / 2 : metrics.pillHeight / 2}
        style={[styles.surface, shellStyle]}
      >
        <View style={styles.content}>
          {loading ? (
            <ActivityIndicator size="small" color={tint} />
          ) : (
            <>
              {icon ? (
                <Ionicons
                  name={icon}
                  size={metrics.icon}
                  color={tint}
                  style={label ? styles.iconGap : undefined}
                />
              ) : null}
              {label ? (
                <Text
                  numberOfLines={1}
                  style={[
                    typeStyle(glassControlType.actionLabel),
                    type('500'),
                    { color: tint },
                  ]}
                >
                  {label}
                </Text>
              ) : null}
            </>
          )}
        </View>
      </GlassSurface>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  surface: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  content: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconGap: {
    marginRight: 6,
  },
});
// --- END OF FILE src/components/ui/GlassButton.tsx ---
