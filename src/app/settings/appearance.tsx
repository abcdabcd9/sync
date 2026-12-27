import React from 'react';
import type { ThemeMode } from '../../types/settings';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import { useAppTheme } from '../../context/ThemeContext';
import { haptic } from '../../constants/haptics';
import SettingsPage, { Group, GroupTitle } from '../../components/settings/SettingsPage';
import SemanticIcon from '../../components/ui/SemanticIcon';
import { useSharedTypography } from '../../components/ui/sharedTypography';
import { profileColors, profileType } from '../../components/profile/profileDesign';

// 主题模式切换（跟随系统 / 浅色 / 深色，Figma P2.8）
const THEME_OPTIONS: readonly {
  key: ThemeMode;
  label: string;
  desc: string;
}[] = [
  { key: 'system', label: '跟随系统', desc: '随系统深浅色自动切换' },
  { key: 'light', label: '浅色', desc: '始终使用浅色外观' },
  { key: 'dark', label: '深色', desc: '始终使用深色外观' },
];

export default function AppearanceSettingsScreen() {
  const { isDark, themeMode, setThemeMode } = useAppTheme();
  const palette = isDark ? profileColors.dark : profileColors.light;
  const font = useSharedTypography();

  const handlePick = (key: ThemeMode) => {
    if (key === themeMode) return;
    haptic.selection();
    setThemeMode(key);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  };

  return (
    <SettingsPage title="外观" footer="外观模式会立即生效，并保存在本机。">
      <GroupTitle style={styles.firstTitle}>显示主题</GroupTitle>
      <Group>
        {THEME_OPTIONS.map((opt, index) => {
          const selected = opt.key === themeMode;
          const isLast = index === THEME_OPTIONS.length - 1;
          return (
            <View key={opt.key} style={styles.rowWrap}>
              <Pressable
                style={({ pressed }) => [
                  styles.row,
                  !isLast && {
                    borderBottomWidth: 1,
                    borderBottomColor: palette.separator,
                  },
                  pressed && styles.pressed,
                ]}
                onPress={() => handlePick(opt.key)}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                accessibilityLabel={opt.label}
              >
                <View style={styles.textWrap}>
                  <Text style={[profileType.rowTitle, font('400'), { color: palette.primaryText }]}>
                    {opt.label}
                  </Text>
                  <Text
                    style={[
                      profileType.tileSubtitle,
                      font('400'),
                      styles.desc,
                      { color: palette.secondaryText },
                    ]}
                  >
                    {opt.desc}
                  </Text>
                </View>
                {selected ? <SemanticIcon name="check" size={18} color={palette.accent} /> : null}
              </Pressable>
            </View>
          );
        })}
      </Group>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  firstTitle: { marginTop: 4 },
  rowWrap: { paddingHorizontal: 16 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 62,
    paddingVertical: 10,
    gap: 12,
  },
  textWrap: { flex: 1 },
  desc: { marginTop: 3 },
  pressed: Platform.OS === 'ios' ? { opacity: 0.68 } : {},
});
