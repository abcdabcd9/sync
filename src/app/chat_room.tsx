// --- START OF FILE src/app/chat_room.tsx ---
import type { ChatRoomParams } from '../types/navigation';
import React, { useState, useEffect, useCallback, useSyncExternalStore } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery } from 'convex/react';
import { useAppTheme } from '../context/ThemeContext';
import { useAuth } from '../hooks/useAuth';
import { StatusBar } from 'expo-status-bar';
import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { convexClient } from '../services/convex';
import { getCachedFriendSync } from '../hooks/chat/useChatList';
import {
  clearPendingChatLocation,
  getPendingChatLocation,
  subscribePendingChatLocation,
} from '../utils/location';
import ChatRoomInner from '../components/ChatRoomInner';
import { chatColors } from '../components/chat/chatDesign';

// 🔒 无效标题黑名单：空 / 纯数字 / 通用占位词，一律视为「需要自我修复」
const INVALID_TITLE_TOKENS = new Set(['聊天', '新消息', 'TA', 'ta', 'Ta', '未知用户', '用户', 'undefined', 'null']);
const isInvalidTitle = (v: string | undefined) => {
  if (typeof v !== 'string') return true;
  const s = v.trim();
  if (!s) return true;
  if (/^\d+$/.test(s)) return true; // 纯数字（如 '1'）
  return INVALID_TITLE_TOKENS.has(s);
};

const pickDisplayName = (row: { nickname?: string | null; username?: string | null } | null) => {
  const nick = typeof row?.nickname === 'string' ? row.nickname.trim() : '';
  if (!isInvalidTitle(nick)) return nick;

  const uname = typeof row?.username === 'string' ? row.username.trim() : '';
  if (uname) {
    const localPart = uname.includes('@') ? uname.split('@')[0]! : uname;
    if (!isInvalidTitle(localPart)) return localPart;
  }
  return null;
};

export default function ChatRoomScreen() {
  const { isDark } = useAppTheme();
  const chatTheme = isDark ? chatColors.dark : chatColors.light;
  const router = useRouter();
  const { user, isConvexAuthenticated } = useAuth()!;
  const { targetId, targetName, locLat, locLng, locLabel } = useLocalSearchParams<
    Partial<ChatRoomParams> & { locLat?: string; locLng?: string; locLabel?: string }
  >();

  // 实时订阅好友列表，修改备注/对方改昵称后聊天室顶部标题无需返回立即生效
  const liveFriends = useQuery(
    api.friends.listFriends,
    user && isConvexAuthenticated && targetId ? {} : 'skip',
  );
  const liveFriend = liveFriends?.find((f) => f.id === targetId) ?? null;
  const cachedFriend = getCachedFriendSync(user?.id, targetId);
  const liveFriendUsername = (liveFriend?.username ?? cachedFriend?.username ?? '').trim();
  const cleanLiveUsername = liveFriendUsername.includes('@')
    ? liveFriendUsername.split('@')[0]!
    : liveFriendUsername;
  const liveFriendTitle =
    liveFriend?.remark?.trim() ||
    liveFriend?.nickname?.trim() ||
    cachedFriend?.remark?.trim() ||
    cachedFriend?.nickname?.trim() ||
    cleanLiveUsername ||
    '';

  // 订阅来自 /chat/location 的一次性内存位置回传（校验当前账号归属 + router.back() 零压栈重复）
  const slotLocation = useSyncExternalStore(
    subscribePendingChatLocation,
    () => getPendingChatLocation(targetId, user?.id ?? null),
    () => null,
  );
  const handleLocationConsumed = useCallback(() => {
    if (targetId) clearPendingChatLocation(targetId);
  }, [targetId]);

  // 标题自我修复：路由参数无效时，按 targetId 反查 profiles 拿真实昵称
  const [fetchedTitle, setFetchedTitle] = useState<{ id: string; name: string } | null>(null);

  useEffect(() => {
    if (!isInvalidTitle(targetName) || !targetId || !user) {
      return undefined;
    }

    let cancelled = false;
    (async () => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      try {
        if (!convexClient || !convexClient.connectionState().isWebSocketConnected) {
          if (!cancelled) setFetchedTitle({ id: targetId, name: '' });
          return;
        }
        const rows = await Promise.race([
          convexClient.query(api.users.getProfilesByIds, {
            ids: [targetId as Id<'users'>],
          }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('TITLE_LOOKUP_TIMEOUT')), 6000);
          }),
        ]);
        const data = rows?.[0] ?? null;

        if (cancelled) return;
        if (!data) {
          setFetchedTitle({ id: targetId, name: '' });
          return;
        }
        setFetchedTitle({ id: targetId, name: pickDisplayName(data) || '' });
      } catch {
        if (!cancelled) setFetchedTitle({ id: targetId, name: '' });
      } finally {
        if (timer) clearTimeout(timer);
      }
    })();

    return () => { cancelled = true; };
  }, [targetId, targetName, user]);

  // 最终展示名：实时好友备注/昵称优先，其次参数与异步反查，仍为空则用中性占位
  const resolvedName = liveFriendTitle
    ? liveFriendTitle
    : !isInvalidTitle(targetName)
      ? targetName!
      : fetchedTitle && fetchedTitle.id === targetId
        ? fetchedTitle.name
        : '';
  const displayName = resolvedName || '好友';

  return (
    <View style={{ flex: 1, backgroundColor: chatTheme.pageBg }}>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      <ChatRoomInner
        targetId={targetId!}
        targetName={displayName}
        isTabletMode={false}
        pendingLocation={
          slotLocation
            ? {
                lat: slotLocation.lat,
                lng: slotLocation.lng,
                label: slotLocation.label,
                nonce: slotLocation.nonce,
              }
            : locLat && locLng
              ? { lat: locLat, lng: locLng, label: locLabel || `${locLat}, ${locLng}` }
              : null
        }
        onLocationConsumed={handleLocationConsumed}
        onBack={() => router.back()}
      />
    </View>
  );
}
// --- END OF FILE src/app/chat_room.tsx ---
