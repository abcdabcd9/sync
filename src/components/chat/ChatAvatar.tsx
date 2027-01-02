import React, { useEffect, useState } from 'react';
import { DeviceEventEmitter, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { Image } from 'expo-image';
import { useSharedTypography } from '../ui/sharedTypography';
import { useLocalAvatarUri } from '../../services/avatarDiskCache';
import { pickAvatarSwatch } from './chatDesign';

export interface ChatAvatarProps {
  seed: string;
  name: string;
  avatarUrl?: string | null;
  /** 可选真实实体 ID：未传时若 `seed` 为真实用户 ID 仍启用持久化缓存；若调用方仅用昵称兜底可显式传 null 避免重名覆盖 */
  cacheEntityId?: string | null;
  size?: number;
  radius?: number;
  dark: boolean;
  style?: StyleProp<ViewStyle>;
}

/**
 * 聊天模块统一柔和方圆头像（Figma `07 · 聊天与联系人`：列表 48×48 r14 / 详情 96×96 r24）。
 * 优先走 `documentDirectory/avatar_cache/` 本地持久化 `file://` 渲染（第 0 帧零网络、零闪图），
 * 底层同步保留首字兜底，断网重连自动静默修复加载失败的头像，绝不因 URL 切换破坏已有位图。
 */
export default React.memo(function ChatAvatar({
  seed,
  name,
  avatarUrl,
  cacheEntityId,
  size = 48,
  radius,
  dark,
  style,
}: ChatAvatarProps) {
  const font = useSharedTypography();
  const swatch = pickAvatarSwatch(seed || name || 'sync', dark);
  const resolvedRadius = radius ?? Math.round(size * 0.29);
  const initial = (name || '友').trim().slice(0, 1).toUpperCase();
  const fontSize = size < 24 ? Math.max(8, Math.round(size * 0.52)) : Math.max(14, Math.round(size * 0.39));
  const resolvedEntityId = cacheEntityId !== undefined ? cacheEntityId : (seed || null);
  const { uri: resolvedUri, markBroken } = useLocalAvatarUri(resolvedEntityId, avatarUrl ?? null, 'avatar');
  const [failedUri, setFailedUri] = useState<string | null>(null);

  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('SYNC_NETWORK_RECONNECTED', () => {
      setFailedUri(null);
    });
    return () => sub.remove();
  }, []);

  const showImage = Boolean(resolvedUri && failedUri !== resolvedUri);

  return (
    <View
      style={[
        styles.box,
        {
          width: size,
          height: size,
          borderRadius: resolvedRadius,
          backgroundColor: swatch.bg,
        },
        style,
      ]}
    >
      <Text
        numberOfLines={1}
        style={[
          font('500'),
          {
            color: swatch.text,
            fontSize,
            lineHeight: Math.round(fontSize * 1.2),
          },
        ]}
      >
        {initial}
      </Text>
      {showImage && resolvedUri ? (
        <Image
          source={{ uri: resolvedUri }}
          style={[StyleSheet.absoluteFill, { width: size, height: size, borderRadius: resolvedRadius }]}
          contentFit="cover"
          cachePolicy="memory-disk"
          transition={0}
          recyclingKey={seed || name || 'avatar'}
          onError={() => {
            markBroken(resolvedUri);
            setFailedUri(resolvedUri);
          }}
        />
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  box: {
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
});
