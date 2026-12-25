import type { FavoriteItem } from '../../hooks/chat/useChatFavorites';
import React, { useCallback, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';

import { useAppTheme } from '../../context/ThemeContext';
import { useAuth } from '../../hooks/useAuth';
import { haptic } from '../../constants/haptics';
import { useChatFavorites } from '../../hooks/chat/useChatFavorites';
import ChatSubPageFrame from '../../components/chat/ChatSubPageFrame';
import { chatColors, chatType } from '../../components/chat/chatDesign';
import SemanticIcon from '../../components/ui/SemanticIcon';
import type { SemanticIconName } from '../../components/ui/semanticIcons';
import { useSharedTypography } from '../../components/ui/sharedTypography';

const TYPE_LABEL: Partial<Record<string, string>> = {
  text: '文字',
  image: '图片',
  video: '视频',
  audio: '语音',
};

const TYPE_ICON: Partial<Record<string, SemanticIconName>> = {
  text: 'messages',
  image: 'photo',
  video: 'videocam',
  audio: 'mic',
};

const formatTime = (ts: number) => {
  if (!ts) return '';
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/**
 * 消息收藏页（Figma `308:1563` / `320:1739` / `320:1802`）：
 * 保留按账号隔离的收藏读取、点击回原会话、长按单项移除与清空收藏。
 */
export default function ChatFavoritesScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? chatColors.dark : chatColors.light;
  const font = useSharedTypography();
  const router = useRouter();
  const { user } = useAuth()!;
  const favorites = useChatFavorites(user);

  const [activeId, setActiveId] = useState<string | null>(null);

  const handleOpenSource = useCallback(
    (item: FavoriteItem) => {
      if (!item?.peerId) return;
      haptic.light();
      router.push({
        pathname: '/chat_room',
        params: { targetId: item.peerId, targetName: item.peerName || '好友' },
      });
    },
    [router],
  );

  const handleRemove = useCallback(
    (item: FavoriteItem) => {
      haptic.warning();
      Alert.alert('取消收藏', '确定要从收藏中移除这条消息吗？', [
        { text: '取消', style: 'cancel' },
        {
          text: '移除',
          style: 'destructive',
          onPress: () => {
            favorites.removeFavorite(item.id);
            haptic.success();
            setActiveId(null);
          },
        },
      ]);
    },
    [favorites],
  );

  const handleClearAll = useCallback(() => {
    if (favorites.count === 0) return;
    haptic.warning();
    Alert.alert('清空收藏', '确定要清空全部收藏吗？此操作不可恢复。', [
      { text: '取消', style: 'cancel' },
      {
        text: '清空',
        style: 'destructive',
        onPress: () => {
          favorites.clearFavorites();
          haptic.success();
        },
      },
    ]);
  }, [favorites]);

  const renderPreview = (item: FavoriteItem) => {
    if (item.type === 'text') return item.text || '（空消息）';
    if (item.type === 'audio') return `语音 ${item.duration || 0}"`;
    return `[${TYPE_LABEL[item.type] || '消息'}]`;
  };

  return (
    <ChatSubPageFrame dark={isDark} title="消息收藏">
      {favorites.count > 0 && (
        <Text style={[chatType.rowSubtitle, font('400'), styles.countLabel, { color: palette.secondaryText }]}>
          共 {favorites.count} 条
        </Text>
      )}

      <View style={[styles.card, { backgroundColor: palette.cardBg }]}>
        {favorites.count === 0 ? (
          <View style={styles.empty}>
            <SemanticIcon name="starOutline" size={38} color={palette.mutedText} />
            <Text style={[chatType.rowTitle, font('500'), { color: palette.primaryText }]}>
              还没有收藏任何消息
            </Text>
            <Text style={[chatType.rowSubtitle, font('400'), styles.emptyHint, { color: palette.secondaryText }]}>
              在聊天中长按消息，选择「收藏」即可保存到这里
            </Text>
          </View>
        ) : (
          favorites.items.map((item, index) => (
            <Pressable
              key={item.id}
              style={({ pressed }) => [
                styles.row,
                index > 0 && {
                  borderTopWidth: StyleSheet.hairlineWidth,
                  borderTopColor: palette.rowSeparator,
                },
                activeId === item.id && { backgroundColor: palette.selectedBg },
                pressed && styles.pressed,
              ]}
              onPress={() => handleOpenSource(item)}
              onLongPress={() => {
                haptic.medium();
                setActiveId(item.id);
              }}
              delayLongPress={250}
              accessibilityRole="button"
              accessibilityLabel={`收藏消息：${renderPreview(item)}`}
              accessibilityHint="点击回到原会话，长按可移除"
            >
              <View style={[styles.iconBox, { backgroundColor: palette.accentSoft }]}>
                <SemanticIcon
                  name={TYPE_ICON[item.type] || 'messages'}
                  size={18}
                  color={palette.accent}
                />
              </View>
              <View style={styles.textCol}>
                <Text
                  numberOfLines={2}
                  style={[chatType.rowTitle, font('400'), { color: palette.primaryText }]}
                >
                  {renderPreview(item)}
                </Text>
                <View style={styles.metaRow}>
                  <Text
                    numberOfLines={1}
                    style={[chatType.timestamp, font('400'), { color: palette.secondaryText }]}
                  >
                    {item.peerName || '未知会话'}
                  </Text>
                  <Text
                    numberOfLines={1}
                    style={[chatType.timestamp, font('400'), { color: palette.mutedText }]}
                  >
                    {formatTime(item.savedAt)}
                  </Text>
                </View>
              </View>
              {activeId === item.id && (
                <Pressable
                  style={({ pressed }) => [styles.removeBtn, pressed && styles.pressed]}
                  onPress={() => handleRemove(item)}
                  accessibilityRole="button"
                  accessibilityLabel="移除收藏"
                >
                  <SemanticIcon name="trash" size={18} color={palette.danger} />
                </Pressable>
              )}
            </Pressable>
          ))
        )}
      </View>

      {favorites.count > 0 && (
        <Pressable
          style={({ pressed }) => [
            styles.clearBtn,
            { backgroundColor: isDark ? 'rgba(255,69,58,0.16)' : 'rgba(255,59,48,0.1)' },
            pressed && styles.pressed,
          ]}
          onPress={handleClearAll}
          accessibilityRole="button"
          accessibilityLabel="清空收藏"
        >
          <Text style={[styles.clearText, font('500'), { color: palette.danger }]}>清空收藏</Text>
        </Pressable>
      )}
    </ChatSubPageFrame>
  );
}

const styles = StyleSheet.create({
  countLabel: { marginTop: -8, marginBottom: 14 },
  card: {
    borderRadius: 18,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
    minHeight: 68,
  },
  iconBox: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  textCol: { flex: 1, minWidth: 0, gap: 5 },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  removeBtn: { padding: 8 },
  empty: {
    alignItems: 'center',
    paddingVertical: 48,
    paddingHorizontal: 24,
    gap: 10,
  },
  emptyHint: { textAlign: 'center', lineHeight: 19 },
  clearBtn: {
    marginTop: 20,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  clearText: { fontSize: 16, lineHeight: 21 },
  pressed: { opacity: 0.68 },
});
