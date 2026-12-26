// --- START OF FILE src/app/(tabs)/_layout.tsx ---
import React, {
  type ComponentProps,
  type ComponentRef,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Animated,
  Platform,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { useTabsWithTriggers } from 'expo-router/ui';
import { StatusBar } from 'expo-status-bar';
import CustomTabBar from '../../components/CustomTabBar';
import { CinemaHomeBlurContext } from '../../components/cinema/CinemaHomeBlurContext';
import { haptic } from '../../constants/haptics';
import { useAppTheme } from '../../context/ThemeContext';

const PRIMARY_TABS = [
  { name: 'index', title: '首页', href: '/' },
  { name: 'cinema-home', title: '影院', href: '/cinema-home' },
  { name: 'chat', title: '聊天', href: '/chat' },
  { name: 'profile', title: '我的', href: '/profile' },
] as const;

const ALL_TRIGGERS = PRIMARY_TABS.map((t) => ({
  type: 'internal' as const,
  name: t.name,
  href: t.href,
}));

const TAB_TITLE_MAP: Record<string, string> = {
  index: '首页',
  'cinema-home': '影院',
  chat: '聊天',
  profile: '我的',
};

type CustomTabBarProps = ComponentProps<typeof CustomTabBar>;

/**
 * 微信级无缝左右翻页主 Tab 容器（零新增依赖）：
 * - 基于 Expo Router 官方 `useTabsWithTriggers`，4 个主页面只挂载唯一 1 份真实实例；
 * - 原生 `ScrollView horizontal pagingEnabled`：滑到一半可直接同时看到当前页与相邻页；
 * - `directionalLockEnabled` + `nestedScrollEnabled`：每页内垂直 ScrollView / FlatList 独立丝滑滚动；
 * - Dock 栏悬浮固定不动，保留 Dock 内滑动与点击秒切（互不干扰）。
 */
export default function TabsLayout() {
  const blurTarget = useRef<ComponentRef<typeof View> | null>(null);
  const pagerRef = useRef<ComponentRef<typeof ScrollView> | null>(null);
  const isUserSwipingRef = useRef(false);
  const lastSyncedIdxRef = useRef(0);
  const [pagerProgress] = useState(() => new Animated.Value(0));
  const { isDark } = useAppTheme();
  const { width: winWidth } = useWindowDimensions();

  const { state, descriptors, navigation, NavigationContent } = useTabsWithTriggers({
    triggers: ALL_TRIGGERS,
    backBehavior: 'initialRoute',
  });

  const currentRouteName = state.routes[state.index]?.name ?? 'index';
  const activePrimaryIdx = useMemo(() => {
    const idx = PRIMARY_TABS.findIndex((t) => t.name === currentRouteName);
    return idx >= 0 ? idx : 0;
  }, [currentRouteName]);

  // 路由从外部变更或屏幕旋转/分屏宽度变化时，精准对齐原生分页位置与 Dock 进度
  useEffect(() => {
    if (winWidth <= 0) return;
    if (isUserSwipingRef.current && lastSyncedIdxRef.current === activePrimaryIdx) return;
    lastSyncedIdxRef.current = activePrimaryIdx;
    pagerProgress.setValue(activePrimaryIdx);
    pagerRef.current?.scrollTo({
      x: activePrimaryIdx * winWidth,
      animated: false,
    });
  }, [activePrimaryIdx, winWidth, pagerProgress]);

  const handleScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (winWidth <= 0 || !isUserSwipingRef.current) return;
      const raw = e.nativeEvent.contentOffset.x / winWidth;
      const clamped = Math.max(0, Math.min(PRIMARY_TABS.length - 1, raw));
      pagerProgress.setValue(clamped);
    },
    [winWidth, pagerProgress],
  );

  const commitPageIndex = useCallback(
    (rawOffsetX: number) => {
      if (winWidth <= 0) return;
      const idx = Math.max(0, Math.min(PRIMARY_TABS.length - 1, Math.round(rawOffsetX / winWidth)));
      pagerProgress.setValue(idx);
      if (idx !== activePrimaryIdx) {
        const target = PRIMARY_TABS[idx];
        if (target) {
          lastSyncedIdxRef.current = idx;
          haptic.selection();
          navigation.navigate(target.name);
        }
      }
    },
    [winWidth, activePrimaryIdx, navigation, pagerProgress],
  );

  const handleScrollBeginDrag = useCallback(() => {
    isUserSwipingRef.current = true;
  }, []);

  const handleMomentumScrollEnd = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      isUserSwipingRef.current = false;
      commitPageIndex(e.nativeEvent.contentOffset.x);
    },
    [commitPageIndex],
  );

  const handleScrollEndDrag = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      // Android/Web 在零惯性轻放手时可能不触发 momentumScrollEnd，兜底同步当前页
      const vx = e.nativeEvent.velocity?.x ?? 0;
      if (Math.abs(vx) < 0.05) {
        isUserSwipingRef.current = false;
        commitPageIndex(e.nativeEvent.contentOffset.x);
      }
    },
    [commitPageIndex],
  );

  const handleNavigateToTab = useCallback(
    (routeKey: string) => {
      const targetRoute = state.routes.find((r) => r.key === routeKey);
      if (!targetRoute) return;
      const targetIdx = PRIMARY_TABS.findIndex((t) => t.name === targetRoute.name);
      if (targetIdx >= 0 && winWidth > 0) {
        isUserSwipingRef.current = false;
        lastSyncedIdxRef.current = targetIdx;
        pagerProgress.setValue(targetIdx);
        pagerRef.current?.scrollTo({
          x: targetIdx * winWidth,
          animated: false,
        });
      }
      navigation.navigate(targetRoute.name);
    },
    [state.routes, winWidth, navigation, pagerProgress],
  );

  // 为 CustomTabBar 组装兼容的 state 与 descriptors（补齐中文标题）
  const tabBarState = useMemo(() => {
    const routes = PRIMARY_TABS.map((t) => state.routes.find((r) => r.name === t.name)).filter(
      (r): r is (typeof state.routes)[number] => Boolean(r),
    );
    const focusedIdx = Math.max(
      0,
      routes.findIndex((r) => r.name === currentRouteName),
    );
    return {
      ...state,
      routes,
      index: focusedIdx,
    };
  }, [state, currentRouteName]);

  const tabBarDescriptors = useMemo(() => {
    const mapped: Record<string, Record<string, unknown>> = {};
    for (const [key, desc] of Object.entries(descriptors)) {
      const prevOpts = desc.options as Record<string, unknown>;
      const fallbackTitle = typeof prevOpts.title === 'string' ? prevOpts.title : desc.route.name;
      mapped[key] = {
        ...desc,
        options: {
          ...prevOpts,
          title: TAB_TITLE_MAP[desc.route.name] ?? fallbackTitle,
        },
      };
    }
    return mapped;
  }, [descriptors]);

  return (
    <CinemaHomeBlurContext.Provider value={blurTarget}>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      <NavigationContent>
        <View style={[styles.root, { backgroundColor: isDark ? '#202124' : '#f2f2f7' }]}>
          <ScrollView
            ref={pagerRef}
            horizontal
            pagingEnabled
            directionalLockEnabled
            nestedScrollEnabled
            bounces={false}
            overScrollMode="never"
            showsHorizontalScrollIndicator={false}
            scrollEventThrottle={16}
            decelerationRate="fast"
            keyboardShouldPersistTaps="handled"
            onScroll={handleScroll}
            onScrollBeginDrag={handleScrollBeginDrag}
            onScrollEndDrag={handleScrollEndDrag}
            onMomentumScrollEnd={handleMomentumScrollEnd}
            contentOffset={
              Platform.OS === 'ios' ? { x: activePrimaryIdx * winWidth, y: 0 } : undefined
            }
            style={styles.pager}
            contentContainerStyle={styles.pagerContent}
          >
            {PRIMARY_TABS.map((tab) => {
              const route = state.routes.find((r) => r.name === tab.name);
              return (
                <View key={tab.name} style={{ width: winWidth, flex: 1 }}>
                  {route ? descriptors[route.key]?.render() : null}
                </View>
              );
            })}
          </ScrollView>

          <CustomTabBar
            state={tabBarState as unknown as CustomTabBarProps['state']}
            descriptors={tabBarDescriptors as unknown as CustomTabBarProps['descriptors']}
            navigation={navigation as unknown as CustomTabBarProps['navigation']}
            navigateToTab={handleNavigateToTab}
            pagerProgress={pagerProgress}
          />
        </View>
      </NavigationContent>
    </CinemaHomeBlurContext.Provider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  pager: { flex: 1 },
  pagerContent: { flexGrow: 1 },
});
// --- END OF FILE src/app/(tabs)/_layout.tsx ---