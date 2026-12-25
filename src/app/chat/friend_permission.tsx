import type { FriendPermissionParams } from '../../types/navigation';
import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';

import { useAppTheme } from '../../context/ThemeContext';
import { haptic } from '../../constants/haptics';
import ChatSubPageFrame from '../../components/chat/ChatSubPageFrame';
import { chatColors, chatType } from '../../components/chat/chatDesign';
import SemanticIcon from '../../components/ui/SemanticIcon';
import { useSharedTypography } from '../../components/ui/sharedTypography';

// params: id, nickname
// 朋友权限（L3 独立页）
const PERMISSIONS = [
  {
    key: 'all',
    label: '聊天、朋友圈、微信运动等',
    desc: '对方可以看到你的朋友圈与运动数据',
  },
  {
    key: 'chat',
    label: '仅聊天',
    desc: '对方只能与你聊天，看不到朋友圈与运动数据',
  },
] as const;

export default function FriendPermissionScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? chatColors.dark : chatColors.light;
  const font = useSharedTypography();
  const { nickname } = useLocalSearchParams<Partial<FriendPermissionParams>>();

  // 本地选择（权限字段尚未落到数据库，先做交互闭环）
  const [selected, setSelected] = useState<string>('all');

  const handlePick = (key: string) => {
    haptic.selection();
    setSelected(key);
    haptic.success();
  };

  return (
    <ChatSubPageFrame dark={isDark} title="朋友权限">
      <Text style={[chatType.sectionTitle, font('700'), styles.sectionHeading, { color: palette.primaryText }]}>
        {nickname ? `对「${nickname}」的权限` : '权限范围'}
      </Text>
      <View style={[styles.groupCard, { backgroundColor: palette.cardBg }]}>
        {PERMISSIONS.map((opt, index) => {
          const active = opt.key === selected;
          const isLast = index === PERMISSIONS.length - 1;
          return (
            <Pressable
              key={opt.key}
              style={({ pressed }) => [
                styles.row,
                !isLast && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: palette.rowSeparator },
                pressed && styles.pressed,
              ]}
              onPress={() => handlePick(opt.key)}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              accessibilityLabel={opt.label}
            >
              <View style={styles.textCol}>
                <Text style={[chatType.rowTitle, font('500'), { color: palette.primaryText }]}>
                  {opt.label}
                </Text>
                <Text style={[chatType.rowSubtitle, font('400'), { color: palette.secondaryText }]}>
                  {opt.desc}
                </Text>
              </View>
              {active ? <SemanticIcon name="check" size={18} color={palette.accent} /> : null}
            </Pressable>
          );
        })}
      </View>
      <Text style={[chatType.rowSubtitle, font('400'), styles.footerText, { color: palette.secondaryText }]}>
        修改权限不会通知对方。
      </Text>
    </ChatSubPageFrame>
  );
}

const styles = StyleSheet.create({
  sectionHeading: {
    marginTop: 4,
    marginBottom: 10,
  },
  groupCard: {
    borderRadius: 18,
    paddingHorizontal: 16,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 66,
    paddingVertical: 12,
    gap: 12,
  },
  textCol: { flex: 1, gap: 3 },
  footerText: {
    marginTop: 12,
    paddingHorizontal: 4,
    lineHeight: 19,
  },
  pressed: { opacity: 0.68 },
});
