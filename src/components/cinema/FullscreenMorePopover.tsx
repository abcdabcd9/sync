import React, { type ComponentRef, type RefObject } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import SemanticIcon from '../ui/SemanticIcon';
import { useSharedTypography } from '../ui/sharedTypography';
import FullscreenPanel from './FullscreenPanel';

export interface FullscreenMorePopoverProps {
  visible: boolean;
  blurTarget?: RefObject<ComponentRef<typeof View> | null>;
  danmakuEnabled: boolean;
  autoNextEnabled: boolean;
  introLabel?: string;
  outroLabel?: string;
  onToggleDanmaku: () => void;
  onToggleAutoNext: () => void;
  onOpenSkipSettings: () => void;
  onDownloadOffline?: () => void;
  onClose: () => void;
}

/**
 * 全屏更多设置浮层（Figma `105:717` / `111:1234`）。
 */
export default function FullscreenMorePopover({
  visible,
  blurTarget,
  danmakuEnabled,
  autoNextEnabled,
  introLabel,
  outroLabel,
  onToggleDanmaku,
  onToggleAutoNext,
  onOpenSkipSettings,
  onDownloadOffline,
  onClose,
}: FullscreenMorePopoverProps) {
  const type = useSharedTypography();

  return (
    <FullscreenPanel
      kind="more"
      visible={visible}
      blurTarget={blurTarget}
      onClose={onClose}
      closeLabel="关闭更多菜单"
      contentStyle={styles.panel}
    >
      <Pressable
        onPress={onToggleDanmaku}
        accessibilityRole="switch"
        accessibilityState={{ checked: danmakuEnabled }}
        accessibilityLabel="弹幕开关"
        style={({ pressed }) => [styles.row, styles.divider, pressed && styles.pressed]}
      >
        <Text style={[styles.label, type('500')]}>弹幕</Text>
        <Text style={[styles.value, type('400')]}>{danmakuEnabled ? '开启' : '关闭'}</Text>
      </Pressable>

      <Pressable
        onPress={onToggleAutoNext}
        accessibilityRole="switch"
        accessibilityState={{ checked: autoNextEnabled }}
        accessibilityLabel="自动连播"
        style={({ pressed }) => [styles.row, styles.divider, pressed && styles.pressed]}
      >
        <Text style={[styles.label, type('500')]}>自动连播</Text>
        <Text style={[styles.value, type('400')]}>{autoNextEnabled ? '开启' : '关闭'}</Text>
      </Pressable>

      <Pressable
        onPress={onOpenSkipSettings}
        accessibilityRole="button"
        accessibilityLabel="片头跳过设置"
        style={({ pressed }) => [styles.row, styles.divider, pressed && styles.pressed]}
      >
        <Text style={[styles.label, type('500')]}>片头跳过</Text>
        <View style={styles.trailing}>
          <Text style={[styles.value, type('400')]}>{introLabel || '设置'}</Text>
          <SemanticIcon name="chevronRight" size={11} color="#d1d1d6" />
        </View>
      </Pressable>

      <Pressable
        onPress={onOpenSkipSettings}
        accessibilityRole="button"
        accessibilityLabel="片尾跳过设置"
        style={({ pressed }) => [styles.row, onDownloadOffline && styles.divider, pressed && styles.pressed]}
      >
        <Text style={[styles.label, type('500')]}>片尾跳过</Text>
        <View style={styles.trailing}>
          <Text style={[styles.value, type('400')]}>{outroLabel || '设置'}</Text>
          <SemanticIcon name="chevronRight" size={11} color="#d1d1d6" />
        </View>
      </Pressable>

      {onDownloadOffline && (
        <Pressable
          onPress={onDownloadOffline}
          accessibilityRole="button"
          accessibilityLabel="下载当前视频到本地并转为 MP4"
          style={({ pressed }) => [styles.row, pressed && styles.pressed]}
        >
          <Text style={[styles.label, type('500'), { color: '#409cff' }]}>下载到本地</Text>
          <View style={styles.trailing}>
            <Text style={[styles.value, type('400'), { color: '#409cff' }]}>转 MP4</Text>
            <SemanticIcon name="download" size={14} color="#409cff" />
          </View>
        </Pressable>
      )}
    </FullscreenPanel>
  );
}

const styles = StyleSheet.create({
  panel: {
    paddingHorizontal: 16,
    paddingVertical: 4,
    justifyContent: 'space-between',
  },
  row: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  divider: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(255,255,255,0.14)',
  },
  label: {
    color: '#f5f5f7',
    fontSize: 15,
    lineHeight: 20,
  },
  value: {
    color: '#d1d1d6',
    fontSize: 13,
    lineHeight: 18,
  },
  trailing: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  pressed: { opacity: 0.68 },
});
