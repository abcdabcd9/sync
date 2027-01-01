import type { FriendProfile } from '../../hooks/chat/useChatList';
import React from 'react';
import {
  StyleSheet,
  Text,
  View,
  type GestureResponderEvent,
} from 'react-native';
import { useAppTheme } from '../../context/ThemeContext';
import SemanticIcon from '../ui/SemanticIcon';
import SpringGlassPressable from '../ui/SpringGlassPressable';
import { useSharedTypography } from '../ui/sharedTypography';
import ChatAvatar from './ChatAvatar';
import { chatColors, chatType, formatConversationTime } from './chatDesign';

interface ConversationRowProps {
  item: FriendProfile;
  displayName: string;
  previewText: string;
  lastMsgTime?: number;
  unreadNum?: number;
  isMuted?: boolean;
  isPinned?: boolean;
  isSelected?: boolean;
  showDivider?: boolean;
  onPress?: () => void;
  onLongPress?: (event: GestureResponderEvent) => void;
}

/**
 * 会话列表行（Figma `257:505` / `328:6421` / `343:4233`）：
 * - 48×48 圆角 14 柔和方圆头像（支持真实头像）
 * - 昵称 + 右上角时间戳（`19:42` / `昨天`）
 * - 预览文本 + 右下角蓝色圆形未读徽标（静音时改为铃铛关闭图标 + 灰点）
 */
const ConversationRow = React.memo(function ConversationRow({
  item,
  displayName,
  previewText,
  lastMsgTime,
  unreadNum = 0,
  isMuted = false,
  isPinned = false,
  isSelected = false,
  showDivider = true,
  onPress,
  onLongPress,
}: ConversationRowProps) {
  const { isDark } = useAppTheme();
  const palette = isDark ? chatColors.dark : chatColors.light;
  const font = useSharedTypography();
  const timeLabel = formatConversationTime(lastMsgTime);

  const rowBg = isSelected
    ? palette.selectedBg
    : isPinned
      ? palette.pinnedBg
      : 'transparent';

  return (
    <SpringGlassPressable
      onPress={onPress}
      onLongPress={onLongPress}
      delayLongPress={250}
      scaleTo={0.97}
      accessibilityRole="button"
      accessibilityLabel={`${displayName}${unreadNum > 0 ? `，${unreadNum} 条未读` : ''}`}
      style={{ backgroundColor: rowBg }}
      contentStyle={styles.row}
    >
      <View style={styles.avatarWrap}>
        <ChatAvatar
          seed={item.id}
          name={displayName}
          avatarUrl={(item as { avatar_url?: string | null }).avatar_url ?? null}
          size={48}
          radius={14}
          dark={isDark}
        />
      </View>

      <View
        style={[
          styles.content,
          showDivider && !isSelected && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: palette.divider },
        ]}
      >
        <View style={styles.topLine}>
          <Text
            numberOfLines={1}
            style={[chatType.rowTitle, font('500'), styles.name, { color: palette.primaryText }]}
          >
            {displayName}
          </Text>
          {timeLabel !== '' && (
            <Text style={[chatType.timestamp, font('400'), { color: palette.mutedText }]}>
              {timeLabel}
            </Text>
          )}
        </View>

        <View style={styles.bottomLine}>
          <Text
            numberOfLines={1}
            style={[chatType.rowSubtitle, font('400'), styles.preview, { color: palette.secondaryText }]}
          >
            {previewText}
          </Text>

          <View style={styles.trailingMeta}>
            {isMuted && (
              <SemanticIcon name="bellOff" size={14} color={palette.mutedText} />
            )}
            {unreadNum > 0 && !isMuted && (
              <View style={[styles.unreadBadge, { backgroundColor: palette.unreadBadgeBg }]}>
                <Text style={[styles.unreadText, font('600')]}>
                  {unreadNum > 99 ? '99+' : unreadNum}
                </Text>
              </View>
            )}
            {unreadNum > 0 && isMuted && (
              <View style={[styles.mutedDot, { backgroundColor: palette.unreadMutedDot }]} />
            )}
          </View>
        </View>
      </View>
    </SpringGlassPressable>
  );
});

export default ConversationRow;

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 20,
  },
  avatarWrap: {
    paddingVertical: 13,
    paddingRight: 14,
  },
  content: {
    flex: 1,
    minWidth: 0,
    minHeight: 74,
    justifyContent: 'center',
    gap: 5,
  },
  topLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  name: {
    flex: 1,
    flexShrink: 1,
  },
  bottomLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  preview: {
    flex: 1,
    flexShrink: 1,
  },
  trailingMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 0,
  },
  unreadBadge: {
    minWidth: 22,
    height: 22,
    borderRadius: 11,
    paddingHorizontal: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  unreadText: {
    color: '#ffffff',
    fontSize: 13,
    lineHeight: 16,
  },
  mutedDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
});
