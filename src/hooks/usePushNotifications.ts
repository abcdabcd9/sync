// --- START OF FILE src/hooks/usePushNotifications.ts ---
import { useEffect, useRef } from 'react';
import { AppState, DeviceEventEmitter, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { AndroidImportance } from 'expo-notifications';
import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import { api } from '../../convex/_generated/api';
import { convexClient } from '../services/convex';
import { isExpoGoRuntime } from '../services/nativeRuntime';
import { getAppSettingsSnapshot } from './useAppSettings';
import { useAuth } from './useAuth';
import { getActiveChatConvexPeerId } from '../services/agoraChat';
import { isPeerMutedSnapshot } from './chat/useChatPrefs';
import { setPendingNotificationNav, showInAppNotification } from '../services/inAppNotificationBus';
import { readKnownAccounts } from './useAccountSwitcher';

const PUSH_BOUND_STORAGE_KEY = '@sync_remote_push_bound_v1';
let currentNotificationOwnerId: string | null = null;
let currentNotificationOwnerName: string | null = null;
let activeDevicePushToken: string | null = null;
const remotePushBoundUserIds = new Set<string>();
const pushTokenListeners = new Set<(token: string) => void>();
const handledColdStartIds = new Set<string>();
const recentLocalOsDedup = new Map<string, number>();

function persistRemotePushBindings(): void {
  try {
    void AsyncStorage.setItem(
      PUSH_BOUND_STORAGE_KEY,
      JSON.stringify({
        token: activeDevicePushToken,
        userIds: Array.from(remotePushBoundUserIds),
      }),
    );
  } catch {}
}

// 冷启动即刻水合上次持久化的远程推送绑定记录，避免首帧切后台时误触发双重系统通知
void AsyncStorage.getItem(PUSH_BOUND_STORAGE_KEY)
  .then((raw) => {
    if (!raw) return;
    const parsed = JSON.parse(raw) as { token?: string | null; userIds?: string[] } | null;
    if (parsed?.token && !activeDevicePushToken) {
      activeDevicePushToken = parsed.token;
    }
    if (Array.isArray(parsed?.userIds)) {
      for (const uid of parsed.userIds) {
        if (typeof uid === 'string' && uid) remotePushBoundUserIds.add(uid);
      }
    }
  })
  .catch(() => {});

export function getActiveDevicePushToken(): string | null {
  return activeDevicePushToken;
}

export function subscribeActiveDevicePushToken(listener: (token: string) => void): () => void {
  pushTokenListeners.add(listener);
  if (activeDevicePushToken) {
    try {
      listener(activeDevicePushToken);
    } catch {}
  }
  return () => {
    pushTokenListeners.delete(listener);
  };
}

export function hasRegisteredRemotePushForUser(userId: string | null | undefined): boolean {
  if (!activeDevicePushToken) return false;
  if (!userId) return true;
  return remotePushBoundUserIds.has(userId);
}

export function markRemotePushBoundForUser(userId: string): void {
  if (userId) {
    remotePushBoundUserIds.add(userId);
    persistRemotePushBindings();
  }
}

export function clearRemotePushBoundForUser(userId: string | null | undefined): void {
  if (userId) {
    remotePushBoundUserIds.delete(userId);
    persistRemotePushBindings();
  }
}

export function shouldSkipDuplicateLocalOsNotification(key: string): boolean {
  const now = Date.now();
  for (const [k, ts] of recentLocalOsDedup.entries()) {
    if (now - ts > 5000) recentLocalOsDedup.delete(k);
  }
  const prev = recentLocalOsDedup.get(key);
  if (prev !== undefined && now - prev <= 5000) {
    return true;
  }
  recentLocalOsDedup.set(key, now);
  return false;
}

Notifications.setNotificationHandler({
  handleNotification: async (notification) => {
    // 位于软件内（前台）时一律不弹系统级通知弹窗，交由软件内顶部 Liquid Glass 横幅展示
    if (AppState.currentState === 'active') {
      return {
        shouldShowBanner: false,
        shouldShowList: false,
        shouldPlaySound: false,
        shouldSetBadge: false,
      };
    }
    const s = getAppSettingsSnapshot();
    const data = (notification?.request?.content?.data ?? {}) as PushNotificationData;
    const isCall = data?.type === 'call';
    const isHealth = data?.type === 'health';
    if (!isCall && s.notifyMessage === false) {
      return {
        shouldShowBanner: false,
        shouldShowList: false,
        shouldPlaySound: false,
        shouldSetBadge: false,
      };
    }
    if (isHealth && s.notifyPartner === false) {
      return {
        shouldShowBanner: false,
        shouldShowList: false,
        shouldPlaySound: false,
        shouldSetBadge: false,
      };
    }
    if (data?.type === 'chat' && data?.targetId) {
      const isForCurrentAccount = !data?.recipientId || data.recipientId === currentNotificationOwnerId;
      if (isForCurrentAccount) {
        const activePeer = getActiveChatConvexPeerId();
        if (
          (activePeer && activePeer === data.targetId) ||
          isPeerMutedSnapshot(currentNotificationOwnerId, data.targetId)
        ) {
          return {
            shouldShowBanner: false,
            shouldShowList: false,
            shouldPlaySound: false,
            shouldSetBadge: false,
          };
        }
      }
    }
    return {
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: isCall || s.notifySound !== false,
      shouldSetBadge: false,
    };
  },
});

interface PushNotificationData {
  type?: string;
  targetId?: string;
  targetName?: string;
  roomId?: string;
  recipientId?: string;
  recipientName?: string;
}

/**
 * 触发聊天消息提醒：
 * - 软件位于前台时：弹出软件内顶部 Liquid Glass 横幅（不弹系统通知）；
 * - 软件位于后台/锁屏时：触发系统级本地通知（多账号设备自动标注接收账号，国内无谷歌安卓同样 0 延迟弹窗）。
 */
export async function presentLocalChatNotification(opts: {
  title: string;
  body: string;
  targetId: string;
  targetName?: string;
}): Promise<void> {
  const s = getAppSettingsSnapshot();
  if (s.notifyMessage === false) return;
  if (isPeerMutedSnapshot(currentNotificationOwnerId, opts.targetId)) return;
  const activePeer = getActiveChatConvexPeerId();
  if (activePeer && activePeer === opts.targetId) return;

  const displayBody = s.messagePreview === false ? '发来一条新消息' : (opts.body || '发来一条新消息');
  const displayTitle = opts.title || '新消息';
  const known = await readKnownAccounts().catch(() => []);
  const isMultiAccount = known.length > 1;
  const recipientId = currentNotificationOwnerId ?? undefined;
  const recipientName = isMultiAccount ? (currentNotificationOwnerName || undefined) : undefined;

  if (AppState.currentState === 'active') {
    showInAppNotification({
      type: 'chat',
      title: displayTitle,
      body: displayBody,
      targetId: opts.targetId,
      targetName: opts.targetName || displayTitle,
      recipientId,
      recipientName,
    });
    return;
  }

  // 若本机已成功注册 APNs / FCM 远程推送令牌，后台/锁屏系统弹窗已由 Convex 服务端直达，
  // 跳过重复的本地 scheduleNotificationAsync，根治“发 1 条弹 2 条 / 发 2 条弹 4 条”的双重弹窗问题；
  // 仅国内无谷歌框架安卓（未注册远程 Push Token）才启用本地系统通知兜底。
  if (hasRegisteredRemotePushForUser(currentNotificationOwnerId)) {
    return;
  }
  const dedupKey = `${recipientId ?? ''}:${opts.targetId}:${displayBody.trim()}`;
  if (shouldSkipDuplicateLocalOsNotification(dedupKey)) {
    return;
  }

  try {
    await Notifications.scheduleNotificationAsync({
      content: {
        title: recipientName ? `${displayTitle} · 发给 ${recipientName}` : displayTitle,
        body: displayBody,
        sound: s.notifySound !== false,
        data: {
          type: 'chat',
          targetId: opts.targetId,
          targetName: opts.targetName || displayTitle,
          ...(recipientId ? { recipientId } : {}),
          ...(recipientName ? { recipientName } : {}),
        },
      },
      trigger: null,
    });
  } catch {
    // 权限未授予或模拟环境静默忽略
  }
}

export function usePushNotifications(): void {
  const { user, isAuthLoading, switchAccount } = useAuth()!;
  const router = useRouter();

  const notificationListener = useRef<{ remove: () => void } | undefined>(undefined);
  const responseListener = useRef<{ remove: () => void } | undefined>(undefined);
  const registeredUserIdRef = useRef<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const userId = user?.id ?? null;
  const userNick =
    (typeof user?.user_metadata?.nickname === 'string' && user.user_metadata.nickname.trim()) ||
    (typeof user?.user_metadata?.sync_id === 'string' && user.user_metadata.sync_id.trim()) ||
    '';

  useEffect(() => {
    currentNotificationOwnerId = userId;
    currentNotificationOwnerName = userNick || null;
    let cancelled = false;

    const pushRouteFromData = (data: PushNotificationData) => {
      if (data.type === 'chat' && data.targetId) {
        const name = typeof data.targetName === 'string' ? data.targetName.trim() : '';
        router.push({
          pathname: '/chat_room',
          params: { targetId: data.targetId, targetName: name },
        });
      } else if (data.type === 'friend_request') {
        router.push('/chat/contacts');
      } else if (data.type === 'cinema') {
        if (data.roomId) {
          router.push({ pathname: '/cinema', params: { roomId: data.roomId } });
        } else {
          router.push('/cinema');
        }
      } else if (data.type === 'health') {
        router.push('/health');
      } else if (data.type === 'call') {
        router.push('/(tabs)/chat');
      }
    };

    const navigateFromData = (data: PushNotificationData | null | undefined) => {
      if (!data) return;
      // 点击发给本机其他账号的系统推送（即使当前处于登出态）：登记待跳转目标并免密切号，待 RootNavigation 遮罩撤除后原子直达，彻底消除 60ms 覆盖竞态
      if (data.recipientId && data.recipientId !== userId) {
        setPendingNotificationNav({
          recipientId: data.recipientId,
          type: data.type,
          targetId: data.targetId,
          targetName: data.targetName,
          roomId: data.roomId,
        });
        void switchAccount(data.recipientId, { waitForOnlineMs: 4000 }).then((res) => {
          if (!mountedRef.current) return;
          if (!res.ok) {
            setPendingNotificationNav(null);
            router.push('/settings/accounts');
          }
        });
        return;
      }
      pushRouteFromData(data);
    };

    const ensurePushTokenRegistered = () => {
      if (!userId || registeredUserIdRef.current === userId) return;
      if (!convexClient?.connectionState().isWebSocketConnected) return;
      const targetUid = userId;
      registerForPushNotificationsAsync()
        .then(async (token) => {
          if (
            cancelled ||
            !token ||
            typeof token !== 'string' ||
            token.trim() === '' ||
            !convexClient ||
            !convexClient.connectionState().isWebSocketConnected
          ) {
            return;
          }
          await Promise.race([
            convexClient.mutation(api.users.savePushToken, { expoPushToken: token }),
            new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error('SAVE_PUSH_TOKEN_TIMEOUT')), 8000),
            ),
          ]);
          if (!cancelled) {
            // 若本机 Push Token 发生轮换，必须清空旧绑定集合以触发所有副号重新上报新 Token
            if (activeDevicePushToken && activeDevicePushToken !== token) {
              remotePushBoundUserIds.clear();
            }
            activeDevicePushToken = token;
            remotePushBoundUserIds.add(targetUid);
            persistRemotePushBindings();
            registeredUserIdRef.current = targetUid;
            for (const fn of pushTokenListeners) {
              try {
                fn(token);
              } catch {}
            }
          }
        })
        .catch((err) => {
          if (!cancelled) {
            console.warn('⚠️ 获取/保存 Push Token 失败:', (err as { message?: string } | null)?.message ?? err);
          }
        });
    };

    if (!userId) {
      registeredUserIdRef.current = null;
    } else {
      ensurePushTokenRegistered();
    }

    const reconnectSub = DeviceEventEmitter.addListener('SYNC_NETWORK_RECONNECTED', () => {
      ensurePushTokenRegistered();
    });

    // 冷启动点推送恢复跳转（等待首屏鉴权稳定后再消费，支持退登状态下直切已保存副号）
    if (!isAuthLoading) {
      Notifications.getLastNotificationResponseAsync()
        .then((last) => {
          if (cancelled || !last) return;
          const nid = last.notification.request.identifier;
          if (nid && handledColdStartIds.has(nid)) return;
          if (nid) handledColdStartIds.add(nid);
          const data = last.notification.request.content.data as PushNotificationData | null | undefined;
          navigateFromData(data);
        })
        .catch(() => {});
    }

    notificationListener.current = Notifications.addNotificationReceivedListener((notification) => {
      // 仅在软件位于前台时，将远程推送转为软件内 Liquid Glass 顶部横幅（避免弹出系统通知）
      if (AppState.currentState !== 'active') return;
      const content = notification?.request?.content;
      const data = (content?.data ?? {}) as PushNotificationData;
      // 来电由 GlobalIncomingCallOverlay 实时弹窗接管，不重复弹横幅
      if (data?.type === 'call') return;

      const s = getAppSettingsSnapshot();
      if (s.notifyMessage === false) return;
      if (data?.type === 'health' && s.notifyPartner === false) return;

      const isForCurrentAccount = !data?.recipientId || data.recipientId === userId;
      if (isForCurrentAccount && data?.type === 'chat' && data?.targetId) {
        const activePeer = getActiveChatConvexPeerId();
        if (
          (activePeer && activePeer === data.targetId) ||
          isPeerMutedSnapshot(currentNotificationOwnerId, data.targetId)
        ) {
          return;
        }
      }

      const rawType = data?.type;
      const bannerType =
        rawType === 'chat' || rawType === 'friend_request' || rawType === 'cinema' || rawType === 'health'
          ? rawType
          : 'system';
      const rawTitle =
        (typeof data?.targetName === 'string' && data.targetName.trim()) ||
        (typeof content?.title === 'string' ? content.title.split(' · 发给 ')[0]?.trim() : '') ||
        'Sync 提醒';
      const rawBody = typeof content?.body === 'string' ? content.body.trim() : '';
      const body =
        bannerType === 'chat' && s.messagePreview === false
          ? '发来一条新消息'
          : rawBody || '你有一条新通知';

      showInAppNotification({
        type: bannerType,
        title: rawTitle,
        body,
        targetId: data?.targetId,
        targetName: data?.targetName || rawTitle,
        roomId: data?.roomId,
        recipientId: data?.recipientId,
        recipientName: data?.recipientName,
      });
    });

    responseListener.current = Notifications.addNotificationResponseReceivedListener((response) => {
      const nid = response.notification.request.identifier;
      if (nid) handledColdStartIds.add(nid);
      const data = response.notification.request.content.data as PushNotificationData | null | undefined;
      navigateFromData(data);
    });

    return () => {
      cancelled = true;
      reconnectSub.remove();
      notificationListener.current?.remove();
      responseListener.current?.remove();
    };
  }, [userId, userNick, isAuthLoading, router, switchAccount]);
}

async function registerForPushNotificationsAsync(): Promise<string | null> {
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('default', {
      name: '消息通知',
      importance: AndroidImportance.MAX,
      vibrationPattern: [0, 250, 250, 250],
      lightColor: '#FF231F7C',
    });
    await Notifications.setNotificationChannelAsync('incoming_call', {
      name: '语音与视频来电',
      importance: AndroidImportance.MAX,
      vibrationPattern: [0, 500, 300, 500],
      lightColor: '#34C759',
    });
  }

  if (!Device.isDevice) {
    return null;
  }

  // Expo SDK 53+ 起 Android Expo Go 不再支持远程 FCM Token，提前静默跳过避免控制台报错；
  // iOS Expo Go 与所有 Dev Build / 正式版正常注册推送。
  if (isExpoGoRuntime() && Platform.OS === 'android') {
    return null;
  }

  const { status: existingStatus } = await Notifications.getPermissionsAsync();
  let finalStatus = existingStatus;
  if (existingStatus !== 'granted') {
    const { status } = await Notifications.requestPermissionsAsync();
    finalStatus = status;
  }
  if (finalStatus !== 'granted') {
    return null;
  }

  const projectId = Constants?.expoConfig?.extra?.eas?.projectId ?? Constants?.easConfig?.projectId;
  if (!projectId) {
    return null;
  }

  try {
    const res = await Notifications.getExpoPushTokenAsync({ projectId });
    return res.data;
  } catch (e) {
    console.warn('⚠️ 获取 Expo Push Token 失败（国内无谷歌框架安卓将自动使用 Agora 本地通知）:', (e as { message?: string } | null)?.message ?? e);
    return null;
  }
}
// --- END OF FILE src/hooks/usePushNotifications.ts ---
