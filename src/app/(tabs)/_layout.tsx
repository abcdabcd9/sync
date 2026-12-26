// --- START OF FILE src/app/(tabs)/_layout.tsx ---
import React, {
  type ComponentProps,
  type ComponentRef,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  Animated,
  PanResponder,
  StyleSheet,
  View,
  type GestureResponderEvent,
  type PanResponderGestureState,
} from 'react-native';
import { Tabs } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import CustomTabBar from '../../components/CustomTabBar';
import { CinemaHomeBlurContext } from '../../components/cinema/CinemaHomeBlurContext';
import { haptic } from '../../constants/haptics';
import { useAppTheme } from '../../context/ThemeContext';

type ExpoTabBarProps = Parameters<NonNullable<ComponentProps<typeof Tabs>['tabBar']>>[0];

const PRIMARY_TAB_ORDER = ['index', 'cinema-home', 'chat', 'profile'] as const;

interface TabNavSnapshot {
  currentName: string;
  navigateByName: (name: string) => void;
}

interface PageSwipeBridge {
  shouldMove: (evt: GestureResponderEvent, gs: PanResponderGestureState) => boolean;
  onGrant: () => void;
  onMove: (evt: GestureResponderEvent, gs: PanResponderGestureState) => void;
  onRelease: (evt: GestureResponderEvent, gs: PanResponderGestureState) => void;
  onTerminate: () => void;
}

function updatePageSwipeBridge(bridge: PageSwipeBridge, next: PageSwipeBridge) {
  bridge.shouldMove = next.shouldMove;
  bridge.onGrant = next.onGrant;
  bridge.onMove = next.onMove;
  bridge.onRelease = next.onRelease;
  bridge.onTerminate = next.onTerminate;
}

function createPageSwipeResponder(bridge: PageSwipeBridge) {
  return PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponder: (evt, gs) => bridge.shouldMove(evt, gs),
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => bridge.onGrant(),
    onPanResponderMove: (evt, gs) => bridge.onMove(evt, gs),
    onPanResponderRelease: (evt, gs) => bridge.onRelease(evt, gs),
    onPanResponderTerminate: () => bridge.onTerminate(),
  });
}

function TrackedTabBar({
  onSnapshot,
  ...props
}: ExpoTabBarProps & { onSnapshot: (snap: TabNavSnapshot) => void }) {
  const currentName = props.state.routes[props.state.index]?.name ?? 'index';
  useEffect(() => {
    onSnapshot({
      currentName,
      navigateByName: (targetName: string) => {
        const targetRoute = props.state.routes.find((r) => r.name === targetName);
        if (!targetRoute) return;
        if (props.navigateToTab) {
          props.navigateToTab(targetRoute.key);
        }
      },
    });
  }, [currentName, onSnapshot, props.state.routes, props.navigateToTab]);
  return <CustomTabBar {...props} />;
}

// 4 个主 Tab 预挂载并常驻内存（lazy: false + detachInactiveScreens: false），
// 消除每次切 Tab 重建原生视图 / GlassView 导致的慢一拍与首帧卡顿。
const TAB_SCREEN_OPTIONS = {
  headerShown: false,
  lazy: false,
  animation: 'none' as const,
};

export default function TabsLayout() {
  const blurTarget = useRef<ComponentRef<typeof View> | null>(null);
  const { isDark } = useAppTheme();
  const tabNavRef = useRef<TabNavSnapshot>({
    currentName: 'index',
    navigateByName: () => {},
  });
  const [translateX] = useState(() => new Animated.Value(0));
  const [swipeBridge] = useState<PageSwipeBridge>(() => ({
    shouldMove: () => false,
    onGrant: () => {},
    onMove: () => {},
    onRelease: () => {},
    onTerminate: () => {},
  }));
  const [pagePanResponder] = useState(() => createPageSwipeResponder(swipeBridge));

  useEffect(() => {
    const resetOffset = () => {
      Animated.spring(translateX, {
        toValue: 0,
        damping: 22,
        stiffness: 300,
        mass: 0.72,
        useNativeDriver: true,
      }).start();
    };

    updatePageSwipeBridge(swipeBridge, {
      shouldMove: (_evt, gs) => {
        const curIdx = PRIMARY_TAB_ORDER.indexOf(
          tabNavRef.current.currentName as (typeof PRIMARY_TAB_ORDER)[number],
        );
        if (curIdx === -1) return false;
        // 明确横向大滑动才捕获，避免干扰竖向滚动与子层横滑卡片
        return Math.abs(gs.dx) > 22 && Math.abs(gs.dx) > Math.abs(gs.dy) * 1.7;
      },
      onGrant: () => {
        translateX.stopAnimation();
      },
      onMove: (_evt, gs) => {
        const curIdx = PRIMARY_TAB_ORDER.indexOf(
          tabNavRef.current.currentName as (typeof PRIMARY_TAB_ORDER)[number],
        );
        const atStart = curIdx <= 0 && gs.dx > 0;
        const atEnd = curIdx >= PRIMARY_TAB_ORDER.length - 1 && gs.dx < 0;
        const resistance = atStart || atEnd ? 0.14 : 0.28;
        const clamped = Math.max(-42, Math.min(42, gs.dx * resistance));
        translateX.setValue(clamped);
      },
      onRelease: (_evt, gs) => {
        const curIdx = PRIMARY_TAB_ORDER.indexOf(
          tabNavRef.current.currentName as (typeof PRIMARY_TAB_ORDER)[number],
        );
        const goNext = gs.dx < -60 || gs.vx < -0.5;
        const goPrev = gs.dx > 60 || gs.vx > 0.5;
        if (curIdx !== -1 && goNext && curIdx < PRIMARY_TAB_ORDER.length - 1) {
          haptic.selection();
          tabNavRef.current.navigateByName(PRIMARY_TAB_ORDER[curIdx + 1]!);
        } else if (curIdx !== -1 && goPrev && curIdx > 0) {
          haptic.selection();
          tabNavRef.current.navigateByName(PRIMARY_TAB_ORDER[curIdx - 1]!);
        }
        resetOffset();
      },
      onTerminate: () => {
        resetOffset();
      },
    });
  }, [swipeBridge, translateX]);

  const handleSnapshot = (snap: TabNavSnapshot) => {
    tabNavRef.current = snap;
  };

  return (
    <CinemaHomeBlurContext.Provider value={blurTarget}>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      <View style={styles.root} {...pagePanResponder.panHandlers}>
        <Animated.View style={[styles.root, { transform: [{ translateX }] }]}>
          <Tabs
            tabBar={(props) => <TrackedTabBar {...props} onSnapshot={handleSnapshot} />}
            screenOptions={TAB_SCREEN_OPTIONS}
            detachInactiveScreens={false}
          >
            <Tabs.Screen name="index" options={{ title: '首页' }} />
            <Tabs.Screen name="cinema-home" options={{ title: '影院' }} />
            <Tabs.Screen name="chat" options={{ title: '聊天' }} />
            <Tabs.Screen name="profile" options={{ title: '我的' }} />
            <Tabs.Screen name="space" options={{ title: '空间', href: null }} />
          </Tabs>
        </Animated.View>
      </View>
    </CinemaHomeBlurContext.Provider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
});
// --- END OF FILE src/app/(tabs)/_layout.tsx ---