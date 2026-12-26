import React, { type ComponentRef, type RefObject } from 'react';
import { Animated, Pressable, StyleSheet, Text, View } from 'react-native';
import GlassSurface from '../ui/GlassSurface';
import SemanticIcon from '../ui/SemanticIcon';
import { glassControlColors } from '../ui/glassControls';
import { useSharedTypography } from '../ui/sharedTypography';
import { usePopupPresence } from '../ui/usePopupPresence';

export interface OrdinaryMoreMenu {
  visible: boolean;
  danmakuEnabled: boolean;
  autoNextEnabled: boolean;
  introLabel?: string;
  outroLabel?: string;
  onToggleDanmaku: () => void;
  onToggleAutoNext: () => void;
  onOpenSkipSettings: () => void;
  onOpenDanmakuInput: () => void;
  onDownloadOffline?: () => void;
  onClose: () => void;
}

export interface OrdinaryMorePopoverProps {
  dark: boolean;
  menu: OrdinaryMoreMenu;
  width: number;
  rightInset: number;
  bottomOffset: number;
  blurTarget?: RefObject<ComponentRef<typeof View> | null>;
}

/**
 * 普通播放器「更多」玻璃浮层（Figma `41:437` / `46:632` / `79:643` / `79:743` / `80:1617` / `80:1775`）。
 * 4 行清晰项：弹幕（开关 + 发弹幕）、自动连播、片头跳过、片尾跳过。
 */
export default function OrdinaryMorePopover({
  dark,
  menu,
  width,
  rightInset,
  bottomOffset,
  blurTarget,
}: OrdinaryMorePopoverProps) {
  const presence = usePopupPresence(menu.visible);
  const type = useSharedTypography();
  const palette = dark ? glassControlColors.dark : glassControlColors.light;

  if (!presence.present) return null;

  const dividerColor = dark ? 'rgba(255,255,255,0.12)' : 'rgba(23,23,26,0.08)';
  const pillBg = dark ? 'rgba(255,255,255,0.12)' : 'rgba(0,122,255,0.1)';
  const accentColor = dark ? '#409cff' : '#007aff';

  return (
    <View
      testID="ordinary-more-popover"
      style={StyleSheet.absoluteFill}
      pointerEvents={presence.interactive ? 'auto' : 'none'}
      importantForAccessibility={presence.interactive ? 'auto' : 'no-hide-descendants'}
    >
      <Pressable
        style={StyleSheet.absoluteFill}
        onPress={menu.onClose}
        accessibilityRole="button"
        accessibilityLabel="关闭更多菜单"
      />
      <Animated.View
        style={[
          styles.anchor,
          {
            right: rightInset,
            bottom: bottomOffset,
            width,
            opacity: presence.progress,
            transform: [
              {
                translateY: presence.progress.interpolate({
                  inputRange: [0, 1],
                  outputRange: [12, 0],
                }),
              },
              {
                scale: presence.progress.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0.96, 1],
                }),
              },
            ],
          },
        ]}
      >
        <GlassSurface dark={dark} radius={22} interactive={false} blurTarget={blurTarget} style={styles.card}>
          {/* 1. 弹幕：点击行切换显隐，右侧保留发送弹幕快捷入口 */}
          <View style={[styles.row, { borderBottomColor: dividerColor }]}>
            <Pressable
              onPress={menu.onToggleDanmaku}
              accessibilityRole="switch"
              accessibilityState={{ checked: menu.danmakuEnabled }}
              accessibilityLabel="弹幕开关"
              style={({ pressed }) => [styles.rowMain, pressed && styles.pressed]}
            >
              <Text style={[styles.label, type('500'), { color: palette.primaryText }]}>弹幕</Text>
              <Text style={[styles.value, type('400'), { color: palette.secondaryText }]}>
                {menu.danmakuEnabled ? '开启' : '关闭'}
              </Text>
            </Pressable>
            <Pressable
              onPress={menu.onOpenDanmakuInput}
              accessibilityRole="button"
              accessibilityLabel="发送弹幕"
              style={({ pressed }) => [
                styles.danmakuBtn,
                { backgroundColor: pillBg },
                pressed && styles.pressed,
              ]}
            >
              <Text style={[styles.danmakuBtnText, type('500'), { color: accentColor }]}>发弹幕</Text>
            </Pressable>
          </View>

          {/* 2. 自动连播 */}
          <Pressable
            onPress={menu.onToggleAutoNext}
            accessibilityRole="switch"
            accessibilityState={{ checked: menu.autoNextEnabled }}
            accessibilityLabel="自动连播"
            style={({ pressed }) => [
              styles.row,
              { borderBottomColor: dividerColor },
              pressed && styles.pressed,
            ]}
          >
            <Text style={[styles.label, type('500'), { color: palette.primaryText }]}>自动连播</Text>
            <Text style={[styles.value, type('400'), { color: palette.secondaryText }]}>
              {menu.autoNextEnabled ? '开启' : '关闭'}
            </Text>
          </Pressable>

          {/* 3. 片头跳过 */}
          <Pressable
            onPress={menu.onOpenSkipSettings}
            accessibilityRole="button"
            accessibilityLabel="片头跳过设置"
            style={({ pressed }) => [
              styles.row,
              { borderBottomColor: dividerColor },
              pressed && styles.pressed,
            ]}
          >
            <Text style={[styles.label, type('500'), { color: palette.primaryText }]}>片头跳过</Text>
            <View style={styles.trailing}>
              <Text style={[styles.value, type('400'), { color: palette.secondaryText }]}>
                {menu.introLabel || '设置'}
              </Text>
              <SemanticIcon name="chevronRight" size={11} color={palette.secondaryText} />
            </View>
          </Pressable>

          {/* 4. 片尾跳过 */}
          <Pressable
            onPress={menu.onOpenSkipSettings}
            accessibilityRole="button"
            accessibilityLabel="片尾跳过设置"
            style={({ pressed }) => [
              menu.onDownloadOffline ? [styles.row, { borderBottomColor: dividerColor }] : styles.rowLast,
              pressed && styles.pressed,
            ]}
          >
            <Text style={[styles.label, type('500'), { color: palette.primaryText }]}>片尾跳过</Text>
            <View style={styles.trailing}>
              <Text style={[styles.value, type('400'), { color: palette.secondaryText }]}>
                {menu.outroLabel || '设置'}
              </Text>
              <SemanticIcon name="chevronRight" size={11} color={palette.secondaryText} />
            </View>
          </Pressable>

          {/* 5. 离线下载为 MP4（仅在线片源可见） */}
          {menu.onDownloadOffline && (
            <Pressable
              onPress={menu.onDownloadOffline}
              accessibilityRole="button"
              accessibilityLabel="下载当前视频到本地并转为 MP4"
              style={({ pressed }) => [styles.rowLast, pressed && styles.pressed]}
            >
              <Text style={[styles.label, type('500'), { color: accentColor }]}>下载到本地</Text>
              <View style={styles.trailing}>
                <Text style={[styles.value, type('400'), { color: accentColor }]}>转 MP4</Text>
                <SemanticIcon name="download" size={15} color={accentColor} />
              </View>
            </Pressable>
          )}
        </GlassSurface>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  anchor: {
    position: 'absolute',
    zIndex: 35,
  },
  card: {
    paddingHorizontal: 18,
    paddingVertical: 4,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.16,
    shadowRadius: 24,
    elevation: 10,
  },
  row: {
    height: 54,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rowLast: {
    height: 54,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  rowMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingRight: 10,
    height: '100%',
  },
  label: {
    fontSize: 16,
    lineHeight: 21,
  },
  value: {
    fontSize: 13,
    lineHeight: 18,
  },
  trailing: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  danmakuBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 12,
  },
  danmakuBtnText: {
    fontSize: 12,
    lineHeight: 16,
  },
  pressed: { opacity: 0.65 },
});
