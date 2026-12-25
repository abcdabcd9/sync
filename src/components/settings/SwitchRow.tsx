import React from 'react';
import { StyleSheet, Switch, Text, View } from 'react-native';
import { useAppTheme } from '../../context/ThemeContext';
import { haptic } from '../../constants/haptics';
import { useSharedTypography } from '../ui/sharedTypography';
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
  const { isDark } = useAppTheme();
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
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderBottomColor: palette.separator,
          },
        ]}
      >
        <View style={styles.textWrap}>
          <Text style={[profileType.rowTitle, font('400'), { color: palette.primaryText }]}>
            {title}
          </Text>
          {desc ? (
            <Text style={[profileType.tileSubtitle, font('400'), styles.desc, { color: palette.secondaryText }]}>
              {desc}
            </Text>
          ) : null}
        </View>
        <Switch
          value={Boolean(value)}
          onValueChange={handleChange}
          disabled={disabled}
          trackColor={{ false: palette.separator, true: palette.success }}
          ios_backgroundColor={palette.separator}
          thumbColor="#ffffff"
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
