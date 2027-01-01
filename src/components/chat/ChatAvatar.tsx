import React, { useState } from 'react';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { Image } from 'expo-image';
import { useSharedTypography } from '../ui/sharedTypography';
import { pickAvatarSwatch } from './chatDesign';

export interface ChatAvatarProps {
  seed: string;
  name: string;
  avatarUrl?: string | null;
  size?: number;
  radius?: number;
  dark: boolean;
  style?: StyleProp<ViewStyle>;
}

/**
 * 聊天模块统一柔和方圆头像（Figma `07 · 聊天与联系人`：列表 48×48 r14 / 详情 96×96 r24）。
 * 有真实 `avatarUrl` 时通过 expo-image 内存+磁盘缓存展示（零闪图），底层同步保留首字兜底，
 * 即使切深浅色或图片瞬态异常也绝不会出现空白头像。
 */
export default React.memo(function ChatAvatar({
  seed,
  name,
  avatarUrl,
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
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const showImage = Boolean(avatarUrl && failedUri !== avatarUrl);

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
      {showImage && avatarUrl ? (
        <Image
          source={{ uri: avatarUrl }}
          style={[StyleSheet.absoluteFill, { width: size, height: size, borderRadius: resolvedRadius }]}
          contentFit="cover"
          cachePolicy="memory-disk"
          transition={0}
          recyclingKey={avatarUrl}
          onError={() => setFailedUri(avatarUrl)}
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
