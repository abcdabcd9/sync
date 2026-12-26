import React, { useEffect, useRef, useState, type ComponentRef, type RefObject } from 'react';
import {
  Animated,
  PanResponder,
  Platform,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  type PanResponderGestureState,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { haptic } from '../../constants/haptics';
import GlassSurface, { useReduceMotionPreference } from '../ui/GlassSurface';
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
}

export interface CinemaHomeDockProps {
  dark: boolean;
  items: CinemaHomeDockItem[];
  blurTarget?: RefObject<ComponentRef<typeof View> | null>;
  phoneBottom?: number;
  /** 外部横向分页实时进度（0..N-1），使 Dock 高亮胶囊与页面滑动 1:1 同屏同步 */
  pagerProgress?: Animated.Value;
}

interface DockScrubBridge {
  shouldCapture: (evt: GestureResponderEvent, gestureState: PanResponderGestureState) => boolean;
  onGrant: (evt: GestureResponderEvent, gestureState: PanResponderGestureState) => void;
  onMove: (evt: GestureResponderEvent, gestureState: PanResponderGestureState) => void;
  onRelease: (evt: GestureResponderEvent, gestureState: PanResponderGestureState) => void;
  onTerminate: () => void;
}

function updateDockScrubBridge(bridge: DockScrubBridge, next: DockScrubBridge) {
  bridge.shouldCapture = next.shouldCapture;
  bridge.onGrant = next.onGrant;
  bridge.onMove = next.onMove;
  bridge.onRelease = next.onRelease;
  bridge.onTerminate = next.onTerminate;
}

function createDockScrubResponder(bridge: DockScrubBridge) {
  return PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponderCapture: (evt, gs) => bridge.shouldCapture(evt, gs),
    onMoveShouldSetPanResponder: (evt, gs) => bridge.shouldCapture(evt, gs),
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: (evt, gs) => bridge.onGrant(evt, gs),
    onPanResponderMove: (evt, gs) => bridge.onMove(evt, gs),
    onPanResponderRelease: (evt, gs) => bridge.onRelease(evt, gs),
    onPanResponderTerminate: () => bridge.onTerminate(),
  });
}

function clampWithRubberBand(value: number, min: number, max: number): number {
  if (value < min) return min + (value - min) * 0.22;
  if (value > max) return max + (value - max) * 0.22;
  return value;
}

/**
 * 影院主页导航胶囊 Dock（Figma `12:79` / `21:624` 手机底部浮层 + `28:148` / `28:258` iPad 顶部居中浮层）。
 * - 选中态使用原生线程高刚度弹簧滑动胶囊（120fps 跟手切换），消除硬闪与滞涩感；
 * - 点击无压暗迟滞，配合常驻保活 Tab 实现微信级瞬时切换。
 */
export default function CinemaHomeDock({
  dark,
  items,
  blurTarget,
  phoneBottom,
  pagerProgress,
}: CinemaHomeDockProps) {
  const palette = dark ? cinemaHomeColors.dark : cinemaHomeColors.light;
  const type = useSharedTypography();
  const insets = useSafeAreaInsets();
  const reduceMotion = useReduceMotionPreference();
  const { width, height } = useWindowDimensions();
  const tablet = getDeviceLayout(width, height) !== 'compact';

  const selectedIndex = Math.max(
    0,
    items.findIndex((it) => it.selected),
  );
  const [phoneInnerWidth, setPhoneInnerWidth] = useState(0);
  const [tabletSlotLayouts, setTabletSlotLayouts] = useState<
    Record<number, { x: number; width: number }>
  >({});

  const [phonePillX] = useState(() => new Animated.Value(0));
  const [tabletPillX] = useState(() => new Animated.Value(0));
  const [tabletPillW] = useState(() => new Animated.Value(0));
  const hasSnappedPhoneRef = useRef(false);
  const hasSnappedTabletRef = useRef(false);

  // Dock 内部左右滑动（scrub）状态：滑动时高亮胶囊实时跟手，跨格触感反馈，松手切换 Tab
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const hoverIndexRef = useRef<number | null>(null);
  const [pagerHighlightIndex, setPagerHighlightIndex] = useState<number | null>(null);
  const isScrubbingRef = useRef(false);
  const dragOriginXRef = useRef(0);
  const activeDisplayIndex = hoverIndex ?? pagerHighlightIndex ?? selectedIndex;

  const [phoneScrubBridge] = useState<DockScrubBridge>(() => ({
    shouldCapture: () => false,
    onGrant: () => {},
    onMove: () => {},
    onRelease: () => {},
    onTerminate: () => {},
  }));
  const [tabletScrubBridge] = useState<DockScrubBridge>(() => ({
    shouldCapture: () => false,
    onGrant: () => {},
    onMove: () => {},
    onRelease: () => {},
    onTerminate: () => {},
  }));
  const [phonePanResponder] = useState(() => createDockScrubResponder(phoneScrubBridge));
  const [tabletPanResponder] = useState(() => createDockScrubResponder(tabletScrubBridge));

  const phoneSlotWidth =
    !tablet && phoneInnerWidth > 0 && items.length > 0 ? phoneInnerWidth / items.length : 0;

  // 页面横滑与 Dock 栏胶囊 1:1 实时同屏同步（不干扰 Dock 内部滑动手势）
  useEffect(() => {
    if (!pagerProgress) return;
    const subId = pagerProgress.addListener(({ value }) => {
      if (isScrubbingRef.current || items.length === 0) return;
      const clamped = Math.max(0, Math.min(items.length - 1, value));
      const nearest = Math.round(clamped);
      setPagerHighlightIndex((prev) => (prev === nearest ? prev : nearest));

      if (!tablet && phoneSlotWidth > 0) {
        phonePillX.setValue(clamped * phoneSlotWidth);
      } else if (tablet) {
        const floorIdx = Math.floor(clamped);
        const ceilIdx = Math.min(items.length - 1, floorIdx + 1);
        const frac = clamped - floorIdx;
        const a = tabletSlotLayouts[floorIdx];
        const b = tabletSlotLayouts[ceilIdx];
        if (a && b) {
          tabletPillX.setValue(a.x + (b.x - a.x) * frac);
          tabletPillW.setValue(a.width + (b.width - a.width) * frac);
        }
      }
    });
    return () => {
      pagerProgress.removeListener(subId);
    };
  }, [pagerProgress, tablet, phoneSlotWidth, items.length, phonePillX, tabletPillX, tabletPillW, tabletSlotLayouts]);

  useEffect(() => {
    if (tablet || phoneSlotWidth <= 0 || isScrubbingRef.current) return;
    const targetX = selectedIndex * phoneSlotWidth;
    if (!hasSnappedPhoneRef.current || reduceMotion) {
      hasSnappedPhoneRef.current = true;
      phonePillX.setValue(targetX);
      return;
    }
    Animated.spring(phonePillX, {
      toValue: targetX,
      damping: 19,
      stiffness: 290,
      mass: 0.78,
      useNativeDriver: true,
    }).start();
  }, [tablet, phoneSlotWidth, selectedIndex, reduceMotion, phonePillX]);

  const activeTabletSlot = tablet ? tabletSlotLayouts[selectedIndex] : undefined;
  useEffect(() => {
    if (!tablet || !activeTabletSlot || isScrubbingRef.current) return;
    if (!hasSnappedTabletRef.current || reduceMotion) {
      hasSnappedTabletRef.current = true;
      tabletPillX.setValue(activeTabletSlot.x);
      tabletPillW.setValue(activeTabletSlot.width);
      return;
    }
    Animated.parallel([
      Animated.spring(tabletPillX, {
        toValue: activeTabletSlot.x,
        damping: 19,
        stiffness: 290,
        mass: 0.78,
        useNativeDriver: false,
      }),
      Animated.spring(tabletPillW, {
        toValue: activeTabletSlot.width,
        damping: 19,
        stiffness: 290,
        mass: 0.78,
        useNativeDriver: false,
      }),
    ]).start();
  }, [tablet, activeTabletSlot, reduceMotion, tabletPillX, tabletPillW]);

  useEffect(() => {
    const snapPhoneTo = (idx: number) => {
      const targetX = idx * phoneSlotWidth;
      if (reduceMotion) {
        phonePillX.setValue(targetX);
        return;
      }
      Animated.spring(phonePillX, {
        toValue: targetX,
        damping: 19,
        stiffness: 290,
        mass: 0.78,
        useNativeDriver: true,
      }).start();
    };

    updateDockScrubBridge(phoneScrubBridge, {
      shouldCapture: (_evt, gs) =>
        !tablet &&
        phoneSlotWidth > 0 &&
        items.length > 1 &&
        Math.abs(gs.dx) > 8 &&
        Math.abs(gs.dx) > Math.abs(gs.dy) * 1.2,
      onGrant: () => {
        isScrubbingRef.current = true;
        dragOriginXRef.current = selectedIndex * phoneSlotWidth;
        hoverIndexRef.current = selectedIndex;
        setHoverIndex(selectedIndex);
        phonePillX.stopAnimation();
      },
      onMove: (_evt, gs) => {
        if (phoneSlotWidth <= 0 || items.length === 0) return;
        const maxX = (items.length - 1) * phoneSlotWidth;
        const nextX = clampWithRubberBand(dragOriginXRef.current + gs.dx, 0, maxX);
        phonePillX.setValue(nextX);
        const rawIdx = Math.round(nextX / phoneSlotWidth);
        const clampedIdx = Math.max(0, Math.min(items.length - 1, rawIdx));
        if (clampedIdx !== hoverIndexRef.current) {
          hoverIndexRef.current = clampedIdx;
          setHoverIndex(clampedIdx);
          haptic.selection();
        }
      },
      onRelease: () => {
        const finalIdx = hoverIndexRef.current ?? selectedIndex;
        isScrubbingRef.current = false;
        hoverIndexRef.current = null;
        setHoverIndex(null);
        snapPhoneTo(finalIdx);
        if (finalIdx !== selectedIndex && items[finalIdx]) {
          items[finalIdx]!.onPress();
        }
      },
      onTerminate: () => {
        isScrubbingRef.current = false;
        hoverIndexRef.current = null;
        setHoverIndex(null);
        snapPhoneTo(selectedIndex);
      },
    });
  });

  useEffect(() => {
    const snapTabletTo = (idx: number) => {
      const slot = tabletSlotLayouts[idx];
      if (!slot) return;
      if (reduceMotion) {
        tabletPillX.setValue(slot.x);
        tabletPillW.setValue(slot.width);
        return;
      }
      Animated.parallel([
        Animated.spring(tabletPillX, {
          toValue: slot.x,
          damping: 19,
          stiffness: 290,
          mass: 0.78,
          useNativeDriver: false,
        }),
        Animated.spring(tabletPillW, {
          toValue: slot.width,
          damping: 19,
          stiffness: 290,
          mass: 0.78,
          useNativeDriver: false,
        }),
      ]).start();
    };

    const resolveTabletIndex = (centerX: number) => {
      let bestIdx = selectedIndex;
      let bestDist = Number.POSITIVE_INFINITY;
      for (let i = 0; i < items.length; i += 1) {
        const slot = tabletSlotLayouts[i];
        if (!slot) continue;
        const dist = Math.abs(slot.x + slot.width / 2 - centerX);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = i;
        }
      }
      return bestIdx;
    };

    updateDockScrubBridge(tabletScrubBridge, {
      shouldCapture: (_evt, gs) =>
        tablet &&
        Boolean(tabletSlotLayouts[selectedIndex]) &&
        items.length > 1 &&
        Math.abs(gs.dx) > 8 &&
        Math.abs(gs.dx) > Math.abs(gs.dy) * 1.2,
      onGrant: () => {
        const cur = tabletSlotLayouts[selectedIndex];
        if (!cur) return;
        isScrubbingRef.current = true;
        dragOriginXRef.current = cur.x;
        hoverIndexRef.current = selectedIndex;
        setHoverIndex(selectedIndex);
        tabletPillX.stopAnimation();
        tabletPillW.stopAnimation();
      },
      onMove: (_evt, gs) => {
        const first = tabletSlotLayouts[0];
        const last = tabletSlotLayouts[items.length - 1];
        const start = tabletSlotLayouts[selectedIndex];
        if (!first || !last || !start) return;
        const maxX = Math.max(first.x, last.x + last.width - start.width);
        const nextX = clampWithRubberBand(dragOriginXRef.current + gs.dx, first.x, maxX);
        const nextIdx = resolveTabletIndex(nextX + start.width / 2);
        const hoverSlot = tabletSlotLayouts[nextIdx];
        tabletPillX.setValue(nextX);
        if (hoverSlot) tabletPillW.setValue(hoverSlot.width);
        if (nextIdx !== hoverIndexRef.current) {
          hoverIndexRef.current = nextIdx;
          setHoverIndex(nextIdx);
          haptic.selection();
        }
      },
      onRelease: () => {
        const finalIdx = hoverIndexRef.current ?? selectedIndex;
        isScrubbingRef.current = false;
        hoverIndexRef.current = null;
        setHoverIndex(null);
        snapTabletTo(finalIdx);
        if (finalIdx !== selectedIndex && items[finalIdx]) {
          items[finalIdx]!.onPress();
        }
      },
      onTerminate: () => {
        isScrubbingRef.current = false;
        hoverIndexRef.current = null;
        setHoverIndex(null);
        snapTabletTo(selectedIndex);
      },
    });
  });

  const handlePhonePillLayout = (e: LayoutChangeEvent) => {
    // phoneInnerRow 本身已在 phonePill(padding: 4) 内侧，直接取完整内宽避免胶囊偏窄错位
    const inner = Math.max(0, e.nativeEvent.layout.width);
    if (Math.abs(inner - phoneInnerWidth) > 0.5) {
      setPhoneInnerWidth(inner);
    }
  };

  if (tablet) {
    const topOffset = Math.max(insets.top + 8, 28);
    return (
      <View
        pointerEvents="box-none"
        style={[styles.tabletHost, { top: topOffset }]}
        testID="cinema-home-dock-tablet"
      >
        <GlassSurface
          dark={dark}
          radius={26}
          interactive={false}
          blurTarget={blurTarget}
          style={styles.tabletPill}
        >
          <View style={styles.tabletInnerRow} {...tabletPanResponder.panHandlers}>
            {activeTabletSlot ? (
              <Animated.View
                pointerEvents="none"
                style={[
                  styles.tabletSlidingPill,
                  {
                    backgroundColor: palette.dockSelectedPill,
                    left: tabletPillX,
                    width: tabletPillW,
                  },
                ]}
              />
            ) : null}
            {items.map((item, idx) => {
              const isHighlighted = idx === activeDisplayIndex;
              const color = isHighlighted ? palette.dockSelectedText : palette.dockText;
              const badgeCount = item.unread && item.unread > 0 ? item.unread : 0;
              return (
                <View
                  key={item.key}
                  onLayout={(e) => {
                    const { x, width: slotW } = e.nativeEvent.layout;
                    setTabletSlotLayouts((prev) => {
                      const cur = prev[idx];
                      if (cur && Math.abs(cur.x - x) < 0.5 && Math.abs(cur.width - slotW) < 0.5) {
                        return prev;
                      }
                      return { ...prev, [idx]: { x, width: slotW } };
                    });
                  }}
                >
                  <SpringGlassPressable
                    onPress={item.onPress}
                    scaleTo={0.93}
                    activeOpacity={1}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: item.selected }}
                    contentStyle={[
                      styles.tabletItem,
                      !activeTabletSlot && isHighlighted && { backgroundColor: palette.dockSelectedPill },
                    ]}
                  >
                    <Text style={[styles.tabletLabel, type(isHighlighted ? '600' : '500'), { color }]}>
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
                </View>
              );
            })}
          </View>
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
      <GlassSurface
        dark={dark}
        radius={32}
        interactive={false}
        blurTarget={blurTarget}
        style={styles.phonePill}
      >
        <View
          style={styles.phoneInnerRow}
          onLayout={handlePhonePillLayout}
          {...phonePanResponder.panHandlers}
        >
          {phoneSlotWidth > 0 ? (
            <Animated.View
              pointerEvents="none"
              style={[
                styles.phoneSlidingPill,
                {
                  width: phoneSlotWidth,
                  backgroundColor: palette.dockSelectedPill,
                  transform: [{ translateX: phonePillX }],
                },
              ]}
            />
          ) : null}
          {items.map((item, idx) => {
            const isHighlighted = idx === activeDisplayIndex;
            const color = isHighlighted ? palette.dockSelectedText : palette.dockText;
            const badgeCount = item.unread && item.unread > 0 ? item.unread : 0;
            return (
              <SpringGlassPressable
                key={item.key}
                onPress={item.onPress}
                scaleTo={0.88}
                activeOpacity={1}
                accessibilityRole="tab"
                accessibilityState={{ selected: item.selected }}
                style={styles.phoneItemFlex}
                contentStyle={[
                  styles.phoneItem,
                  phoneSlotWidth <= 0 && isHighlighted && { backgroundColor: palette.dockSelectedPill },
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
                <Text style={[styles.phoneLabel, type(isHighlighted ? '600' : '500'), { color }]}>
                  {item.label}
                </Text>
              </SpringGlassPressable>
            );
          })}
        </View>
      </GlassSurface>
    </View>
  );
}

const styles = StyleSheet.create({
  phoneItemFlex: {
    flex: 1,
    height: 56,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabletHost: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
    zIndex: 50,
  },
  tabletPill: {
    position: 'relative',
    padding: 5,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.12,
    shadowRadius: 20,
    elevation: 6,
  },
  tabletInnerRow: {
    position: 'relative',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  tabletSlidingPill: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    borderRadius: 19,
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
    padding: 4,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.14,
    shadowRadius: 24,
    elevation: 8,
  },
  phoneInnerRow: {
    width: '100%',
    height: 56,
    position: 'relative',
    flexDirection: 'row',
    alignItems: 'center',
  },
  phoneSlidingPill: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    borderRadius: 28,
  },
  phoneItem: {
    width: '100%',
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
