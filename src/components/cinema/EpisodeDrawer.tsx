import React, { type ComponentRef, type RefObject } from 'react';
import {
  Animated,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import EpisodeChip from '../ui/EpisodeChip';
import GlassSurface from '../ui/GlassSurface';
import SemanticIcon from '../ui/SemanticIcon';
import { getDeviceLayout } from '../ui/adaptiveLayout';
import { glassControlColors } from '../ui/glassControls';
import { useSharedTypography } from '../ui/sharedTypography';
import { usePopupPresence } from '../ui/usePopupPresence';
import {
  getOrdinaryLayoutGeometry,
  ordinaryDarkChipSelection,
  ordinarySurfaceColors,
} from './cinemaOrdinaryDesign';

export interface EpisodeDrawerItem {
  id: string;
  label: string;
}

export interface EpisodeDrawerProps {
  visible: boolean;
  dark: boolean;
  mediaTitle: string;
  currentEpisodeLabel: string;
  episodes: EpisodeDrawerItem[];
  currentIndex: number;
  bottomOffset: number;
  rightInset: number;
  availableWidth: number;
  blurTarget?: RefObject<ComponentRef<typeof View> | null>;
  onSelect: (index: number) => void;
  onClose: () => void;
}

/**
 * 提取干净的纯数字集数编号（如 `第8集` → `08`），用于选集胶囊展示。
 */
export function formatEpisodeChipLabel(label: string | undefined, index: number): string {
  const raw = (label ?? '').trim();
  const match = raw.match(/\d+/);
  if (match) {
    const num = Number.parseInt(match[0], 10);
    if (Number.isFinite(num) && num >= 0 && num < 100) {
      return String(num).padStart(2, '0');
    }
    return match[0];
  }
  return raw || String(index + 1).padStart(2, '0');
}

/**
 * 普通播放器「全部选集」弹出面板（Figma `44:471` / `46:708` / `74:567` / `74:701` / `80:1061` / `80:1258`）。
 */
export default function EpisodeDrawer({
  visible,
  dark,
  mediaTitle,
  currentEpisodeLabel,
  episodes,
  currentIndex,
  bottomOffset,
  rightInset,
  availableWidth,
  blurTarget,
  onSelect,
  onClose,
}: EpisodeDrawerProps) {
  const presence = usePopupPresence(visible);
  const type = useSharedTypography();
  const palette = dark ? glassControlColors.dark : glassControlColors.light;
  const surface = dark ? ordinarySurfaceColors.dark : ordinarySurfaceColors.light;
  const { width: winWidth, height: winHeight } = useWindowDimensions();
  const geo = getOrdinaryLayoutGeometry(getDeviceLayout(winWidth, winHeight));

  if (!presence.present) return null;

  const sheetWidth = Math.min(geo.sheet.width ?? availableWidth, availableWidth);
  const sheetHeight = Math.min(geo.sheet.height, Math.max(240, winHeight - bottomOffset - 80));
  const columns = geo.sheet.columns;
  const horizontalPadding = 18;
  const chipGap = 10;
  const innerWidth = Math.max(120, sheetWidth - horizontalPadding * 2);
  const chipWidth = Math.floor((innerWidth - chipGap * (columns - 1)) / columns);
  const chipHeight = 42;
  const selectionColors = dark
    ? { background: ordinaryDarkChipSelection.surface, text: ordinaryDarkChipSelection.text }
    : undefined;
  const accentColor = dark ? '#409cff' : '#007aff';

  return (
    <View
      testID="ordinary-episodes-drawer"
      style={StyleSheet.absoluteFill}
      pointerEvents={presence.interactive ? 'auto' : 'none'}
      importantForAccessibility={presence.interactive ? 'auto' : 'no-hide-descendants'}
    >
      <Pressable
        style={[styles.backdrop, { backgroundColor: dark ? 'rgba(0,0,0,0.45)' : 'rgba(0,0,0,0.16)' }]}
        onPress={onClose}
        accessibilityRole="button"
        accessibilityLabel="关闭全部选集"
      />
      <Animated.View
        style={[
          styles.anchor,
          {
            right: rightInset,
            bottom: bottomOffset,
            width: sheetWidth,
            height: sheetHeight,
            opacity: presence.progress,
            transform: [
              {
                translateY: presence.progress.interpolate({
                  inputRange: [0, 1],
                  outputRange: [28, 0],
                }),
              },
            ],
          },
        ]}
      >
        <GlassSurface
          dark={dark}
          radius={geo.sheet.radius}
          interactive={false}
          blurTarget={blurTarget}
          style={[styles.sheet, { backgroundColor: surface.sheetBg }]}
        >
          <View style={styles.grabberWrap}>
            <View style={[styles.grabber, { backgroundColor: surface.grabber }]} />
          </View>

          <View style={styles.headerRow}>
            <Text style={[styles.title, type('700'), { color: palette.primaryText }]}>全部选集</Text>
            <Pressable
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel="关闭"
              style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}
            >
              <Text style={[styles.closeText, type('500'), { color: accentColor }]}>关闭</Text>
            </Pressable>
          </View>

          <View style={[styles.subRow, { borderBottomColor: surface.divider }]}>
            <Text
              numberOfLines={1}
              style={[styles.subtitle, type('400'), { color: palette.secondaryText }]}
            >
              {mediaTitle}
            </Text>
            <Text
              numberOfLines={1}
              style={[styles.subtitle, type('400'), { color: palette.secondaryText }]}
            >
              当前{currentEpisodeLabel}
            </Text>
          </View>

          {episodes.length === 0 ? (
            <View style={styles.emptyBox}>
              <SemanticIcon name="hourglass" size={24} color={palette.secondaryText} />
              <Text style={[styles.emptyText, type('400'), { color: palette.secondaryText }]}>
                正在获取选集…
              </Text>
            </View>
          ) : (
            <ScrollView
              showsVerticalScrollIndicator={false}
              contentContainerStyle={[styles.grid, { gap: chipGap }]}
            >
              {episodes.map((ep, index) => (
                <EpisodeChip
                  key={`${ep.id}-${index}`}
                  label={formatEpisodeChipLabel(ep.label, index)}
                  accessibilityLabel={ep.label || `第 ${index + 1} 集`}
                  dark={dark}
                  selected={index === currentIndex}
                  selectionColors={selectionColors}
                  size={{ width: chipWidth, height: chipHeight }}
                  onPress={() => {
                    onSelect(index);
                    onClose();
                  }}
                />
              ))}
            </ScrollView>
          )}

          <View style={styles.footer}>
            <Text style={[styles.footerText, type('400'), { color: palette.secondaryText }]}>
              共 {episodes.length} 集
            </Text>
          </View>
        </GlassSurface>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    ...StyleSheet.absoluteFill,
  },
  anchor: {
    position: 'absolute',
    zIndex: 40,
  },
  sheet: {
    flex: 1,
    paddingHorizontal: 18,
    paddingBottom: 14,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 14 },
    shadowOpacity: 0.18,
    shadowRadius: 28,
    elevation: 12,
  },
  grabberWrap: {
    alignItems: 'center',
    paddingTop: 10,
    paddingBottom: 6,
  },
  grabber: {
    width: 36,
    height: 4,
    borderRadius: 2,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 4,
  },
  title: {
    fontSize: 20,
    lineHeight: 26,
  },
  closeBtn: {
    paddingVertical: 4,
    paddingHorizontal: 6,
  },
  closeText: {
    fontSize: 15,
    lineHeight: 20,
  },
  subRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingTop: 6,
    paddingBottom: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  subtitle: {
    fontSize: 13,
    lineHeight: 18,
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    paddingTop: 14,
    paddingBottom: 8,
  },
  emptyBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  emptyText: {
    fontSize: 14,
    lineHeight: 19,
  },
  footer: {
    paddingTop: 8,
  },
  footerText: {
    fontSize: 12,
    lineHeight: 16,
  },
  pressed: Platform.OS === 'ios' ? { opacity: 0.65 } : {},
});
