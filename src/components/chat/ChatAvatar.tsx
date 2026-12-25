import React from 'react';
import { Image, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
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
 * 有真实 `avatarUrl` 时展示头像图片，无头像时按 ID 稳定映射四色柔和底色与首字。
 */
export default function ChatAvatar({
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
  const fontSize = Math.max(14, Math.round(size * 0.39));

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
      {avatarUrl ? (
        <Image source={{ uri: avatarUrl }} style={StyleSheet.absoluteFill} />
      ) : (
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
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
});
