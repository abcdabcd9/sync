import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useAppTheme } from '../../context/ThemeContext';
import { haptic } from '../../constants/haptics';
import FigmaSwitch from '../ui/FigmaSwitch';
import { scaleTextStyle, useSharedTypography } from '../ui/sharedTypography';
import { profileColors, profileType } from '../profile/profileDesign';

/**
 * Figma `08 · 个人中心` 设置开关行（56dp 高度，系统绿色开关）。
 */
interface SwitchRowProps {
  title: string;
  desc?: string;
  value: boolean;
  onValueChange?: (next: boolean) => void;
  isFirst?: boolean;
  isLast?: boolean;
  disabled?: boolean;
}

export default function SwitchRow({
  title,
  desc,
  value,
  onValueChange,
  isLast = false,
  disabled = false,
}: SwitchRowProps) {
  const { isDark, fontScale = 1 } = useAppTheme();
  const palette = isDark ? profileColors.dark : profileColors.light;
  const font = useSharedTypography();

  const handleChange = (next: boolean) => {
    haptic.selection();
    if (onValueChange) onValueChange(next);
  };

  return (
    <View style={[styles.wrap, disabled && styles.disabled]}>
      <View
        style={[
          styles.row,
          !isLast && {
            borderBottomWidth: 1,
            borderBottomColor: palette.separator,
          },
        ]}
      >
        <View style={styles.textWrap}>
          <Text style={[scaleTextStyle(profileType.rowTitle, fontScale), font('400'), { color: palette.primaryText }]}>
            {title}
          </Text>
          {desc ? (
            <Text style={[scaleTextStyle(profileType.tileSubtitle, fontScale), font('400'), styles.desc, { color: palette.secondaryText }]}>
              {desc}
            </Text>
          ) : null}
        </View>
        <FigmaSwitch
          value={Boolean(value)}
          onValueChange={handleChange}
          disabled={disabled}
          activeColor={palette.success}
          inactiveColor={isDark ? '#3a3b40' : '#e4e4e9'}
          accessibilityLabel={title}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: 16 },
  disabled: { opacity: 0.45 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 56,
    paddingVertical: 10,
    gap: 12,
  },
  textWrap: { flex: 1 },
  desc: { marginTop: 3 },
});
