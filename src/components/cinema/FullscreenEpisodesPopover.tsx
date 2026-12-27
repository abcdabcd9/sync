import React, { type ComponentRef, type RefObject } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import type { EpisodeItem } from '../../types/cinema';
import SemanticIcon from '../ui/SemanticIcon';
import { useSharedTypography } from '../ui/sharedTypography';
import { formatEpisodeChipLabel } from './EpisodeDrawer';
import { fullscreenPanelRect } from './cinemaFullscreenDesign';
import FullscreenPanel from './FullscreenPanel';

export interface FullscreenEpisodesPopoverProps {
  visible: boolean;
  episodes: EpisodeItem[];
  currentIndex: number;
  mediaTitle: string;
  blurTarget?: RefObject<ComponentRef<typeof View> | null>;
  onSelect: (index: number) => void;
  onClose: () => void;
}

/**
 * 全屏全部选集浮层（Figma `105:593` / `111:1119`：4 列玻璃胶囊网格 + 底部总集数）。
 */
export default function FullscreenEpisodesPopover({
  visible,
  episodes,
  currentIndex,
  mediaTitle,
  blurTarget,
  onSelect,
  onClose,
}: FullscreenEpisodesPopoverProps) {
  const type = useSharedTypography();
  const { width: winWidth, height: winHeight } = useWindowDimensions();
  const panelWidth = fullscreenPanelRect('episodes', winWidth, winHeight).width;
  // 严格按面板可用宽度精确计算 4 列像素宽度（扣除左右 18px 内边距与 1px 描边），
  // 杜绝百分比宽度 + gap 溢出 1px 导致被迫折行成 3 列
  const COLUMNS = 4;
  const GAP = 8;
  const chipWidth = Math.max(48, Math.floor((panelWidth - 36 - 2 - GAP * (COLUMNS - 1)) / COLUMNS));
  const currentLabel =
    currentIndex >= 0 && episodes[currentIndex]?.label
      ? episodes[currentIndex]!.label
      : `第${Math.max(1, currentIndex + 1)}集`;

  return (
    <FullscreenPanel
      kind="episodes"
      visible={visible}
      blurTarget={blurTarget}
      onClose={onClose}
      closeLabel="关闭全部选集"
      contentStyle={styles.panel}
    >
      <View style={styles.header}>
        <Text style={[styles.title, type('700')]}>全部选集</Text>
        <Pressable
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="关闭"
          style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}
        >
          <Text style={[styles.closeText, type('500')]}>关闭</Text>
        </Pressable>
      </View>

      <View style={styles.subRow}>
        <Text numberOfLines={1} style={[styles.subtitle, type('400')]}>
          {mediaTitle}
        </Text>
        <Text numberOfLines={1} style={[styles.subtitle, type('400')]}>
          当前{currentLabel}
        </Text>
      </View>

      {episodes.length === 0 ? (
        <View style={styles.emptyBox}>
          <SemanticIcon name="hourglass" size={22} color="#c7c7cc" />
          <Text style={[styles.emptyText, type('400')]}>正在获取选集…</Text>
        </View>
      ) : (
        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.grid}>
          {episodes.map((ep, index) => {
            const active = index === currentIndex;
            return (
              <Pressable
                key={`${ep.episodeId ?? index}-${index}`}
                onPress={() => {
                  onSelect(index);
                  onClose();
                }}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                accessibilityLabel={ep.label || `第 ${index + 1} 集`}
                style={({ pressed }) => [
                  styles.chip,
                  { width: chipWidth },
                  active && styles.chipActive,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={[styles.chipText, type('500')]}>
                  {formatEpisodeChipLabel(ep.label, index)}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      )}

      <Text style={[styles.footer, type('400')]}>共 {episodes.length} 集</Text>
    </FullscreenPanel>
  );
}

const styles = StyleSheet.create({
  panel: {
    paddingHorizontal: 18,
    paddingVertical: 16,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: {
    color: '#f5f5f7',
    fontSize: 18,
    lineHeight: 24,
  },
  closeBtn: {
    paddingVertical: 2,
    paddingHorizontal: 4,
  },
  closeText: {
    color: '#d1d1d6',
    fontSize: 14,
    lineHeight: 19,
  },
  subRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingTop: 6,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(255,255,255,0.14)',
  },
  subtitle: {
    color: '#c7c7cc',
    fontSize: 12,
    lineHeight: 16,
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    paddingVertical: 14,
  },
  chip: {
    height: 36,
    borderRadius: 12,
    backgroundColor: 'rgba(255,255,255,0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipActive: {
    backgroundColor: 'rgba(255,255,255,0.34)',
  },
  chipText: {
    color: '#f5f5f7',
    fontSize: 14,
    lineHeight: 18,
  },
  emptyBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  emptyText: {
    color: '#c7c7cc',
    fontSize: 13,
    lineHeight: 18,
  },
  footer: {
    color: '#c7c7cc',
    fontSize: 12,
    lineHeight: 16,
    paddingTop: 4,
  },
  pressed: Platform.OS === 'ios' ? { opacity: 0.7 } : {},
});
