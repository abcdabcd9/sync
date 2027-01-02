// --- START OF FILE src/components/ui/InviteFriendRow.tsx ---
// 👥 好友邀请行（公共复用层）
//
// Figma 来源：`44:615` Player / Invite friend row（362 × 72）
//   - 头像 40 × 40，圆角 20，底色 #8894a2，首字母 16px Medium 白色，内缩 left 14 / top 10
//   - 好友名 16px Medium #17171a，left 70 / top 14
//   - 副标题 12px Regular #8e8e93，left 70 / top 40
//   - 邀请按钮 62 × 32，圆角 16，底 #e8f1fd，文字 13px Medium #007aff，left 17 / top 7
//   - 分隔线 1px #e5e5ea，left 70 / right 16 / bottom 0
//
// 该 symbol 是「02 · 普通模式播放器」页面唯一可读的邀请控件，作为权威视觉基准。

import React, { useEffect, useState } from 'react';
import { DeviceEventEmitter, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { glassControlColors, glassControlMetrics, glassControlType, typeStyle } from './glassControls';
import { useSharedTypography } from './sharedTypography';
import { useLocalAvatarUri } from '../../services/avatarDiskCache';

type InviteFriendRowProps = {
  entityId?: string;
  friend: string;
  initial: string;
  avatarUrl?: string | null;
  compact?: boolean;
  dark: boolean;
  subtitle?: string;
  actionLabel?: string;
  onInvite?: () => void;
  invited?: boolean;
  disabled?: boolean;
  showDivider?: boolean;
};

export default function InviteFriendRow({
  entityId,
  friend,
  initial,
  avatarUrl,
  compact = false,
  dark,
  subtitle = 'Sync 好友',
  actionLabel = '邀请',
  onInvite,
  invited = false,
  disabled = false,
  showDivider = true,
}: InviteFriendRowProps) {
  const type = useSharedTypography();
  const palette = dark ? glassControlColors.dark : glassControlColors.light;
  const { height } = glassControlMetrics.inviteRow;
  const avatar = glassControlMetrics.inviteAvatar;
  const action = glassControlMetrics.inviteAction;
  const divider = glassControlMetrics.inviteDivider;
  const blocked = disabled || invited;
  const { uri: resolvedAvatarUri, markBroken } = useLocalAvatarUri(entityId ?? null, avatarUrl ?? null, 'avatar');
  const [failedUri, setFailedUri] = useState<string | null>(null);

  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('SYNC_NETWORK_RECONNECTED', () => {
      setFailedUri(null);
    });
    return () => sub.remove();
  }, []);

  const showImage = Boolean(resolvedAvatarUri && failedUri !== resolvedAvatarUri);

  return (
    <View style={[styles.row, { height: compact ? 68 : height, backgroundColor: compact ? 'transparent' : palette.surface }]}>
      <View
        style={[
          styles.avatar,
          {
            width: avatar.size,
            height: avatar.size,
            borderRadius: avatar.radius,
            backgroundColor: compact && dark ? '#8894A2' : palette.avatar,
          },
        ]}
      >
        {/* 始终保留底层首字母兜底，图片加载失败或离线时不出现空白圆 */}
        <Text
          numberOfLines={1}
          style={[
            typeStyle(glassControlType.avatarInitial),
            type('500'),
            styles.avatarInitial,
            { color: palette.avatarText },
          ]}
        >
          {initial}
        </Text>
        {showImage && resolvedAvatarUri ? (
          <Image
            source={{ uri: resolvedAvatarUri }}
            style={StyleSheet.absoluteFill}
            contentFit="cover"
            cachePolicy="memory-disk"
            transition={0}
            recyclingKey={entityId || friend}
            onError={() => {
              markBroken(resolvedAvatarUri);
              setFailedUri(resolvedAvatarUri);
            }}
          />
        ) : null}
      </View>

      <View style={styles.labels}>
        <Text
          numberOfLines={1}
          style={[typeStyle(glassControlType.rowTitle), type('500'), { color: palette.primaryText }]}
        >
          {friend}
        </Text>
        <Text
          numberOfLines={1}
          style={[typeStyle(glassControlType.rowSubtitle), type('400'), { color: palette.secondaryText }]}
        >
          {subtitle}
        </Text>
      </View>

      <Pressable
        onPress={onInvite}
        disabled={blocked || !onInvite}
        accessibilityRole="button"
        accessibilityLabel={invited ? `${friend} 已邀请` : `${actionLabel} ${friend}`}
        accessibilityState={{ disabled: blocked || !onInvite }}
        style={({ pressed }) => [
          styles.action,
          {
            width: action.width,
            height: action.height,
            borderRadius: action.radius,
            backgroundColor: compact && dark ? '#ffffff29' : palette.actionSurface,
          },
          pressed && styles.pressed,
          blocked && styles.blocked,
        ]}
      >
        <Text
          numberOfLines={1}
          style={[typeStyle(glassControlType.actionLabel), type('500'), { color: compact && dark ? '#E5E5EA' : palette.actionText }]}
        >
          {invited ? '已邀请' : actionLabel}
        </Text>
      </Pressable>

      {showDivider && (
        <View
          pointerEvents="none"
          style={[
            styles.divider,
            {
              height: divider.thickness,
              left: divider.insetLeft,
              right: divider.insetRight,
              backgroundColor: compact && dark ? '#ffffff1f' : palette.divider,
            },
          ]}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', paddingLeft: 16, paddingRight: 16 },
  avatar: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  avatarInitial: { textAlign: 'center', textAlignVertical: 'center' },
  labels: { flex: 1, marginLeft: 14, justifyContent: 'center' },
  action: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  pressed: Platform.OS === 'ios' ? { opacity: 0.72 } : {},
  blocked: { opacity: 0.5 },
  divider: { position: 'absolute', bottom: 0 },
});
// --- END OF FILE src/components/ui/InviteFriendRow.tsx ---
