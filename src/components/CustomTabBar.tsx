// 文件：src/components/CustomTabBar.tsx
import React, { type ComponentProps, useContext, useEffect, useRef, useState } from 'react';
import { View, Text, Pressable, StyleSheet, Platform, Keyboard, Animated, DeviceEventEmitter, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { BlurView } from 'expo-blur';
import { type Tabs, useRouter } from 'expo-router'; // 👈 增加路由 Hook 用于保底跳转

import { useAppTheme } from '../context/ThemeContext';
import { useAuth } from '../hooks/useAuth';
import { useOwnerKey } from '../hooks/useOwnerKey';
import { getCachedChatListSync } from '../hooks/chat/useChatList';
import { getAppSettingsSnapshot } from '../hooks/useAppSettings';
import { haptic } from '../constants/haptics';
import CinemaHomeDock from './cinema/CinemaHomeDock';
import { CINEMA_HOME_ROUTE } from './cinema/cinemaHomeDesign';
import { CinemaHomeBlurContext } from './cinema/CinemaHomeBlurContext';
import GlassSurface from './ui/GlassSurface';
import SemanticIcon from './ui/SemanticIcon';
import { getDeviceLayout } from './ui/adaptiveLayout';
import { primaryNavigationIcons } from './ui/semanticIcons';
import { ANDROID_GLASS_MATERIAL_DARK, ANDROID_GLASS_MATERIAL_LIGHT } from './ui/androidBlur';
import {
  getActiveChatPeer,
  getTotalAgoraUnreadCount,
  subscribeAgoraChatEvents,
} from '../services/agoraChat';

type ExpoTabBarProps = Parameters<NonNullable<ComponentProps<typeof Tabs>['tabBar']>>[0];
type CustomTabBarProps = Pick<ExpoTabBarProps, 'state' | 'descriptors'> & {
  emitter?: ExpoTabBarProps['emitter'];
  navigateToTab?: ExpoTabBarProps['navigateToTab'];
  pagerProgress?: Animated.Value;
  // Older navigation callers supply this emitter. Expo Router also supports the route fallback below.
  navigation?: Pick<ExpoTabBarProps['emitter'], 'emit'>;
};

export default function CustomTabBar({
  state,
  descriptors,
  emitter,
  navigateToTab,
  pagerProgress,
  navigation,
}: CustomTabBarProps) {
  const { isDark, colors: palette } = useAppTheme();
  // ⚠️ useState 惰性初始化：useRef(...).current 在渲染期读取 ref，违反 react-hooks/refs
  const [slideAnim] = useState(() => new Animated.Value(0));
  const { user } = useAuth()!; // The tabs mount inside AuthProvider.
  const router = useRouter(); // 👈 初始化 router
  const { ownerKey, isOwnerKeyCurrent } = useOwnerKey();
  const cinemaHomeBlurTarget = useContext(CinemaHomeBlurContext);
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const compact = getDeviceLayout(width, height) === 'compact';
  const android = Platform.OS === 'android';
  const iOS = Platform.OS === 'ios';
  const androidPhone = android && compact;
  const iPhone = iOS && compact;

  // 🍎 全局未读消息数量状态（第 0 帧同步命中冷启动已预热的会话未读总和，零红点晚弹闪烁）
  const [unread, setUnread] = useState(() => {
    const cached = getCachedChatListSync(user?.id);
    const initialSum = cached?.unreadCounts
      ? Object.values(cached.unreadCounts).reduce((acc, v) => acc + (typeof v === 'number' ? v : 0), 0)
      : 0;
    return { ownerKey, count: initialSum };
  });

  const currentRouteName = state.routes[state.index]!.name;
  const isChatTab = currentRouteName === 'chat';
  const useLiquidDock =
    currentRouteName === CINEMA_HOME_ROUTE ||
    currentRouteName === 'index' ||
    currentRouteName === 'chat' ||
    currentRouteName === 'profile';

  // 用 ref 持有 isChatTab，避免每次切进/切出聊天 Tab 时销毁并重建 Realtime 频道和重复查表
  const isChatTabRef = useRef(isChatTab);
  useEffect(() => {
    isChatTabRef.current = isChatTab;
  }, [isChatTab]);

  // 进入聊天 tab 时角标归零。
  // ⚠️ 不在 effect 里同步 setState（react-hooks/set-state-in-effect），
  //    改为派生值：聊天 tab 下角标恒为 0，其余 tab 显示真实未读数。
  const displayUnread = isChatTab || unread.ownerKey !== ownerKey ? 0 : unread.count;

  // 切出聊天 Tab 时同步一次真实总未读数，避免停留在聊天 Tab 期间收到其他会话消息切出后红点归零
  const prevIsChatTabRef = useRef(isChatTab);
  useEffect(() => {
    const wasChat = prevIsChatTabRef.current;
    prevIsChatTabRef.current = isChatTab;
    if (wasChat && !isChatTab && user?.id) {
      let cancelled = false;
      const uid = user.id;
      const ownerSnap = ownerKey;
      void getTotalAgoraUnreadCount(uid).then((count) => {
        if (!cancelled && isOwnerKeyCurrent(ownerSnap)) {
          setUnread({ ownerKey: ownerSnap, count });
        }
      });
      return () => {
        cancelled = true;
      };
    }
    return undefined;
  }, [isChatTab, user?.id, ownerKey, isOwnerKeyCurrent]);

  // 🍎 全局雷达：通过 Agora Chat 自动获取未读总数并实时监听新消息
  useEffect(() => {
    if (!user?.id) return;
    let active = true;
    const uid = user.id;

    const fetchUnread = async () => {
      const count = await getTotalAgoraUnreadCount(uid);
      if (active) setUnread({ ownerKey, count });
    };
    void fetchUnread();

    const unsub = subscribeAgoraChatEvents({
      onMessagesReceived(incoming, peerAgoraId) {
        if (!active) return;
        // 若用户正停留在与该好友的聊天室中，消息会被即时标记已读，避免底栏红点误涨
        if (peerAgoraId && peerAgoraId === getActiveChatPeer()) return;
        const fromOthers = incoming.filter((m) => !m.isMe).length;
        if (fromOthers > 0) {
          setUnread((prev) => ({
            ownerKey,
            count: (prev.ownerKey === ownerKey ? prev.count : 0) + fromOthers,
          }));
          if (!isChatTabRef.current && getAppSettingsSnapshot().notifyVibrate !== false) {
            haptic.success();
          }
        }
      },
      onMessagesRecalled() {
        void fetchUnread();
      },
      onSelfReadConversation() {
        void fetchUnread();
      },
      onConversationRead() {
        void fetchUnread();
      },
      onConversationCleared() {
        void fetchUnread();
      },
      onMessageDeleted() {
        void fetchUnread();
      },
    });
    const reconnectSub = DeviceEventEmitter.addListener('SYNC_NETWORK_RECONNECTED', () => {
      if (active) void fetchUnread();
    });

    return () => {
      active = false;
      unsub();
      reconnectSub.remove();
    };
  }, [user?.id, ownerKey]);

  // 仅旧版底栏才使用 slideAnim；Liquid Dock 模式下跳过空跑动画与键盘监听重绑
  useEffect(() => {
    if (useLiquidDock) return;
    Animated.spring(slideAnim, {
      toValue: 0,
      friction: 7,
      tension: 50,
      useNativeDriver: true,
    }).start();
  }, [state.index, slideAnim, useLiquidDock]);

  useEffect(() => {
    if (useLiquidDock) return;
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';

    const keyboardShowListener = Keyboard.addListener(showEvent, (e) => {
      Animated.timing(slideAnim, { toValue: 250, duration: e?.duration || 200, useNativeDriver: true }).start();
    });

    const keyboardHideListener = Keyboard.addListener(hideEvent, () => {
      Animated.spring(slideAnim, { toValue: 0, friction: 7, tension: 50, useNativeDriver: true }).start();
    });

    return () => { keyboardShowListener?.remove(); keyboardHideListener?.remove(); };
  }, [slideAnim, useLiquidDock]);

  const items = state.routes.map((route) => {
    const { options } = descriptors[route.key]!;
    const isFocused = currentRouteName === route.name;
    const onPress = () => {
      haptic.light();
      const event = (emitter ?? navigation)?.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
      if (!isFocused && (!event || !event.defaultPrevented)) {
        // 优先走 Expo Router 底层直达 Tab 切换（0ms 跳过 URL 解析与全栈匹配），旧调用方再降级 router.navigate
        if (typeof navigateToTab === 'function') {
          navigateToTab(route.key);
        } else {
          router.navigate(route.name === 'index' ? '/' : `/${route.name}`);
        }
      }
    };
    let iconName: ComponentProps<typeof Ionicons>['name'];
    switch (route.name) {
      case 'chat': iconName = isFocused ? 'chatbubble-ellipses' : 'chatbubble-ellipses-outline'; break;
      case 'index': iconName = isFocused ? 'home' : 'home-outline'; break;
      case CINEMA_HOME_ROUTE: iconName = 'film-outline'; break;
      case 'profile': iconName = isFocused ? 'person' : 'person-outline'; break;
      default: iconName = 'ellipse';
    }
    const semanticIcon = route.name === 'chat' ? primaryNavigationIcons.messages
      : route.name === 'index' ? primaryNavigationIcons.home
      : route.name === 'profile' ? primaryNavigationIcons.profile : primaryNavigationIcons.cinema;
    return { route, label: options.title ?? route.name, iconName, semanticIcon, isFocused, onPress };
  });

  if (useLiquidDock) {
    // 交给 CinemaHomeDock 统一依据 useSafeAreaInsets().bottom 适配（兼容 Android 三键导航栏与 iPhone Home Bar）
    return <CinemaHomeDock dark={isDark} blurTarget={cinemaHomeBlurTarget ?? undefined}
      phoneBottom={iPhone ? legacyDockBottom.ios : undefined}
      pagerProgress={pagerProgress}
      items={items.map((item) => ({
        key: item.route.key, label: item.label,
        icon: item.semanticIcon,
        selected: item.isFocused, unread: item.route.name === 'chat' ? displayUnread : undefined,
        onPress: item.onPress,
      }))} />;
  }

  const useCinemaIcons = androidPhone && useLiquidDock;
  const tabs = items.map(({ route, label, isFocused, iconName, semanticIcon, onPress }) => {
    const color = isFocused ? palette.primary : palette.textSecondary;
    return (
      <Pressable key={route.key} onPress={onPress}
        accessibilityRole="tab" accessibilityState={{ selected: isFocused }}
        style={({ pressed }) => [styles.tabItem, { opacity: pressed && Platform.OS === 'ios' ? 0.4 : 1 }]}>
        <View style={styles.iconContainer}>
          {useCinemaIcons ? (
            <SemanticIcon name={semanticIcon} size={24} color={color} weight="600" />
          ) : <Ionicons name={iconName} size={24} color={color} />}
          {route.name === 'chat' && displayUnread > 0 && (
            <View style={[styles.badge, { borderColor: iOS ? (isDark ? '#1C1C1E' : '#FFF') : palette.dockBackground }]}>
              <Text style={styles.badgeText}>{displayUnread > 99 ? '99+' : displayUnread}</Text>
            </View>
          )}
        </View>
        <Text style={[styles.tabText, { color }]}>{label}</Text>
      </Pressable>
    );
  });

  // eb30ee1 CustomTabBar.js: Android uses an unblurred row inside a themed clipping layer.
  const fallbackBottom = Math.max(insets.bottom + 8, Platform.OS === 'ios' ? 28 : 20);
  return (
    <Animated.View
      style={[
        styles.dockPositioner,
        { bottom: fallbackBottom, transform: [{ translateY: slideAnim }] },
      ]}
    >
      <View style={[styles.shadowLayer, { shadowColor: palette.dockShadow }, android && styles.androidNoShadow]}>
        <View style={[styles.glassClipping, { borderColor: palette.dockBorder, backgroundColor: android ? palette.dockBackground : 'transparent' }]}>
          {iPhone ? (
            <GlassSurface dark={isDark} radius={32} style={styles.blurView}>{tabs}</GlassSurface>
          ) : iOS ? (
            <BlurView tint={isDark ? 'dark' : 'light'} intensity={100} style={styles.blurView}>{tabs}</BlurView>
          ) : (
            <View style={[styles.blurView, { backgroundColor: isDark ? ANDROID_GLASS_MATERIAL_DARK : ANDROID_GLASS_MATERIAL_LIGHT }]}>
              {tabs}
            </View>
          )}
        </View>
      </View>
    </Animated.View>
  );
}

const legacyDockBottom = { ios: 34, android: 24 };

const styles = StyleSheet.create({
  dockPositioner: { position: 'absolute', bottom: Platform.OS === 'ios' ? legacyDockBottom.ios : legacyDockBottom.android, left: 32, right: 32, height: 64 },
  shadowLayer: { flex: 1, borderRadius: 32, shadowOffset: { width: 0, height: 12 }, shadowOpacity: 0.15, shadowRadius: 24 },
  androidNoShadow: { elevation: 0 },
  glassClipping: { flex: 1, borderRadius: 32, overflow: 'hidden', borderWidth: 1.5 },
  blurView: { flex: 1, flexDirection: 'row' },
  tabItem: { flex: 1, justifyContent: 'center', alignItems: 'center', paddingTop: 4 },
  iconContainer: { position: 'relative' },
  tabText: { fontSize: 10, fontWeight: '600', marginTop: 4 },
  badge: {
    position: 'absolute', top: -4, right: -10, backgroundColor: '#FF3B30',
    minWidth: 16, height: 16, borderRadius: 8, justifyContent: 'center', alignItems: 'center',
    borderWidth: 1.5, paddingHorizontal: 4
  },
  badgeText: { color: '#FFF', fontSize: 9, fontWeight: 'bold' }
});