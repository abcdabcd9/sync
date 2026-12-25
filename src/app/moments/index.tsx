import React from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { useAppTheme } from '../../context/ThemeContext';
import SettingsPage from '../../components/settings/SettingsPage';
import SemanticIcon from '../../components/ui/SemanticIcon';
import { useSharedTypography } from '../../components/ui/sharedTypography';
import { profileColors, profileType } from '../../components/profile/profileDesign';

// 我的动态：阶段 6 实现发布 / 时间线，当前为 Figma P2.6 占位页
export default function MomentsScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? profileColors.dark : profileColors.light;
  const font = useSharedTypography();

  return (
    <SettingsPage title="我的动态" pageBgOverride={palette.pageBg}>
      <View style={[styles.emptyCard, { backgroundColor: palette.cardBg }]}>
        <View style={[styles.iconBox, { backgroundColor: palette.accentSoft }]}>
          <SemanticIcon name="photo" size={28} color={palette.accent} />
        </View>
        <Text style={[profileType.tileTitle, font('600'), styles.title, { color: palette.primaryText }]}>
          动态即将上线
        </Text>
        <Text style={[profileType.caption, font('400'), styles.desc, { color: palette.secondaryText }]}>
          这里将展示好友动态与你的分享。发布内容前可单独设置可见范围，仅好友可见。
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
