import React, { useState } from 'react';
import { Platform, Animated, Pressable, StyleSheet, Text, View } from 'react-native';
import { useAppTheme } from '../context/ThemeContext';
import { DURATION, SCALE } from '../constants/motion';
import { haptic } from '../constants/haptics';
import SemanticIcon from './ui/SemanticIcon';
import { useSharedTypography } from './ui/sharedTypography';
import { healthColors } from './health/healthDesign';

// 动画走 RN 内置 Animated + useNativeDriver，不依赖 Reanimated
export default function MealListItem({
  meal,
  checked,
  onPress,
}: {
  meal: string;
  checked?: boolean;
  onPress?: () => void;
}) {
  const { isDark } = useAppTheme();
  const palette = isDark ? healthColors.dark : healthColors.light;
  const font = useSharedTypography();
  const [scale] = useState(() => new Animated.Value(1));

  const animateTo = (to: number) => {
    Animated.timing(scale, {
      toValue: to,
      duration: DURATION.instant,
      useNativeDriver: true,
    }).start();
  };

  const handlePress = () => {
    if (checked) haptic.success();
    else haptic.light();
    if (onPress) onPress();
  };

  return (
    <Pressable
      onPress={handlePress}
      onPressIn={() => animateTo(SCALE.pressIn)}
      onPressOut={() => animateTo(SCALE.pressOut)}
      accessibilityRole="button"
      accessibilityLabel={`${meal}，${checked ? '已打卡' : '未打卡'}`}
      style={({ pressed }) => [pressed && styles.pressed]}
    >
      <Animated.View style={[styles.container, { transform: [{ scale }] }]}>
        <View style={styles.leftContent}>
          <View
            style={[
              styles.iconBox,
              checked
                ? { backgroundColor: palette.diet, borderWidth: 0 }
                : { backgroundColor: 'transparent', borderColor: palette.mutedText, borderWidth: 1.5 },
            ]}
          >
            {checked ? <SemanticIcon name="check" size={14} color="#ffffff" /> : null}
          </View>
          <Text style={[styles.title, font('500'), { color: palette.primaryText }]}>{meal}</Text>
        </View>
        <View style={styles.rightContent}>
          <Text
            style={[
              styles.statusText,
              font('400'),
              { color: checked ? palette.diet : palette.secondaryText },
            ]}
          >
            {checked ? '已记录' : '未记录'}
          </Text>
          <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
        </View>
      </Animated.View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 14,
    paddingHorizontal: 16,
    minHeight: 56,
  },
  leftContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  rightContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  iconBox: {
    width: 26,
    height: 26,
    borderRadius: 13,
    justifyContent: 'center',
    alignItems: 'center',
  },
  title: {
    fontSize: 16,
    lineHeight: 22,
  },
  statusText: {
    fontSize: 13,
    lineHeight: 18,
  },
  pressed: Platform.OS === 'ios' ? { opacity: 0.72 } : {},
});
