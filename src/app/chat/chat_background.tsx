import type { ChatBackgroundParams } from '../../types/navigation';
import React from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';

import { useAppTheme } from '../../context/ThemeContext';
import { useAuth } from '../../hooks/useAuth';
import { haptic } from '../../constants/haptics';
import { useChatPrefs } from '../../hooks/chat/useChatPrefs';
import { CHAT_BACKGROUNDS } from '../../constants/settings';
import ChatSubPageFrame from '../../components/chat/ChatSubPageFrame';
import { chatColors, chatType } from '../../components/chat/chatDesign';
import SemanticIcon from '../../components/ui/SemanticIcon';
import { useSharedTypography } from '../../components/ui/sharedTypography';

// params: targetId, targetName
// 设置当前聊天背景（L3 独立页）
export default function ChatBackgroundScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? chatColors.dark : chatColors.light;
  const font = useSharedTypography();
  const { user } = useAuth()!; // The chat routes are mounted inside AuthProvider.
  const { targetId } = useLocalSearchParams<{
    [Key in keyof ChatBackgroundParams]: ChatBackgroundParams[Key];
  }>();

  const prefs = useChatPrefs(user);
  const currentKey = prefs.getBackground(targetId);

  const handlePick = (key: (typeof CHAT_BACKGROUNDS)[number]['key']) => {
    haptic.selection();
    prefs.setBackground(targetId, key);
    haptic.success();
  };

  const swatchColorFor = (key: (typeof CHAT_BACKGROUNDS)[number]['key']) => {
    if (key === 'light') return chatColors.light.pageBg;
    if (key === 'dark') return chatColors.dark.pageBg;
    return palette.pageBg;
  };

  return (
    <ChatSubPageFrame dark={isDark} title="聊天背景">
      <Text style={[chatType.sectionTitle, font('700'), styles.sectionHeading, { color: palette.primaryText }]}>
        选择背景风格
      </Text>
      <View style={[styles.groupCard, { backgroundColor: palette.cardBg }]}>
        {CHAT_BACKGROUNDS.map((opt, index) => {
          const active = opt.key === currentKey;
          const isLast = index === CHAT_BACKGROUNDS.length - 1;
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
              <View
                style={[
                  styles.previewDot,
                  {
                    backgroundColor: swatchColorFor(opt.key),
                    borderColor: active ? palette.accent : palette.divider,
                  },
                ]}
              />
              <View style={styles.textCol}>
                <Text style={[chatType.rowTitle, font('500'), { color: palette.primaryText }]}>
                  {opt.label}
                </Text>
                {opt.desc ? (
                  <Text style={[chatType.rowSubtitle, font('400'), { color: palette.secondaryText }]}>
                    {opt.desc}
                  </Text>
                ) : null}
              </View>
              {active ? <SemanticIcon name="check" size={18} color={palette.accent} /> : null}
            </Pressable>
          );
        })}
      </View>
      <Text style={[chatType.rowSubtitle, font('400'), styles.footerText, { color: palette.secondaryText }]}>
        背景仅对当前会话生效，可随时更换。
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
    minHeight: 62,
    paddingVertical: 12,
    gap: 12,
  },
  previewDot: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 1.5,
  },
  textCol: { flex: 1, gap: 2 },
  footerText: {
    marginTop: 12,
    paddingHorizontal: 4,
    lineHeight: 19,
  },
  pressed: Platform.OS === 'ios' ? { opacity: 0.68 } : {},
});
