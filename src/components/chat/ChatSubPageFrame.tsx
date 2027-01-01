import React, { type ReactNode } from 'react';
import {
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { router } from 'expo-router';
import { haptic } from '../../constants/haptics';
import GlassSurface from '../ui/GlassSurface';
import SemanticIcon from '../ui/SemanticIcon';
import SpringGlassPressable from '../ui/SpringGlassPressable';
import { getDeviceLayout } from '../ui/adaptiveLayout';
import { useSharedTypography } from '../ui/sharedTypography';
import { chatColors, chatType, getChatLayoutGeometry } from './chatDesign';

export interface ChatSubPageFrameProps {
  dark: boolean;
  title?: string;
  onBack?: () => void;
  rightSlot?: ReactNode;
  scroll?: boolean;
  children: ReactNode;
  contentStyle?: StyleProp<ViewStyle>;
}

/**
 * 聊天与联系人子页统一壳层（Figma P4 / P6.1 / P6.2）：
 * - 顶部 Liquid Glass 返回圆钮 + 可选右侧玻璃按钮；
 * - 可选 34/700 大标题；
 * - 手机贴边、平板自动居中限宽，统一安全区适配。
 */
export default function ChatSubPageFrame({
  dark,
  title,
  onBack,
  rightSlot,
  scroll = true,
  children,
  contentStyle,
}: ChatSubPageFrameProps) {
  const palette = dark ? chatColors.dark : chatColors.light;
  const font = useSharedTypography();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const layout = getDeviceLayout(width, height);
  const geo = getChatLayoutGeometry(layout, width);
  const horizontalInset = Math.max(geo.inset, insets.left + 12, insets.right + 12);

  const handleBack = onBack ?? (() => router.back());
  const headerTop = Math.max(insets.top + 8, 16);
  const contentTopOffset = headerTop + 54;

  const headerBar = (
    <View
      pointerEvents="box-none"
      style={[
        styles.topBar,
        {
          top: headerTop,
          paddingHorizontal: horizontalInset,
        },
      ]}
    >
      <SpringGlassPressable
        onPress={() => {
          haptic.light();
          handleBack();
        }}
        accessibilityLabel="返回"
      >
        <GlassSurface dark={dark} radius={22} style={styles.circleBtn}>
          <SemanticIcon name="chevronBack" size={20} color={palette.primaryText} />
        </GlassSurface>
      </SpringGlassPressable>
      <View style={styles.rightWrap} pointerEvents="box-none">{rightSlot}</View>
    </View>
  );

  const body = (
    <View
      style={[
        scroll ? styles.scrollInner : styles.inner,
        geo.tablet && { maxWidth: geo.maxSubPageWidth, alignSelf: 'center', width: '100%' },
        { paddingHorizontal: horizontalInset },
        contentStyle,
      ]}
    >
      {title ? (
        <Text style={[chatType.pageTitle, font('700'), styles.title, { color: palette.primaryText }]}>
          {title}
        </Text>
      ) : null}
      {children}
    </View>
  );

  return (
    <View style={[styles.root, { backgroundColor: palette.pageBg }]}>
      <StatusBar style={dark ? 'light' : 'dark'} />
      {scroll ? (
        <ScrollView
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{
            flexGrow: 1,
            paddingTop: contentTopOffset,
            paddingBottom: Math.max(insets.bottom + 28, 36),
          }}
        >
          {body}
        </ScrollView>
      ) : (
        <View
          style={[
            styles.flexBody,
            {
              paddingTop: contentTopOffset,
              paddingBottom: Math.max(insets.bottom + 12, 16),
            },
          ]}
        >
          {body}
        </View>
      )}
      {headerBar}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, position: 'relative' },
  topBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    zIndex: 20,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  circleBtn: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rightWrap: {
    minWidth: 44,
    minHeight: 44,
    alignItems: 'flex-end',
    justifyContent: 'center',
  },
  inner: {
    flex: 1,
  },
  scrollInner: {
    width: '100%',
  },
  flexBody: {
    flex: 1,
  },
  title: {
    marginTop: 6,
    marginBottom: 18,
  },
});
