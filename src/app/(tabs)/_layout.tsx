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
import { useAuth } from '../../hooks/useAuth';
import { getLastActiveTabSync, setLastActiveTab } from '../../services/coldStartHydration';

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
  const { user } = useAuth()!;
  const restoredInitialTab = getLastActiveTabSync(user?.id);
  const restoredInitialIdx = Math.max(
    0,
    PRIMARY_TABS.findIndex((t) => t.name === restoredInitialTab),
  );
  const lastSyncedIdxRef = useRef(restoredInitialIdx);
  const restoredTabForUidRef = useRef<string | null>(null);
  const [pagerProgress] = useState(() => new Animated.Value(restoredInitialIdx));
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

  // 冷启动无感恢复上次退出时所在的 Tab（Splash 期间已同步读取磁盘，此处首帧直接落位）
  useEffect(() => {
    const uid = user?.id ?? null;
    if (!uid || restoredTabForUidRef.current === uid) return;
    restoredTabForUidRef.current = uid;
    const saved = getLastActiveTabSync(uid);
    if (saved && saved !== currentRouteName) {
      const idx = PRIMARY_TABS.findIndex((t) => t.name === saved);
      if (idx >= 0) {
        lastSyncedIdxRef.current = idx;
        pagerProgress.setValue(idx);
        if (winWidth > 0) {
          pagerRef.current?.scrollTo({ x: idx * winWidth, animated: false });
        }
        navigation.navigate(saved);
      }
    }
  }, [user?.id, currentRouteName, navigation, pagerProgress, winWidth]);

  // 每次停留 Tab 稳定后静默持久化，下次重启原样复原
  useEffect(() => {
    if (!user?.id) return;
    if (restoredTabForUidRef.current !== user.id) return;
    setLastActiveTab(user.id, currentRouteName);
  }, [user?.id, currentRouteName]);

  // 冷启动预加载全部 4 个主 Tab，确保不切走当前页的前提下：
  // 1) Dock 栏第 0 帧完整显示 4 个按钮；
  // 2) 横向滑页第 0 帧即可直接滑看到隔壁真实页面，无缝衔接。
  useEffect(() => {
    if (typeof navigation.preload !== 'function') return;
    for (const tab of PRIMARY_TABS) {
      if (!state.routes.some((r) => r.name === tab.name)) {
        try {
          navigation.preload(tab.name);
        } catch {
          // 个别环境 preload 抛错时忽略，仍由 Dock 兜底保证 4 按钮完整显示
        }
      }
    }
  }, [navigation, state.routes]);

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
      const offsetX = e.nativeEvent.contentOffset.x;
      const vx = e.nativeEvent.velocity?.x ?? 0;
      if (Platform.OS === 'ios') {
        // 边界轻拉或已对齐页边界且速度为 0 时 iOS 不会触发 momentumScrollEnd，必须复位滑动标记
        if (winWidth > 0 && Math.abs(vx) < 0.05) {
          const nearestX = Math.round(offsetX / winWidth) * winWidth;
          if (Math.abs(offsetX - nearestX) < 2) {
            isUserSwipingRef.current = false;
            commitPageIndex(offsetX);
          }
        }
        return;
      }
      if (Math.abs(vx) < 0.05) {
        isUserSwipingRef.current = false;
        commitPageIndex(offsetX);
      }
    },
    [commitPageIndex, winWidth],
  );

  const handleNavigateToTab = useCallback(
    (routeKey: string) => {
      const realRoute = state.routes.find((r) => r.key === routeKey);
      const targetName =
        realRoute?.name ??
        PRIMARY_TABS.find((t) => `tab-stable-${t.name}` === routeKey)?.name;
      if (!targetName) return;
      const targetIdx = PRIMARY_TABS.findIndex((t) => t.name === targetName);
      if (targetIdx >= 0 && winWidth > 0) {
        isUserSwipingRef.current = false;
        lastSyncedIdxRef.current = targetIdx;
        pagerProgress.setValue(targetIdx);
        pagerRef.current?.scrollTo({
          x: targetIdx * winWidth,
          animated: false,
        });
      }
      navigation.navigate(targetName);
    },
    [state.routes, winWidth, navigation, pagerProgress],
  );

  // 固定输出完整的 4 个主 Tab（即使冷启动瞬间 state.routes 仅含首页，Dock 绝不丢按钮）
  const tabBarState = useMemo(() => {
    const routes = PRIMARY_TABS.map((tab) => {
      const existing = state.routes.find((r) => r.name === tab.name);
      return existing ?? { key: `tab-stable-${tab.name}`, name: tab.name };
    });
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
    for (const tab of PRIMARY_TABS) {
      const stableKey = `tab-stable-${tab.name}`;
      if (!mapped[stableKey]) {
        mapped[stableKey] = {
          route: { key: stableKey, name: tab.name },
          options: { title: tab.title },
          render: () => null,
        };
      }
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
            onContentSizeChange={() => {
              if (!isUserSwipingRef.current && winWidth > 0) {
                pagerRef.current?.scrollTo({
                  x: activePrimaryIdx * winWidth,
                  animated: false,
                });
              }
            }}
            onLayout={() => {
              if (!isUserSwipingRef.current && winWidth > 0) {
                pagerRef.current?.scrollTo({
                  x: activePrimaryIdx * winWidth,
                  animated: false,
                });
              }
            }}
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