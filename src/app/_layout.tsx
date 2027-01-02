// --- START OF FILE src/app/_layout.tsx ---
import type { AuthContextValue } from '../types/auth';
import type { ThemeColors } from '../types/settings';
import React, { useEffect } from 'react';
import { ActivityIndicator, AppState, DeviceEventEmitter, View, Text, StyleSheet, Platform, Pressable } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Stack, useRouter, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
import { HealthProvider, useHealthData } from '../hooks/useHealthData';
import { CinemaProvider } from '../hooks/useCinema';
import { BrowserSessionProvider } from '../context/BrowserSessionContext';
import { AuthProvider, useAuth } from '../hooks/useAuth';
import { ThemeProvider, useAppTheme } from '../context/ThemeContext';
import FloatingPlayer from '../components/FloatingPlayer';
import { claimCinemaOrientation } from '../components/cinema/cinemaOrientation';
import { usePushNotifications } from '../hooks/usePushNotifications';
import { useConvexConnectionState, useQuery } from 'convex/react';
import { ConvexAuthProvider } from '@convex-dev/auth/react';
import { api } from '../../convex/_generated/api';
import {
  convexAuthApi,
  convexClient,
  convexSecureStorage,
  isConvexConfigured,
  nudgeConvexOnForeground,
} from '../services/convex';
import { isRtcCallActive } from '../services/agoraRtc';
import { flushOutboxNow } from '../services/offlineOutbox';
import { reconnectAgoraChatIfNeeded } from '../services/agoraChat';
import { retryHealthV2PendingSync } from '../hooks/health/useHealthV2Store';
import { triggerSignedUrlRetry } from '../hooks/chat/useSignedMediaUrl';
import { flushMediaCacheIndex } from '../services/mediaCache';
import { flushAvatarDiskCacheIndex } from '../services/avatarDiskCache';
import {
  getLastActiveTabSync,
  hydrateColdStartBase,
  hydrateColdStartForUser,
  isColdStartHydratedForUser,
  isInitialTabSettled,
  subscribeInitialTabSettled,
} from '../services/coldStartHydration';
import ChatCallOverlay from '../components/chat/ChatCallOverlay';
import InAppNotificationBanner from '../components/ui/InAppNotificationBanner';
import {
  consumePendingNotificationNav,
  peekPendingNotificationNav,
  subscribePendingNotificationNav,
} from '../services/inAppNotificationBus';
import { useAccountSwitcher } from '../hooks/useAccountSwitcher';
import { subscribeAccountVault } from '../services/accountSessionVault';
import {
  nudgeSecondaryWatchersOnForeground,
  stopAllSecondaryWatchers,
  syncSecondaryAccountWatchers,
} from '../services/multiAccountWatcher';

// 原生启动屏保持覆盖直至本地持久化缓存全部水合到内存，消除冷启动白屏/骨架屏/头像刷新闪烁
void SplashScreen.preventAutoHideAsync().catch(() => {});
void hydrateColdStartBase();

// 🔒 安全审计 #10：无需登录即可访问的公开路由白名单
const PUBLIC_ROUTES = new Set<string | undefined>(['auth']);

/**
 * 🛡️ P0.3 iOS-02 修复：路由决策纯函数（单一事实来源）
 *
 * 背景（真机验收缺陷）：
 *   旧实现把「路由跳转」与「白屏占位」都挂在同一个前置条件 `isInitialized`
 *   （= useHealthData → useHealthStorage.isLoaded）上：
 *     · 守卫：`if (isAuthLoading || !isInitialized) return;` → 未登录时
 *       isInitialized 恒为 false，守卫永远提前 return，永不跳 /auth；
 *     · 白屏：`if (!isInitialized) return <View .../>;` → 渲染纯背景色空 View。
 *   而退出登录后 userId=null，useHealthStorage.load() 命中 `!k` 分支，
 *   永久 setIsLoaded(false) → isInitialized 永远无法回到 true。
 *   结果：白屏 View 永久驻留、跳转逻辑永久被跳过 —— 确定性死锁。
 *
 * 修复原则（最小、语义正确）：
 *   · 「未登录 → 去登录页」是**鉴权**决策，与「健康数据是否加载完成」无关，
 *     绝不能因 isInitialized=false 而阻塞；
 *   · 「已登录但健康数据未就绪」才需要占位，避免闪现私人页 / 展示其他账号数据；
 *   · authError 存在时由安全错误页接管，绝不误跳登录页。
 *
 * 返回值：null（不跳转）| '/auth'（去登录页）| '/'（回主界面）
 *
 * 该函数为纯函数，便于在纯 Node 环境做回归测试（见
 * tests/security/ios02WhiteScreen.test.mjs）。
 */
type AuthRedirectInput = Pick<AuthContextValue, 'user' | 'isAuthLoading' | 'authError'> & {
  isInitialized: boolean;
  isPublicRoute: boolean;
  isIdentityTransitioning?: boolean;
};

export function computeAuthRedirect({
  user,
  isAuthLoading,
  authError,
  isInitialized,
  isPublicRoute,
  isIdentityTransitioning = false,
}: AuthRedirectInput) {
  // ① 会话确认中或正在无缝切号：不做任何跳转，避免过渡态 user=null 误踢回 /auth
  if (isAuthLoading || isIdentityTransitioning) return null;
  // ② 安全存储故障：由 AuthStorageErrorView 接管展示与重试，绝不误判为已登出
  if (authError) return null;
  // ③ 未登录：无论健康数据是否就绪，都必须去登录页（修复白屏死锁的核心）
  if (!user) {
    return isPublicRoute ? null : '/auth';
  }
  // ④ 已登录但健康数据未就绪：先不跳转（避免闪现私人页 / 错误账号数据）
  if (!isInitialized) return null;
  // ⑤ 已登录却停留在公开页（登录页）→ 送回主界面，避免重复登录
  if (isPublicRoute) return '/';
  return null;
}

function RootNavigation() {
  const { isInitialized } = useHealthData()!; // RootLayout installs HealthProvider before RootNavigation.
  // 🎨 统一主题控制权：跟随系统 / 强制浅色 / 强制深色
  const { colors: palette, isDark, isThemeLoaded } = useAppTheme();

  // 🔒 安全审计 #10：全局登录态守卫
  const { user, isAuthLoading, authError, retrySession, isIdentityTransitioning } = useAuth()!; // RootLayout installs AuthProvider before RootNavigation.
  const router = useRouter();
  const segments = useSegments();
  const [hasMountedStack, setHasMountedStack] = React.useState(false);
  const [hydratedUid, setHydratedUid] = React.useState<string | null>(() =>
    user?.id && isColdStartHydratedForUser(user.id) ? user.id : null,
  );
  const splashHiddenRef = React.useRef(false);

  usePushNotifications();

  // 在原生 Splash 退出前把当前账号的全部本地持久化缓存一次性水合到内存
  useEffect(() => {
    const uid = user?.id ?? null;
    if (!uid || isColdStartHydratedForUser(uid)) {
      return;
    }
    let cancelled = false;
    void hydrateColdStartForUser(uid).finally(() => {
      if (!cancelled) setHydratedUid(uid);
    });
    return () => {
      cancelled = true;
    };
  }, [user?.id]);

  // 全局基线放开横竖屏自适应（ALL_BUT_UPSIDE_DOWN），避免离开影院后全软件被强制锁死竖屏
  useEffect(() => claimCinemaOrientation('adaptive'), []);

  const currentRoute = segments[0];
  const isPublicRoute = PUBLIC_ROUTES.has(currentRoute);
  const isPrivacyPolicyRoute =
    currentRoute === 'settings' && (segments as string[])[1] === 'privacy-policy';

  const isColdHydratingUser =
    Boolean(user?.id) && hydratedUid !== user?.id && !isColdStartHydratedForUser(user?.id);

  const redirectTarget = isPrivacyPolicyRoute
    ? null
    : computeAuthRedirect({
        user,
        isAuthLoading,
        authError,
        isInitialized: isInitialized && !isColdHydratingUser,
        isPublicRoute,
        isIdentityTransitioning,
      });

  const isOverlayMasking =
    isIdentityTransitioning ||
    !isThemeLoaded ||
    isAuthLoading ||
    (Boolean(user) && (!isInitialized || isColdHydratingUser));

  if (!authError && !isOverlayMasking && !hasMountedStack) {
    setHasMountedStack(true);
  }

  const [pendingNavTick, setPendingNavTick] = React.useState(0);
  useEffect(() => {
    return subscribePendingNotificationNav(() => setPendingNavTick((t) => t + 1));
  }, []);

  const [tabSettled, setTabSettled] = React.useState(() => isInitialTabSettled());
  useEffect(() => {
    if (tabSettled) return;
    return subscribeInitialTabSettled(() => setTabSettled(true));
  }, [tabSettled]);

  // 仅当已登录且上次退出不在首页时，等待 TabsLayout 落位到目标 Tab 后再隐藏原生 Splash，彻底消除首页↔目标页闪烁
  const needsWaitInitialTab =
    Boolean(user?.id) &&
    !isPublicRoute &&
    !redirectTarget &&
    getLastActiveTabSync(user?.id) !== 'index' &&
    !tabSettled;

  // 所有本地缓存、主题与首屏目标 Tab 全部落位后再隐藏原生 Splash（避免未登录闪主页、或上次 Tab 闪首页）
  useEffect(() => {
    if (splashHiddenRef.current) return;
    if (authError || (!isOverlayMasking && !redirectTarget && !needsWaitInitialTab)) {
      splashHiddenRef.current = true;
      let raf2: number | null = null;
      const raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => {
          void SplashScreen.hideAsync().catch(() => {});
        });
      });
      return () => {
        cancelAnimationFrame(raf1);
        if (raf2 !== null) cancelAnimationFrame(raf2);
      };
    }
    const safety = setTimeout(() => {
      if (!splashHiddenRef.current) {
        splashHiddenRef.current = true;
        void SplashScreen.hideAsync().catch(() => {});
      }
    }, 1200);
    return () => clearTimeout(safety);
  }, [authError, isOverlayMasking, redirectTarget, needsWaitInitialTab]);

  useEffect(() => {
    if (redirectTarget && hasMountedStack) {
      router.replace(redirectTarget);
    }
  }, [redirectTarget, router, hasMountedStack]);

  // 切号完成且遮罩撤除后，原子消费待跳转的推送/通知目标，彻底根治被根路由守卫覆盖的竞态
  useEffect(() => {
    if (!hasMountedStack || isOverlayMasking || redirectTarget) return;
    const target = peekPendingNotificationNav();
    if (!target) return;
    if (target.recipientId && user?.id !== target.recipientId) return;
    const consumed = consumePendingNotificationNav();
    if (!consumed) return;
    if (router.canDismiss()) {
      try {
        router.dismissAll();
      } catch {}
    }
    const raf = requestAnimationFrame(() => {
      if (consumed.type === 'chat' && consumed.targetId) {
        router.push({
          pathname: '/chat_room',
          params: { targetId: consumed.targetId, targetName: consumed.targetName || '' },
        });
      } else if (consumed.type === 'friend_request') {
        router.push('/chat/contacts');
      } else if (consumed.type === 'cinema') {
        if (consumed.roomId) {
          router.push({ pathname: '/cinema', params: { roomId: consumed.roomId } });
        } else {
          router.push('/cinema');
        }
      } else if (consumed.type === 'health') {
        router.push('/health');
      } else if (consumed.type === 'call') {
        router.push('/(tabs)/chat');
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [hasMountedStack, isOverlayMasking, redirectTarget, user?.id, router, pendingNavTick]);

  // 🔒 Batch C：安全存储不可用 → 显式失败页（冻结会话使用，提供重试）。
  if (authError) {
    return <AuthStorageErrorView code={authError.code} onRetry={retrySession} palette={palette} />;
  }

  // 首次冷启动尚未挂载 Stack 前保持占位（此时原生 Splash 正在盖着，用户零感知）；
  // 一旦 Stack 已挂载，切号期间改用顶层遮罩覆盖，绝不卸载整棵 Stack / InAppNotificationBanner。
  if (!hasMountedStack && isOverlayMasking) {
    return <View style={{ flex: 1, backgroundColor: palette.background }} />;
  }

  return (
    <View style={{ flex: 1, backgroundColor: palette.background }}>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
          headerShown: false,
          gestureEnabled: true,
          gestureDirection: 'horizontal',
          // 高内存机型策略：保持已挂载的二级页面（聊天室/放映厅/浏览器）渲染树鲜活不冻结，切回零卡顿
          freezeOnBlur: false,
          // iOS 保留系统原生贝塞尔推拉与跟手右滑（不人为压缩时长）；Android 使用 280ms ios_from_right，
          // 搭配不透明页面底色，彻底消除淡入淡出造成的「减弱动态效果」错觉。
          animation: Platform.OS === 'android' ? 'ios_from_right' : 'default',
          ...(Platform.OS === 'android' ? { animationDuration: 280 } : {}),
          contentStyle: { backgroundColor: palette.background },
        }}
      >
        <Stack.Screen name="(tabs)" options={{ animation: 'none' }} />
        <Stack.Screen name="auth" options={{ presentation: 'modal', animation: 'slide_from_bottom' }} />
        {/* settings 及其子路由（settings/notifications 等）统一走 Stack 默认动画，保证一级/二级跳转观感一致 */}
        <Stack.Screen name="settings" />
        {/* 浏览器（阶段 5 拆分）：从容底部滑入（360ms），不再过于突兀 */}
        <Stack.Screen name="browser/index" options={{ animation: 'slide_from_bottom', animationDuration: 360 }} />
        <Stack.Screen name="browser/history" />
        <Stack.Screen name="browser/bookmarks" />
        <Stack.Screen name="browser/watch-history" />
        <Stack.Screen name="cinema" options={{ animation: 'slide_from_bottom', animationDuration: 360 }} />
        <Stack.Screen name="cinema-downloads" />
      </Stack>
      <FloatingPlayer />
      <InAppNotificationBanner />
      <GlobalIncomingCallOverlay />
      <OfflineSyncBridge />
      <MultiAccountBridge />
      {hasMountedStack && isOverlayMasking ? (
        <View
          pointerEvents="auto"
          style={[
            StyleSheet.absoluteFill,
            {
              backgroundColor: palette.background,
              zIndex: 99999,
              alignItems: 'center',
              justifyContent: 'center',
              gap: 12,
            },
          ]}
        >
          {isIdentityTransitioning ? (
            <>
              <ActivityIndicator size="small" color={isDark ? '#0A84FF' : '#007AFF'} />
              <Text style={{ fontSize: 14, fontWeight: '500', color: palette.textSecondary }}>
                正在切换账号…
              </Text>
            </>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/**
 * 全局多账号后台监听桥：
 * 当前活跃的是账号 1 时，为本机其他已保存免密会话的账号维持轻量级实时订阅，
 * 收到消息时立即触发带「发给 <账号名>」标注的软件内横幅（前台）或系统通知（后台）。
 */
function MultiAccountBridge() {
  const { user } = useAuth()!;
  const { accounts } = useAccountSwitcher();
  const [vaultTick, setVaultTick] = React.useState(0);

  useEffect(() => {
    return subscribeAccountVault(() => {
      setVaultTick((t) => t + 1);
    });
  }, []);

  useEffect(() => {
    if (!user?.id) {
      stopAllSecondaryWatchers();
      return;
    }
    syncSecondaryAccountWatchers(
      user.id,
      accounts.map((a) => ({
        id: a.id,
        displayName: a.nickname || a.syncId || a.emailMasked || '其他账号',
      })),
    );
  }, [user?.id, accounts, vaultTick]);

  useEffect(() => {
    return () => {
      stopAllSecondaryWatchers();
    };
  }, []);

  return null;
}

/**
 * 全局断网重连 & 前后台切换静默同步桥：
 * - 回前台首帧仅轻量唤醒可能处于长退避中的 Convex WebSocket（零主线程阻塞）；
 * - 其余后台补传/重连统一延后至转场动画与首屏渲染完成后分批执行，并在 2.5s 窗口内合并
 *   `AppState active` 与 `WebSocket reconnected` 双事件，彻底消除切回前台瞬间的卡顿与惊群效应。
 */
function OfflineSyncBridge() {
  const { user } = useAuth()!;
  const conn = useConvexConnectionState();
  const prevConnectedRef = React.useRef<boolean>(false);
  const lastBackgroundAtRef = React.useRef<number | null>(null);
  const lastSyncBurstAtRef = React.useRef<number>(0);
  const deferredTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const rafRef = React.useRef<number | null>(null);

  const cancelDeferredSync = React.useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (deferredTimerRef.current) {
      clearTimeout(deferredTimerRef.current);
      deferredTimerRef.current = null;
    }
  }, []);

  const scheduleDeferredSyncBurst = React.useCallback(
    (uid: string, opts?: { force?: boolean; bgDurationMs?: number }) => {
      const now = Date.now();
      if (!opts?.force && now - lastSyncBurstAtRef.current < 2500) return;

      cancelDeferredSync();
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        deferredTimerRef.current = setTimeout(() => {
          deferredTimerRef.current = null;
          if (AppState.currentState !== 'active') return;
          const wsOnline = Boolean(convexClient?.connectionState().isWebSocketConnected);
          nudgeSecondaryWatchersOnForeground(opts?.bgDurationMs ?? 0);
          void reconnectAgoraChatIfNeeded(uid);
          // 若此时主 WS 正在半开重连途中尚未连通，跳过本次空跑广播，交由随后真实 WS 重连边沿一次性触发（消除双次惊群）
          if (!wsOnline) return;
          lastSyncBurstAtRef.current = Date.now();
          void flushOutboxNow(uid);
          retryHealthV2PendingSync();
          triggerSignedUrlRetry();
          DeviceEventEmitter.emit('SYNC_NETWORK_RECONNECTED');
        }, 320);
      });
    },
    [cancelDeferredSync],
  );

  useEffect(() => () => cancelDeferredSync(), [cancelDeferredSync]);

  useEffect(() => {
    const isNowConnected = Boolean(conn.isWebSocketConnected);
    if (isNowConnected && !prevConnectedRef.current && user?.id) {
      // 真实 WS 重连边沿强制放行，绝不被 2.5s 前的离线回前台空跑节流吞掉
      scheduleDeferredSyncBurst(user.id, { force: true });
    }
    prevConnectedRef.current = isNowConnected;
  }, [conn.isWebSocketConnected, user?.id, scheduleDeferredSyncBurst]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (!user?.id) return;
      if (state === 'active') {
        const bgDurationMs =
          lastBackgroundAtRef.current !== null
            ? Math.max(0, Date.now() - lastBackgroundAtRef.current)
            : 0;
        lastBackgroundAtRef.current = null;
        // 立刻唤醒后台可能已进入长退避或半开态的 Convex WebSocket
        nudgeConvexOnForeground(bgDurationMs);
        scheduleDeferredSyncBurst(user.id, { bgDurationMs });
      } else if (state === 'background' || state === 'inactive') {
        if (lastBackgroundAtRef.current === null) {
          lastBackgroundAtRef.current = Date.now();
        }
        cancelDeferredSync();
        retryHealthV2PendingSync();
        void flushMediaCacheIndex();
        void flushAvatarDiskCacheIndex();
      }
    });
    return () => sub.remove();
  }, [user?.id, scheduleDeferredSyncBurst, cancelDeferredSync]);

  return null;
}

/**
 * 全局来电监听弹窗（无论停留在首页/健康/影院/个人页，好友来电 50ms 内弹出接听）
 * - 使用非 `<Modal>` 顶级浮层（asOverlay），避免在相册/看大图/菜单弹窗打开时被 iOS UIKit 静默丢弃；
 * - 锁存当前已接听来电（`!latchedCall && !isRtcCallActive()`），防止通话中被第三方来电劫持或外呼冲突。
 */
function GlobalIncomingCallOverlay() {
  const { user, isConvexAuthenticated } = useAuth()!;
  const incoming = useQuery(api.calls.getIncomingCall, user && isConvexAuthenticated ? {} : 'skip');
  const [dismissedCallId, setDismissedCallId] = React.useState<string | null>(null);
  const [latchedCall, setLatchedCall] = React.useState<NonNullable<typeof incoming> | null>(null);
  const [prevUserId, setPrevUserId] = React.useState<string | null>(user?.id ?? null);

  const curUserId = user?.id ?? null;
  if (curUserId !== prevUserId) {
    setPrevUserId(curUserId);
    setLatchedCall(null);
    setDismissedCallId(null);
  }
  if (
    !latchedCall &&
    curUserId &&
    incoming &&
    incoming.callId !== dismissedCallId &&
    !isRtcCallActive()
  ) {
    setLatchedCall(incoming);
  }

  const activeCall =
    latchedCall ?? (!isRtcCallActive() && incoming && incoming.callId !== dismissedCallId ? incoming : null);
  if (!user || !activeCall) return null;

  return (
    <ChatCallOverlay
      visible
      asOverlay
      initialKind={activeCall.kind}
      direction="incoming"
      peerId={activeCall.callerId}
      peerName={activeCall.callerName}
      incomingCallId={activeCall.callId}
      incomingChannelName={activeCall.channelName}
      onHangup={() => {
        setDismissedCallId(activeCall.callId);
        setLatchedCall(null);
      }}
    />
  );
}

/**
 * 配置错误页（纯展示，不依赖任何 Provider / 导航 / 主题 / 认证上下文）
 * 仅在 Supabase 配置校验失败时渲染，用于替代整棵业务 Provider 树。
 */
/**
 * 安全存储不可用错误页（TASK-P0.2 Batch C）
 *
 * 触发条件：SecureStore 读写失败导致会话无法恢复/持久化。
 * 行为：冻结会话使用（不进入业务页面、不误跳登录页），提供「重试」。
 * 不提供「以明文继续」选项 —— 这是本次加固的核心约束。
 */
interface AuthStorageErrorViewProps {
  code?: string;
  onRetry: AuthContextValue['retrySession'];
  palette: ThemeColors;
}

function AuthStorageErrorView({ code, onRetry, palette }: AuthStorageErrorViewProps) {
  const [retrying, setRetrying] = React.useState(false);
  const handleRetry = async () => {
    setRetrying(true);
    try {
      await onRetry();
    } finally {
      setRetrying(false);
    }
  };
  const bg = palette?.background ?? '#202124';
  const titleColor = palette?.textPrimary ?? '#F5F5F7';
  const bodyColor = palette?.textSecondary ?? '#A6A6AE';
  const isLight = bg.toLowerCase() === '#f2f2f7' || bg.toLowerCase() === '#ffffff';
  const codePillBg = isLight ? 'rgba(60, 60, 67, 0.08)' : 'rgba(255, 255, 255, 0.08)';

  return (
    <View style={[styles.configErrorContainer, { backgroundColor: bg }]}>
      <View style={[styles.errorIconCircle, { backgroundColor: 'rgba(255, 59, 48, 0.14)' }]}>
        <Ionicons name="shield-outline" size={30} color={isLight ? '#FF3B30' : '#FF453A'} />
      </View>
      <Text style={[styles.configErrorTitle, { color: titleColor }]}>无法安全读取登录状态</Text>
      <Text style={[styles.configErrorText, { color: bodyColor }]}>
        设备的安全存储（钥匙串 / Keystore）暂时不可用。为避免以明文保存登录凭证，应用已暂停登录状态的使用。请重试；若持续失败，请重启设备后再试。
      </Text>
      {code ? (
        <View style={[styles.errorCodePill, { backgroundColor: codePillBg }]}>
          <Text style={[styles.configErrorCode, { color: bodyColor }]}>错误码：{code}</Text>
        </View>
      ) : null}
      <Pressable
        onPress={retrying ? undefined : handleRetry}
        disabled={retrying}
        accessibilityRole="button"
        accessibilityLabel={retrying ? '正在重试' : '重试'}
        style={({ pressed }) => [
          styles.retryButtonPill,
          { opacity: retrying ? 0.6 : pressed && Platform.OS === 'ios' ? 0.84 : 1 },
        ]}
      >
        <Text style={styles.retryButtonText}>{retrying ? '正在重试…' : '重试'}</Text>
      </Pressable>
    </View>
  );
}

function ConfigErrorView() {
  return (
    <View style={[styles.configErrorContainer, { backgroundColor: '#202124' }]}>
      <View style={[styles.errorIconCircle, { backgroundColor: 'rgba(255, 149, 0, 0.16)' }]}>
        <Ionicons name="warning-outline" size={30} color="#FF9F0A" />
      </View>
      <Text style={[styles.configErrorTitle, { color: '#F5F5F7' }]}>应用配置异常</Text>
      <Text style={[styles.configErrorText, { color: '#A6A6AE' }]}>
        应用配置异常，暂时无法连接服务。请检查 EXPO_PUBLIC_CONVEX_URL 环境变量配置后重新启动应用。
      </Text>
      <View style={[styles.errorCodePill, { backgroundColor: 'rgba(255, 255, 255, 0.08)' }]}>
        <Text style={[styles.configErrorCode, { color: '#A6A6AE' }]}>
          错误码：CONVEX_URL_MISSING
        </Text>
      </View>
    </View>
  );
}

export default function RootLayout() {
  // 🛡️ 启动期防御：Convex 配置校验失败时，在任何业务 Provider / hook 挂载之前直接拦截。
  if (!isConvexConfigured || !convexClient) {
    return <ConfigErrorView />;
  }

  return (
    <ConvexAuthProvider
      client={convexClient}
      api={convexAuthApi}
      storage={convexSecureStorage}
      ambientSignIns={[]}
    >
      <ThemeProvider>
        <AuthProvider>
          <HealthProvider>
            <CinemaProvider>
              <BrowserSessionProvider>
                <RootNavigation />
              </BrowserSessionProvider>
            </CinemaProvider>
          </HealthProvider>
        </AuthProvider>
      </ThemeProvider>
    </ConvexAuthProvider>
  );
}

const styles = StyleSheet.create({
  configErrorContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  errorIconCircle: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 20,
  },
  configErrorTitle: {
    fontSize: 20,
    fontWeight: '700',
    marginBottom: 12,
    textAlign: 'center',
  },
  configErrorText: {
    fontSize: 14,
    lineHeight: 21,
    textAlign: 'center',
    maxWidth: 360,
  },
  errorCodePill: {
    marginTop: 18,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 12,
  },
  configErrorCode: {
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  retryButtonPill: {
    marginTop: 28,
    height: 48,
    minWidth: 160,
    paddingHorizontal: 36,
    borderRadius: 24,
    backgroundColor: '#007AFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  retryButtonText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '600',
  },
});
// --- END OF FILE src/app/_layout.tsx ---
