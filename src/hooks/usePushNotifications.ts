// --- START OF FILE src/hooks/usePushNotifications.ts ---
import { useEffect, useRef } from 'react';
import { Platform } from 'react-native';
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

let currentNotificationOwnerId: string | null = null;
const handledColdStartIds = new Set<string>();

Notifications.setNotificationHandler({
  handleNotification: async (notification) => {
    const s = getAppSettingsSnapshot();
    const data = (notification?.request?.content?.data ?? {}) as PushNotificationData;
    const isCall = data?.type === 'call';
    if (!isCall && s.notifyMessage === false) {
      return {
        shouldShowBanner: false,
        shouldShowList: false,
        shouldPlaySound: false,
        shouldSetBadge: false,
      };
    }
    if (data?.type === 'chat' && data?.targetId) {
      // 当前正停留在与该好友的聊天室里，或该好友已设消息免打扰：静默抑制前台横幅与铃声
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
}

/**
 * 触发本机系统级本地通知（用于 Agora Chat 长连接收到消息时——国内无谷歌安卓 0 延迟弹窗响铃）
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
  try {
    await Notifications.scheduleNotificationAsync({
      content: {
        title: opts.title || '新消息',
        body: s.messagePreview === false ? '发来一条新消息' : (opts.body || '发来一条新消息'),
        sound: s.notifySound === false ? undefined : 'default',
        data: {
          type: 'chat',
          targetId: opts.targetId,
          targetName: opts.targetName || opts.title || '',
        },
      },
      trigger: null,
    });
  } catch {
    // 权限未授予或模拟环境静默忽略
  }
}

export function usePushNotifications(): void {
  const { user } = useAuth()!;
  const router = useRouter();

  const notificationListener = useRef<{ remove: () => void } | undefined>(undefined);
  const responseListener = useRef<{ remove: () => void } | undefined>(undefined);
  const registeredUserIdRef = useRef<string | null>(null);

  const userId = user?.id ?? null;

  useEffect(() => {
    currentNotificationOwnerId = userId;
    let cancelled = false;

    const navigateFromData = (data: PushNotificationData | null | undefined) => {
      if (!data) return;
      if (data.type === 'chat' && data.targetId) {
        const name = typeof data.targetName === 'string' ? data.targetName.trim() : '';
        router.push({
          pathname: '/chat_room',
          params: { targetId: data.targetId, targetName: name },
        });
      } else if (data.type === 'friend_request') {
        router.push('/chat/contacts');
      } else if (data.type === 'cinema') {
        router.push('/cinema');
      } else if (data.type === 'health') {
        router.push('/health');
      } else if (data.type === 'call') {
        // 全局 GlobalIncomingCallOverlay 会自动弹出实时来电；切回聊天 Tab 兜底
        router.push('/(tabs)/chat');
      }
    };

    if (!userId) {
      registeredUserIdRef.current = null;
    } else if (registeredUserIdRef.current !== userId) {
      const targetUid = userId;
      registerForPushNotificationsAsync()
        .then(async (token) => {
          if (cancelled || !token || typeof token !== 'string' || token.trim() === '' || !convexClient) {
            return;
          }
          await convexClient.mutation(api.users.savePushToken, { expoPushToken: token });
          if (!cancelled) {
            registeredUserIdRef.current = targetUid;
          }
        })
        .catch((err) => {
          if (!cancelled) {
            console.warn('⚠️ 获取/保存 Push Token 失败:', (err as { message?: string } | null)?.message ?? err);
          }
        });
    }

    // 冷启动点推送恢复跳转（每个通知 identifier 仅消费一次）
    if (userId) {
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

    notificationListener.current = Notifications.addNotificationReceivedListener(() => {
      // 前台通知已由 setNotificationHandler 展示
    });

    responseListener.current = Notifications.addNotificationResponseReceivedListener((response) => {
      const nid = response.notification.request.identifier;
      if (nid) handledColdStartIds.add(nid);
      const data = response.notification.request.content.data as PushNotificationData | null | undefined;
      navigateFromData(data);
    });

    return () => {
      cancelled = true;
      notificationListener.current?.remove();
      responseListener.current?.remove();
    };
  }, [userId, router]);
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
      sound: 'default',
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
