import React from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { useAppTheme } from '../../context/ThemeContext';
import SettingsPage from '../../components/settings/SettingsPage';
import SemanticIcon from '../../components/ui/SemanticIcon';
import { useSharedTypography } from '../../components/ui/sharedTypography';
import { profileColors, profileType } from '../../components/profile/profileDesign';

// 私密空间：阶段 6 实现相册 / 笔记，当前为统一 Figma 风格占位页
export default function PrivateSpaceScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? profileColors.dark : profileColors.light;
  const font = useSharedTypography();

  return (
    <SettingsPage title="私密空间" pageBgOverride={palette.pageBg}>
      <View style={[styles.emptyCard, { backgroundColor: palette.cardBg }]}>
        <View style={[styles.iconBox, { backgroundColor: palette.accentSoft }]}>
          <SemanticIcon name="settings" size={26} color={palette.accent} />
        </View>
        <Text style={[profileType.tileTitle, font('600'), styles.title, { color: palette.primaryText }]}>
          私密空间即将上线
        </Text>
        <Text style={[profileType.caption, font('400'), styles.desc, { color: palette.secondaryText }]}>
          这里将存放只属于你的相册与笔记，内容仅本机可见，不会同步给任何好友。
        </Text>
      </View>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  emptyCard: {
    borderRadius: 20,
    alignItems: 'center',
    paddingVertical: 48,
    paddingHorizontal: 24,
  },
  iconBox: {
    width: 60,
    height: 60,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
  },
  title: { marginBottom: 8 },
  desc: { textAlign: 'center', lineHeight: 20 },
});
