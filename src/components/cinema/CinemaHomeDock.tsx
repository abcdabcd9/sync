import React, { type ComponentRef, type RefObject } from 'react';
import {
  Platform,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import GlassSurface from '../ui/GlassSurface';
import SemanticIcon from '../ui/SemanticIcon';
import SpringGlassPressable from '../ui/SpringGlassPressable';
import { getDeviceLayout } from '../ui/adaptiveLayout';
import type { SemanticIconName } from '../ui/semanticIcons';
import { useSharedTypography } from '../ui/sharedTypography';
import { cinemaHomeColors } from './cinemaHomeDesign';

export interface CinemaHomeDockItem {
  key: string;
  label: string;
  icon: SemanticIconName;
  selected: boolean;
  unread?: number;
  onPress: () => void;
  onOpenSpace?: () => void;
}

export interface CinemaHomeDockProps {
  dark: boolean;
  items: CinemaHomeDockItem[];
  blurTarget?: RefObject<ComponentRef<typeof View> | null>;
  phoneBottom?: number;
}

/**
 * 影院主页导航胶囊 Dock（Figma `12:79` / `21:624` 手机底部浮层 + `28:148` / `28:258` iPad 顶部居中浮层）。
 */
export default function CinemaHomeDock({
  dark,
  items,
  blurTarget,
  phoneBottom,
}: CinemaHomeDockProps) {
  const palette = dark ? cinemaHomeColors.dark : cinemaHomeColors.light;
  const type = useSharedTypography();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const tablet = getDeviceLayout(width, height) !== 'compact';

  if (tablet) {
    const topOffset = Math.max(insets.top + 8, 28);
    return (
      <View
        pointerEvents="box-none"
        style={[styles.tabletHost, { top: topOffset }]}
        testID="cinema-home-dock-tablet"
      >
        <GlassSurface dark={dark} radius={26} interactive={false} blurTarget={blurTarget} style={styles.tabletPill}>
          {items.map((item) => {
            const color = item.selected ? palette.dockSelectedText : palette.dockText;
            const badgeCount = item.unread && item.unread > 0 ? item.unread : 0;
            return (
              <SpringGlassPressable
                key={item.key}
                onPress={item.onPress}
                onLongPress={item.onOpenSpace}
                scaleTo={0.9}
                accessibilityRole="tab"
                accessibilityState={{ selected: item.selected }}
                accessibilityHint={item.onOpenSpace ? '长按打开空间' : undefined}
                contentStyle={[
                  styles.tabletItem,
                  item.selected && { backgroundColor: palette.dockSelectedPill },
                ]}
              >
                <Text style={[styles.tabletLabel, type(item.selected ? '600' : '500'), { color }]}>
                  {item.label}
                </Text>
                {badgeCount > 0 && (
                  <View style={[styles.tabletBadge, { backgroundColor: palette.dockBadge }]}>
                    <Text style={[styles.badgeText, type('700')]}>
                      {badgeCount > 99 ? '99+' : badgeCount}
                    </Text>
                  </View>
                )}
              </SpringGlassPressable>
            );
          })}
        </GlassSurface>
      </View>
    );
  }

  const bottomOffset = phoneBottom ?? Math.max(insets.bottom + 8, Platform.OS === 'ios' ? 28 : 20);
  return (
    <View
      pointerEvents="box-none"
      style={[styles.phoneHost, { bottom: bottomOffset }]}
      testID="cinema-home-dock-phone"
    >
      <GlassSurface dark={dark} radius={32} interactive={false} blurTarget={blurTarget} style={styles.phonePill}>
        {items.map((item) => {
          const color = item.selected ? palette.dockSelectedText : palette.dockText;
          const badgeCount = item.unread && item.unread > 0 ? item.unread : 0;
          return (
            <SpringGlassPressable
              key={item.key}
              onPress={item.onPress}
              onLongPress={item.onOpenSpace}
              scaleTo={0.88}
              accessibilityRole="tab"
              accessibilityState={{ selected: item.selected }}
              accessibilityHint={item.onOpenSpace ? '长按打开空间' : undefined}
              style={styles.phoneItemFlex}
              contentStyle={[
                styles.phoneItem,
                item.selected && { backgroundColor: palette.dockSelectedPill },
              ]}
            >
              <View style={styles.iconBox}>
                <SemanticIcon name={item.icon} size={22} color={color} weight="600" />
                {badgeCount > 0 && (
                  <View style={[styles.phoneBadge, { backgroundColor: palette.dockBadge }]}>
                    <Text style={[styles.badgeText, type('700')]}>
                      {badgeCount > 99 ? '99+' : badgeCount}
                    </Text>
                  </View>
                )}
              </View>
              <Text style={[styles.phoneLabel, type(item.selected ? '600' : '500'), { color }]}>
                {item.label}
              </Text>
            </SpringGlassPressable>
          );
        })}
      </GlassSurface>
    </View>
  );
}

const styles = StyleSheet.create({
  phoneItemFlex: { flex: 1 },
  tabletHost: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
    zIndex: 50,
  },
  tabletPill: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 5,
    gap: 4,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.12,
    shadowRadius: 20,
    elevation: 6,
  },
  tabletItem: {
    position: 'relative',
    minWidth: 68,
    height: 38,
    paddingHorizontal: 16,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabletLabel: {
    fontSize: 15,
    lineHeight: 20,
  },
  tabletBadge: {
    position: 'absolute',
    top: -4,
    right: -2,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  phoneHost: {
    position: 'absolute',
    left: 20,
    right: 20,
    zIndex: 50,
  },
  phonePill: {
    height: 64,
    flexDirection: 'row',
    alignItems: 'center',
    padding: 4,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.14,
    shadowRadius: 24,
    elevation: 8,
  },
  phoneItem: {
    flex: 1,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  iconBox: {
    position: 'relative',
    width: 26,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  phoneLabel: {
    fontSize: 10,
    lineHeight: 13,
  },
  phoneBadge: {
    position: 'absolute',
    top: -4,
    right: -10,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: {
    color: '#ffffff',
    fontSize: 10,
    lineHeight: 12,
  },
});
