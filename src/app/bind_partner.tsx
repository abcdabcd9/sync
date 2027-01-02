// --- START OF FILE src/app/bind_partner.tsx ---
import { getCachedFriendsListSync, type FriendProfile } from '../hooks/chat/useChatList';
import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { Platform, View, Text, StyleSheet, FlatList, Pressable, Alert, Modal, ScrollView, useWindowDimensions } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import * as Haptics from 'expo-haptics';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { StatusBar } from 'expo-status-bar';

import { useAppTheme } from '../context/ThemeContext';
import { useAuth } from '../hooks/useAuth';
import { useHealthData } from '../hooks/useHealthData';
import { getHealthPrefsSync, setHealthPrefsSync } from '../hooks/health/useHealthPrefsStore';
import { buildProfileCacheKey } from '../hooks/profile/useProfileCache';
import { getHomePartnerCardSync } from '../services/coldStartHydration';
import { useConvexAuth, useQuery } from 'convex/react';
import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { convexClient } from '../services/convex';
import { sendAgoraChatMessage } from '../services/agoraChat';
import {
  enqueueOutboxOp,
  useOutboxAllFriendMetaOverlay,
  useOutboxPartnerAuthOverlay,
} from '../services/offlineOutbox';
import { sendPushNotification } from '../services/pushService';
import FigmaSwitch from '../components/ui/FigmaSwitch';
import GlassSurface from '../components/ui/GlassSurface';
import SemanticIcon from '../components/ui/SemanticIcon';
import { ConversationListSkeleton } from '../components/ui/SkeletonPresets';
import { getDeviceLayout } from '../components/ui/adaptiveLayout';
import { useSharedTypography } from '../components/ui/sharedTypography';
import ChatAvatar from '../components/chat/ChatAvatar';
import {
  getProfileLayoutGeometry,
  profileColors,
  profileType,
} from '../components/profile/profileDesign';

const PARTNER_SHARING_MODULES: readonly { key: string; label: string }[] = [
  { key: 'activity', label: '步数与活动' },
  { key: 'sleep', label: '睡眠' },
  { key: 'water', label: '饮水' },
  { key: 'diet', label: '饮食' },
  { key: 'body', label: '身体测量' },
  { key: 'mental', label: '心理健康' },
  { key: 'habits', label: '生活习惯' },
  { key: 'medication', label: '用药' },
  { key: 'cycle', label: '经期管理' },
];

const DEFAULT_SHARING_PERMS: Record<string, boolean> = {
  water: false,
  diet: false,
  activity: false,
  sleep: false,
  body: false,
  mental: false,
  habits: false,
  medication: false,
  cycle: false,
};

interface PendingPartnerInviteItem {
  inviteId?: string;
  peerId: string;
  peerName: string;
  peerAvatarUrl?: string | null;
  clientMsgId?: string | null;
  createdAt?: number;
}

interface PartnerPageMemoryEntry {
  friends: FriendProfile[];
  boundPartnerId: string | null;
  outgoingInvite: PendingPartnerInviteItem | null;
  incomingInvites: PendingPartnerInviteItem[];
  sharingPerms: Record<string, boolean>;
}

const partnerPageMemoryCache = new Map<string, PartnerPageMemoryEntry>();

/** 删除好友或注销账号时同步清理搭子关系页模块级内存缓存，防止返回瞬间闪现已删好友 */
export function prunePartnerPageMemory(userId: string | null | undefined, friendId?: string): void {
  if (!userId) return;
  if (!friendId) {
    partnerPageMemoryCache.delete(userId);
    return;
  }
  const existing = partnerPageMemoryCache.get(userId);
  if (!existing) return;
  partnerPageMemoryCache.set(userId, {
    ...existing,
    friends: existing.friends.filter((f) => f.id !== friendId),
    boundPartnerId: existing.boundPartnerId === friendId ? null : existing.boundPartnerId,
    outgoingInvite: existing.outgoingInvite?.peerId === friendId ? null : existing.outgoingInvite,
    incomingInvites: existing.incomingInvites.filter((inv) => inv.peerId !== friendId),
  });
}

interface PartnerIdentity { userId: string | null; epoch: number }
interface PartnerPageData {
  friends: FriendProfile[];
  boundPartnerId: string | null;
  loading: boolean;
}
type RunForIdentity = <Result>(snapshot: PartnerIdentity, fn: () => Result) => Result | undefined;
type CommitPartnerPage = (snapshot: PartnerIdentity, patch: Partial<PartnerPageData>) => boolean;

export default function BindPartnerScreen() {
  const { colors: palette } = useAppTheme();
  const router = useRouter();
  const { user, authEpoch } = useAuth()!; // This page mounts inside AuthProvider.
  const { isAuthenticated: isConvexAuthenticated } = useConvexAuth();
  const { refreshPartner, partnerId: globalPartnerId } = useHealthData()!; // This page mounts inside HealthProvider.

  const initialMem = user?.id ? partnerPageMemoryCache.get(user.id) : undefined;
  const preloadedFriends = user?.id ? getCachedFriendsListSync(user.id) : null;
  const preloadedPartnerCard = getHomePartnerCardSync(user?.id);
  const preloadedHealthPrefs = getHealthPrefsSync(user?.id);
  const friendMetaOverlays = useOutboxAllFriendMetaOverlay(user?.id);

  const [friends, setFriends] = useState<FriendProfile[]>(
    () => initialMem?.friends ?? preloadedFriends ?? [],
  );
  const [boundPartnerId, setBoundPartnerId] = useState<string | null>(
    () => initialMem?.boundPartnerId ?? globalPartnerId ?? preloadedPartnerCard?.partnerId ?? null,
  );
  const [loading, setLoading] = useState(() => !initialMem && !preloadedFriends);
  const [stateOwnerKey, setStateOwnerKey] = useState(`${user?.id ?? ''}::${authEpoch}`);
  const [pendingInvite, setPendingInvite] = useState<PendingPartnerInviteItem | null>(
    () => initialMem?.outgoingInvite ?? null,
  );
  const [incomingInvites, setIncomingInvites] = useState<PendingPartnerInviteItem[]>(
    () => initialMem?.incomingInvites ?? [],
  );
  const [sharingModalVisible, setSharingModalVisible] = useState(false);
  const [sharingPerms, setSharingPerms] = useState<Record<string, boolean>>(
    () => initialMem?.sharingPerms ?? { ...DEFAULT_SHARING_PERMS, ...preloadedHealthPrefs.sharingPerms },
  );

  // 实时订阅云端待处理搭子邀请、个人资料与好友列表（零轮询，对方删好友/改备注/换头像毫秒级同步）
  const livePendingInvites = useQuery(
    api.friends.listPendingPartnerInvites,
    user?.id && isConvexAuthenticated ? {} : 'skip',
  );
  const liveMe = useQuery(
    api.users.getMe,
    user?.id && isConvexAuthenticated ? {} : 'skip',
  );
  const liveFriendsQuery = useQuery(
    api.friends.listFriends,
    user?.id && isConvexAuthenticated ? {} : 'skip',
  );

  useEffect(() => {
    if (!user?.id || !Array.isArray(liveFriendsQuery)) return;
    const mapped: FriendProfile[] = liveFriendsQuery.map((f) => ({
      id: f.id,
      username: f.username,
      nickname: f.nickname,
      sync_id: f.syncId,
      avatar_url: f.avatarUrl,
      bio: f.bio ?? null,
      cover_url: f.coverUrl ?? null,
      remark: f.remark ?? undefined,
      isMuted: f.isMuted,
      isBlocked: f.isBlocked,
      hideMyMoments: f.hideMyMoments,
      hideTheirMoments: f.hideTheirMoments,
    }));
    queueMicrotask(() => {
      setFriends(mapped);
      setLoading(false);
    });
  }, [user?.id, liveFriendsQuery]);
  // 供同步读取的镜像（渲染期禁止读写 ref，故仅在 effect 内同步）。
  const pageStateRef = useRef({ ownerKey: stateOwnerKey, friends, boundPartnerId, loading });
  useEffect(() => {
    pageStateRef.current = { ownerKey: stateOwnerKey, friends, boundPartnerId, loading };
  }, [stateOwnerKey, friends, boundPartnerId, loading]);

  // 🛡️ TASK-P0.3 / B3-06 + L4-R1：页面级异步回调的统一身份契约。
  //    本页的 loadData / handleBindPartner / handleUnbind 都包含多次 await
  //    （RPC、profiles 查询、AsyncStorage 读写、refreshPartner）。若用户在
  //    await 期间切号（或同账号新 authEpoch），旧闭包返回后仍会
  //    setBoundPartnerId / setFriends / setLoading / 写缓存 / 发推送 / 弹窗 /
  //    触发成功震动，把 A 的搭子关系与好友列表写进 B 的页面与缓存。
  //
  //    契约（唯一入口，禁止散落 ad-hoc 判断）：
  //      · identityRef  —— 实时身份镜像（供同步读取）
  //      · isIdentityCurrent(snapshot) —— fail-closed 校验
  //      · runIfCurrent(snapshot, fn)  —— 所有「写 state / 写缓存 / 反馈副作用」
  //        必须经由它执行；身份已失效时整体跳过（返回 undefined）。
  //    与 useHealthData 的 originSnapshot 机制同构。
  const identityRef = useRef({ userId: user?.id ?? null, epoch: authEpoch });
  useEffect(() => {
    identityRef.current = { userId: user?.id ?? null, epoch: authEpoch };
  }, [user?.id, authEpoch]);
  const isIdentityCurrent = useCallback((snapshot: PartnerIdentity | null) => {
    const now = identityRef.current;
    return !!snapshot && now.userId === snapshot.userId && now.epoch === snapshot.epoch;
  }, []);
  // 🛡️ L4-R1：副作用统一闸门。身份失效 → 不执行任何写 state / 写缓存 / 反馈。
  //    以 ref 暴露稳定引用，使 loadData effect 的依赖数组保持既有形状
  //    （[user, authEpoch, globalPartnerId, isIdentityCurrent]），
  //    不因新增闸门而改变 effect 重建时机。
  const runIfCurrentRef = useRef<RunForIdentity | null>(null);
  const runIfCurrent = useCallback<RunForIdentity>((snapshot, fn) => {
    if (!isIdentityCurrent(snapshot)) return undefined;
    return fn();
  }, [isIdentityCurrent]);
  // 在 effect 内同步 ref 镜像（渲染期写 ref 会被 react-hooks/refs 判违规）。
  useEffect(() => { runIfCurrentRef.current = runIfCurrent; }, [runIfCurrent]);
  // 🛡️ L4-R2：原子提交闸门 —— 唯一允许写页面数据的入口。
  //    语义：身份已失效 → 整体丢弃（fail-closed，返回 false）；
  //          身份有效 → 以「本次身份」为 ownerKey，把 patch 合并进当前状态，
  //          内容与归属在同一次 setState 中一起落地。
  //    这样「owner 推进」与「内容更新」不可分割：不存在 owner=B 而 friends=A 的
  //    中间态，也不存在内容=B 而 owner=A 的中间态。
  const commitPageStateRef = useRef<CommitPartnerPage | null>(null);
  const commitPageState = useCallback<CommitPartnerPage>((snapshot, patch) => {
    if (!isIdentityCurrent(snapshot)) return false;
    const nextKey = `${snapshot.userId}::${snapshot.epoch}`;
    const prev = pageStateRef.current;
    // 归属不同 → 视为全新会话：未显式提供的字段一律回到安全初值，
    // 绝不把上一账号的 friends / boundPartnerId 带进新账号。
    const sameOwner = prev.ownerKey === nextKey;
    const nextFriends = 'friends' in patch ? patch.friends! : (sameOwner ? prev.friends : []);
    const nextBound = 'boundPartnerId' in patch ? patch.boundPartnerId! : (sameOwner ? prev.boundPartnerId : null);
    const nextLoading = 'loading' in patch ? patch.loading! : (sameOwner ? prev.loading : true);
    // 四个 state 在同一批次内一起落地（React 18 自动批处理），
    // 归属与内容不可分割 —— 不存在 owner 已推进而内容仍是旧账号的可见中间态。
    setStateOwnerKey(nextKey);
    setFriends(nextFriends);
    setBoundPartnerId(nextBound);
    setLoading(nextLoading);
    // 同步更新镜像，使同一 tick 内后续读取（如缓存兜底的 prev 判断）看到最新值。
    pageStateRef.current = { ownerKey: nextKey, friends: nextFriends, boundPartnerId: nextBound, loading: nextLoading };
    return true;
  }, [isIdentityCurrent]);
  useEffect(() => { commitPageStateRef.current = commitPageState; }, [commitPageState]);

  // 🛡️ L4-R2：渲染期派生可见状态。
  //    身份切换的第一次渲染发生在 cleanup effect 之前，此时 friends /
  //    boundPartnerId 仍是上一账号的残留值。这里用「state 所属身份」与
  //    「当前身份」比对，不一致时直接对外呈现安全空值 —— 不依赖后续 useEffect，
  //    首帧即不暴露旧账号内容。
  const ownerKey = `${user?.id ?? ''}::${authEpoch}`;
  const stateIsCurrentOwner = stateOwnerKey === ownerKey;
  const visibleFriends = useMemo(
    () => (stateIsCurrentOwner ? friends : []),
    [stateIsCurrentOwner, friends],
  );
  const visibleBoundPartnerId = stateIsCurrentOwner ? boundPartnerId : null;
  const visibleLoading = stateIsCurrentOwner ? loading : true;

  useEffect(() => {
    if (!user) return;
    // 🛡️ B3-06：捕获本次加载的身份快照，所有 await 之后写回前必须校验。
    const origin = { userId: user!.id, epoch: authEpoch };
    const loadData = async () => {
      // 💾 守护伴侣页本地缓存 key（按用户隔离，切换账号不会串数据）
      const partnerPageCacheKey = `@partner_page_data_${user!.id}`;
      // 💾 全局好友列表缓存 key（与 useChatList 写入的 @friends_list_ 保持一致）
      const globalFriendsCacheKey = `@friends_list_${user!.id}`;
      // 💾 全局会话列表缓存 key（兜底：老版本只写过 @chatList_，其中 friends 字段同样可用）
      const globalChatListCacheKey = `@chatList_${user!.id}`;

      // 1️⃣ 第 0 步：本地缓存优先（零网络，断网也能瞬间显示守护伴侣与好友列表）
      // 🛡️ L4-R1：每一次 await 读取之后、写 React state 之前都必须校验身份。
      //    旧实现只在 RPC 边界校验，缓存读取（可能因磁盘 IO 排队而晚于切号返回）
      //    会把 A 的好友/搭子直接写进 B 的页面。
      let hasLocalData = false;
      // 🛡️ L4-R2：本账号缓存命中后，一次性原子提交「归属 + 好友 + 搭子 + loading」。
      //    归属随内容一起推进到 origin，B 的合法离线缓存因此立即可见（B3-L4-07），
      //    且不会把 A 的残留字段带进 B（归属不同 → 未提供字段回到安全初值）。
      try {
        const cachedRaw = await AsyncStorage.getItem(partnerPageCacheKey);
        if (cachedRaw) {
          const cachedData = JSON.parse(cachedRaw);
          const patch: Partial<PartnerPageData> = {};
          if (cachedData && typeof cachedData === 'object') {
            if (Array.isArray(cachedData.friends) && cachedData.friends.length > 0) {
              patch.friends = cachedData.friends;
              hasLocalData = true;
            }
            if (cachedData.boundPartnerId !== undefined && cachedData.boundPartnerId !== null) {
              patch.boundPartnerId = cachedData.boundPartnerId;
              hasLocalData = true;
            }
            if (cachedData.outgoingInvite && typeof cachedData.outgoingInvite === 'object') {
              runIfCurrentRef.current!(origin, () => setPendingInvite(cachedData.outgoingInvite));
            }
            if (Array.isArray(cachedData.incomingInvites)) {
              runIfCurrentRef.current!(origin, () => setIncomingInvites(cachedData.incomingInvites));
            }
          }
          // 缓存已渲染 → 立刻结束 loading，绝不卡在转圈状态
          patch.loading = false;
          commitPageStateRef.current!(origin, patch);
        }
      } catch (cacheError) {
        console.warn('⚠️ 读取守护伴侣页缓存失败:', (cacheError as { message?: unknown } | null)?.message ?? cacheError);
      }

      // 1️⃣-a 全局伴侣 ID 兜底：页面缓存缺失时，优先复用全局健康上下文已恢复的 partnerId
      //      （useHealthData 的 loadProfile 已从 @user_profile_cache 第 0 帧恢复绑定关系）
      if (globalPartnerId) {
        // 🛡️ L4-R3：兜底判断必须「归属感知」。
        //    旧实现只看 pageStateRef.current.boundPartnerId 是否为空 —— 若上一账号
        //    A 的残留 boundPartnerId 仍非空，B 的合法全局搭子兜底会被直接跳过，
        //    断网时最终显示 null（离线兜底回归）。
        //    正确语义：只有「状态已属于当前 owner 且已有合法绑定」时才不覆盖；
        //    状态仍属于旧 owner 时，旧值不得阻止当前 owner 的合法兜底。
        const stateOwnerKeyNow = pageStateRef.current.ownerKey;
        const currentOwnerKey = `${origin.userId}::${origin.epoch}`;
        const stateBelongsToCurrentOwner = stateOwnerKeyNow === currentOwnerKey;
        const hasCurrentOwnerBinding = stateBelongsToCurrentOwner && !!pageStateRef.current.boundPartnerId;
        if (!hasCurrentOwnerBinding) {
          commitPageStateRef.current!(origin, { boundPartnerId: globalPartnerId });
          hasLocalData = true;
        }
      }

      // 1️⃣-b 全局伴侣 ID 兜底：再读当前账号的 V2 profile 缓存中的 bound_partner_id（零网络）
      //      🆔 B1-D：key 已改为 @user_profile_cache_v2_${user!.id}，不再读取旧全局 key
      const currentOwnerKey = `${origin.userId}::${origin.epoch}`;
      const hasCurrentOwnerBindingNow = () =>
        pageStateRef.current.ownerKey === currentOwnerKey && !!pageStateRef.current.boundPartnerId;
      const hasCurrentOwnerFriendsNow = () =>
        pageStateRef.current.ownerKey === currentOwnerKey && pageStateRef.current.friends.length > 0;
      try {
        const profileCacheKey = buildProfileCacheKey(user!.id);
        const profileRaw = profileCacheKey ? await AsyncStorage.getItem(profileCacheKey) : null;
        if (profileRaw) {
          const cachedProfile = JSON.parse(profileRaw);
          // 缓存归属校验：只认当前登录用户自己的资料，避免换号后串数据
          if (cachedProfile && cachedProfile.id === user!.id && cachedProfile.bound_partner_id) {
            if (!hasCurrentOwnerBindingNow()) {
              commitPageStateRef.current!(origin, { boundPartnerId: cachedProfile.bound_partner_id });
              hasLocalData = true;
            }
          }
        }
      } catch (profileCacheError) {
        console.warn('⚠️ 读取个人资料缓存（伴侣 ID）失败:', (profileCacheError as { message?: unknown } | null)?.message ?? profileCacheError);
      }

      // 1️⃣-c 全局好友列表兜底：页面缓存为空时，复用 @friends_list_${user!.id}
      try {
        const friendsRaw = await AsyncStorage.getItem(globalFriendsCacheKey);
        if (friendsRaw) {
          const cachedFriends = JSON.parse(friendsRaw);
          if (Array.isArray(cachedFriends) && cachedFriends.length > 0) {
            if (!hasCurrentOwnerFriendsNow()) {
              commitPageStateRef.current!(origin, { friends: cachedFriends });
              hasLocalData = true;
            }
          }
        }
      } catch (friendsCacheError) {
        console.warn('⚠️ 读取全局好友列表缓存失败:', (friendsCacheError as { message?: unknown } | null)?.message ?? friendsCacheError);
      }

      // 1️⃣-d 全局会话列表兜底：@chatList_${user!.id} 内同样保存了 friends 数组
      try {
        const chatListRaw = await AsyncStorage.getItem(globalChatListCacheKey);
        if (chatListRaw) {
          const cachedChatList = JSON.parse(chatListRaw);
          if (cachedChatList && Array.isArray(cachedChatList.friends) && cachedChatList.friends.length > 0) {
            if (!hasCurrentOwnerFriendsNow()) {
              commitPageStateRef.current!(origin, { friends: cachedChatList.friends });
              hasLocalData = true;
            }
          }
        }
      } catch (chatListCacheError) {
        console.warn('⚠️ 读取全局会话列表缓存失败:', (chatListCacheError as { message?: unknown } | null)?.message ?? chatListCacheError);
      }

      // 本地已有任何可用数据 → 立刻结束 loading，断网下 0 秒呈现，绝不显示空白页
      if (hasLocalData) {
        commitPageStateRef.current!(origin, { loading: false });
      }

      try {
        if (!convexClient || !convexClient.connectionState().isWebSocketConnected) {
          throw new Error('offline-skip-cloud');
        }
        let loadTimer: ReturnType<typeof setTimeout> | null = null;
        const [me, convexFriends] = await Promise.race([
          Promise.all([
            convexClient.query(api.users.getMe, {}),
            convexClient.query(api.friends.listFriends, {}),
          ]),
          new Promise<never>((_, reject) => {
            loadTimer = setTimeout(() => reject(new Error('PARTNER_LOAD_TIMEOUT')), 8000);
          }),
        ]).finally(() => {
          if (loadTimer) clearTimeout(loadTimer);
        });
        if (!isIdentityCurrent(origin)) return;
        if (me && me.id !== origin.userId) return;
        const currentPartnerId = me?.partnerId ?? null;

        commitPageStateRef.current!(origin, { boundPartnerId: currentPartnerId });

        const nextFriends: FriendProfile[] = (convexFriends ?? []).map((f) => ({
          id: f.id,
          username: f.username,
          nickname: f.nickname,
          sync_id: f.syncId,
          avatar_url: f.avatarUrl,
          bio: f.bio ?? null,
          cover_url: f.coverUrl ?? null,
          remark: f.remark ?? undefined,
          isMuted: f.isMuted,
          isBlocked: f.isBlocked,
          hideMyMoments: f.hideMyMoments,
          hideTheirMoments: f.hideTheirMoments,
        }));
        commitPageStateRef.current!(origin, { friends: nextFriends });

        if (!isIdentityCurrent(origin)) return;
        const prevMem = partnerPageMemoryCache.get(origin.userId);
        partnerPageMemoryCache.set(origin.userId, {
          friends: nextFriends,
          boundPartnerId: currentPartnerId,
          outgoingInvite: prevMem?.outgoingInvite ?? null,
          incomingInvites: prevMem?.incomingInvites ?? [],
          sharingPerms: prevMem?.sharingPerms ?? DEFAULT_SHARING_PERMS,
        });
        try {
          await AsyncStorage.setItem(
            partnerPageCacheKey,
            JSON.stringify({
              friends: nextFriends,
              boundPartnerId: currentPartnerId,
              outgoingInvite: prevMem?.outgoingInvite ?? null,
              incomingInvites: prevMem?.incomingInvites ?? [],
              cachedAt: Date.now(),
            }),
          );
        } catch (writeError) {
          console.warn('⚠️ 写入守护伴侣页缓存失败:', (writeError as { message?: unknown } | null)?.message ?? writeError);
        }

        if (nextFriends.length > 0) {
          try {
            await AsyncStorage.setItem(globalFriendsCacheKey, JSON.stringify(nextFriends));
          } catch (globalWriteError) {
            console.warn('⚠️ 写入全局好友列表缓存失败:', (globalWriteError as { message?: unknown } | null)?.message ?? globalWriteError);
          }
        }
      } catch (e) {
        // 🚨 离线降级：绝不重置 state，保持本地缓存读取到的守护伴侣与好友列表
        console.warn('离线，使用缓存守护伴侣数据');
        console.warn('⚠️ 守护伴侣页云端查询失败:', (e as { message?: unknown } | null)?.message ?? e);
        // 断网时立即结束加载：0 秒呈现全局缓存中的守护伴侣与好友列表，绝不显示空白页
        // 🛡️ L4-R2：catch 分支同样受身份边界约束，旧会话不得改写新会话的 loading。
        //    离线时保留已原子提交的缓存内容（friends / boundPartnerId 不动），
        //    只把 loading 置 false —— B 的合法离线缓存因此正常呈现（B3-L4-07）。
        commitPageStateRef.current!(origin, { loading: false });
      } finally {
        // 🛡️ L4-R2：finally 是最容易被忽略的越界写点，必须同样校验身份
        commitPageStateRef.current!(origin, { loading: false });
      }
    };
    loadData();
    // ⚠️ 依赖 globalPartnerId：全局上下文从 @user_profile_cache 恢复绑定关系后，
    //    需要重新执行一次兜底读取，确保断网进入本页时守护伴侣不丢失
    // 🛡️ B3-06：依赖 authEpoch，同账号新会话必须重新加载并作废旧闭包。
  }, [user, authEpoch, globalPartnerId, isIdentityCurrent]);

  // 实时派生云端待处理搭子邀请（发出/收到），离线或首帧未达时平滑回退到本地持久化态
  const liveOutgoingInvite = useMemo<PendingPartnerInviteItem | null | undefined>(() => {
    if (livePendingInvites === undefined) return undefined;
    const first = livePendingInvites.outgoing?.[0];
    if (!first) return null;
    return {
      inviteId: String(first.inviteId),
      peerId: String(first.peerId),
      peerName: first.peerNickname || first.peerUsername || '好友',
      peerAvatarUrl: first.peerAvatarUrl ?? null,
      clientMsgId: first.clientMsgId ?? null,
      createdAt: first.createdAt,
    };
  }, [livePendingInvites]);

  const liveIncomingInvites = useMemo<PendingPartnerInviteItem[] | undefined>(() => {
    if (livePendingInvites === undefined) return undefined;
    return (livePendingInvites.incoming ?? []).map((inv) => ({
      inviteId: String(inv.inviteId),
      peerId: String(inv.peerId),
      peerName: inv.peerNickname || inv.peerUsername || '好友',
      peerAvatarUrl: inv.peerAvatarUrl ?? null,
      clientMsgId: inv.clientMsgId ?? null,
      createdAt: inv.createdAt,
    }));
  }, [livePendingInvites]);

  const effectiveOutgoingInvite =
    liveOutgoingInvite !== undefined ? liveOutgoingInvite : pendingInvite;
  const effectiveIncomingInvites =
    liveIncomingInvites !== undefined ? liveIncomingInvites : incomingInvites;

  // 实时同步 liveMe.partnerId（例如对方刚刚同意了我的搭子邀请，当前页立即变成已绑定）
  useEffect(() => {
    if (!user?.id || !liveMe) return;
    if (String(liveMe.id) !== user.id) return;
    const livePartner = liveMe.partnerId ? String(liveMe.partnerId) : null;
    const origin = { userId: user.id, epoch: authEpoch };
    if (pageStateRef.current.boundPartnerId !== livePartner) {
      queueMicrotask(() => {
        commitPageStateRef.current?.(origin, { boundPartnerId: livePartner });
        if (livePartner) {
          setPendingInvite(null);
        }
      });
      void refreshPartner(livePartner);
    }
  }, [liveMe, user, authEpoch, refreshPartner]);

  // 云端待处理搭子邀请到达时静默持久化到内存与磁盘（供下次离线/冷启动秒开）
  useEffect(() => {
    if (!user?.id || liveOutgoingInvite === undefined || liveIncomingInvites === undefined) return;
    const prevMem = partnerPageMemoryCache.get(user.id);
    partnerPageMemoryCache.set(user.id, {
      friends: pageStateRef.current.friends.length > 0 ? pageStateRef.current.friends : (prevMem?.friends ?? []),
      boundPartnerId: pageStateRef.current.boundPartnerId,
      outgoingInvite: liveOutgoingInvite,
      incomingInvites: liveIncomingInvites,
      sharingPerms: prevMem?.sharingPerms ?? DEFAULT_SHARING_PERMS,
    });
    AsyncStorage.setItem(
      `@partner_page_data_${user.id}`,
      JSON.stringify({
        friends: pageStateRef.current.friends,
        boundPartnerId: pageStateRef.current.boundPartnerId,
        outgoingInvite: liveOutgoingInvite,
        incomingInvites: liveIncomingInvites,
        cachedAt: Date.now(),
      }),
    ).catch(() => {});
  }, [liveOutgoingInvite, liveIncomingInvites, user]);

  const authOverlay = useOutboxPartnerAuthOverlay(user?.id, visibleBoundPartnerId);

  const effectiveSharingPerms: Record<string, boolean> = (() => {
    if (!authOverlay) return sharingPerms;
    const allowed = new Set(authOverlay.allowedCategories ?? []);
    const next: Record<string, boolean> = {};
    for (const mod of PARTNER_SHARING_MODULES) {
      next[mod.key] = authOverlay.active && allowed.has(mod.key);
    }
    return next;
  })();

  const handleSendPartnerInvite = async (friendId: string, friendName: string) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (visibleBoundPartnerId) {
      Alert.alert('已绑定健康搭子', '请先解除当前的搭子关系，再向其他好友发送邀请。');
      return;
    }
    if (effectiveIncomingInvites.some((inv) => inv.peerId === friendId)) {
      Alert.alert('对方已向你发送邀请', `[${friendName}] 已经向你发送了健康搭子邀请，请直接在上方点击「接受邀请」。`);
      return;
    }
    if (effectiveOutgoingInvite?.peerId === friendId) {
      Alert.alert('已发送邀请', `正在等待 [${friendName}] 接受你的搭子邀请，也可以在聊天中提醒对方确认。`);
      return;
    }
    Alert.alert(
      '发送搭子邀请',
      `确定向 [${friendName}] 发送健康搭子邀请吗？\n对方同意后才会建立搭子关系，健康数据默认不共享。`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '发送邀请',
          onPress: async () => {
            const origin = { userId: user?.id ?? null, epoch: authEpoch };
            if (!isIdentityCurrent(origin) || !convexClient || !origin.userId) return;
            if (!convexClient.connectionState().isWebSocketConnected) {
              Alert.alert('当前处于离线状态', '发送搭子邀请需要联网确认，请恢复网络后重试。');
              return;
            }
            const clientMsgId = `partner_invite_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
            try {
              let inviteTimer: ReturnType<typeof setTimeout> | null = null;
              const res = await Promise.race([
                convexClient.mutation(api.friends.sendPartnerInvite, {
                  targetUserId: friendId as Id<'users'>,
                  clientMsgId,
                }),
                new Promise<never>((_, reject) => {
                  inviteTimer = setTimeout(() => reject(new Error('发送邀请超时，请检查网络后重试')), 8000);
                }),
              ]).finally(() => {
                if (inviteTimer) clearTimeout(inviteTimer);
              });
              if (!isIdentityCurrent(origin)) return;
              if (res?.status === 'already_bound') {
                commitPageStateRef.current!(origin, { boundPartnerId: friendId });
                await refreshPartner(friendId);
                return;
              }
            } catch (err) {
              if (!isIdentityCurrent(origin)) return;
              const msg =
                (err as { data?: { message?: string }; message?: string } | null)?.data?.message ??
                (err as { message?: string } | null)?.message ??
                '请检查网络后重试';
              runIfCurrentRef.current!(origin, () => {
                Alert.alert('发送邀请失败', msg);
              });
              return;
            }

            // 同步发送聊天卡片邀请，便于对方在聊天室直接点击「接受」或「拒绝」
            await sendAgoraChatMessage(origin.userId, friendId, {
              clientMsgId,
              type: 'text',
              subtype: 'SYNC_PARTNER_INVITE',
              text: '邀请你成为我的健康搭子',
            }).catch(() => {});

            runIfCurrentRef.current!(origin, () => {
              const nextOut: PendingPartnerInviteItem = {
                peerId: friendId,
                peerName: friendName,
                clientMsgId,
                createdAt: Date.now(),
              };
              setPendingInvite(nextOut);
              sendPushNotification(friendId, '', '邀请你成为健康搭子', {
                type: 'chat',
                targetId: origin.userId!,
              });
              Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            });
          },
        },
      ],
    );
  };

  const handleCancelPartnerInvite = async (friendId: string, friendName: string) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    Alert.alert('取消搭子邀请', `确定撤回发给 [${friendName}] 的搭子邀请吗？`, [
      { text: '再等等', style: 'cancel' },
      {
        text: '取消邀请',
        style: 'destructive',
        onPress: async () => {
          const origin = { userId: user?.id ?? null, epoch: authEpoch };
          if (!isIdentityCurrent(origin) || !convexClient || !origin.userId) return;
          if (!convexClient.connectionState().isWebSocketConnected) {
            Alert.alert('当前处于离线状态', '取消搭子邀请需要联网确认，请恢复网络后重试。');
            return;
          }
          try {
            let timer: ReturnType<typeof setTimeout> | null = null;
            await Promise.race([
              convexClient.mutation(api.friends.cancelPartnerInvite, {
                targetUserId: friendId as Id<'users'>,
              }),
              new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error('CANCEL_TIMEOUT')), 8000);
              }),
            ]).finally(() => {
              if (timer) clearTimeout(timer);
            });
            runIfCurrentRef.current!(origin, () => {
              setPendingInvite((prev) => (prev?.peerId === friendId ? null : prev));
              Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            });
          } catch {
            runIfCurrentRef.current!(origin, () => {
              Alert.alert('操作失败', '网络异常，请稍后重试。');
            });
          }
        },
      },
    ]);
  };

  const handleRespondIncomingInvite = async (invite: PendingPartnerInviteItem, accept: boolean) => {
    const origin = { userId: user?.id ?? null, epoch: authEpoch };
    if (!isIdentityCurrent(origin) || !convexClient || !origin.userId) return;
    if (!convexClient.connectionState().isWebSocketConnected) {
      Alert.alert('当前处于离线状态', `${accept ? '接受' : '拒绝'}搭子邀请需要联网确认，请恢复网络后重试。`);
      return;
    }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    try {
      let timer: ReturnType<typeof setTimeout> | null = null;
      await Promise.race([
        convexClient.mutation(api.friends.respondPartnerInvite, {
          fromUserId: invite.peerId as Id<'users'>,
          clientMsgId: invite.clientMsgId ?? undefined,
          accept,
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('RESPOND_TIMEOUT')), 8000);
        }),
      ]).finally(() => {
        if (timer) clearTimeout(timer);
      });
      if (!isIdentityCurrent(origin)) return;
      if (accept) {
        commitPageStateRef.current!(origin, { boundPartnerId: invite.peerId });
        setPendingInvite(null);
        setIncomingInvites((prev) => prev.filter((item) => item.peerId !== invite.peerId));
        await sendAgoraChatMessage(origin.userId, invite.peerId, {
          type: 'text',
          subtype: 'SYNC_PARTNER_ACCEPTED',
          text: '我已同意你的健康搭子邀请，互相监督吧！',
        }).catch(() => {});
        sendPushNotification(invite.peerId, '', '已同意成为你的健康搭子！', {
          type: 'chat',
          targetId: origin.userId,
        });
        await refreshPartner(invite.peerId);
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      } else {
        setIncomingInvites((prev) => prev.filter((item) => item.peerId !== invite.peerId));
        await sendAgoraChatMessage(origin.userId, invite.peerId, {
          type: 'text',
          subtype: 'SYNC_PARTNER_REJECTED',
          text: '已拒绝健康搭子邀请',
        }).catch(() => {});
        sendPushNotification(invite.peerId, '', '已拒绝你的健康搭子邀请', {
          type: 'chat',
          targetId: origin.userId,
        });
      }
    } catch (err) {
      if (!isIdentityCurrent(origin)) return;
      const msg =
        (err as { data?: { message?: string }; message?: string } | null)?.data?.message ??
        (err as { message?: string } | null)?.message ??
        '请检查网络后重试';
      Alert.alert(accept ? '接受失败' : '操作失败', msg);
    }
  };

  const handleUnbind = () => {
    Alert.alert('解除绑定', '确定要解除当前的健康守护伴侣吗？', [
      { text: '取消', style: 'cancel' },
      { text: '解除', style: 'destructive', onPress: async () => {
          const origin = { userId: user?.id ?? null, epoch: authEpoch };
          if (!isIdentityCurrent(origin) || !convexClient) return;
          if (!convexClient.connectionState().isWebSocketConnected) {
            Alert.alert('当前处于离线状态', '解除搭子关系需要联网确认，请恢复网络后重试。');
            return;
          }
          commitPageStateRef.current!(origin, { loading: true });

          try {
            let unbindTimer: ReturnType<typeof setTimeout> | null = null;
            await Promise.race([
              convexClient.mutation(api.friends.unbindPartner, {}),
              new Promise<never>((_, reject) => {
                unbindTimer = setTimeout(() => reject(new Error('UNBIND_TIMEOUT')), 8000);
              }),
            ]).finally(() => {
              if (unbindTimer) clearTimeout(unbindTimer);
            });
          } catch (rpcError) {
            if (!isIdentityCurrent(origin)) return;
            console.error('双向解绑失败', rpcError);
            runIfCurrentRef.current!(origin, () => {
              commitPageStateRef.current!(origin, { loading: false });
              Alert.alert('解除失败', '网络异常，请稍后重试。');
            });
            return;
          }

          if (!isIdentityCurrent(origin)) return;
          commitPageStateRef.current!(origin, { boundPartnerId: null });
          if (user?.id) {
            AsyncStorage.setItem(
              `@partner_page_data_${user.id}`,
              JSON.stringify({ friends: pageStateRef.current.friends, boundPartnerId: null }),
            ).catch(() => {});
          }
          await refreshPartner(null);
          runIfCurrentRef.current!(origin, () => {
            commitPageStateRef.current!(origin, { loading: false });
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          });
      }}
    ]);
  };

  const prefsStorageKey = `@health_v2_prefs_${user?.id || 'guest'}`;
  const livePartnerAuth = useQuery(
    api.health.getMyAuthorization,
    user?.id && isConvexAuthenticated && visibleBoundPartnerId
      ? { granteeId: visibleBoundPartnerId as Id<'users'> }
      : 'skip',
  );

  useEffect(() => {
    if (!visibleBoundPartnerId || livePartnerAuth === undefined) return;
    if (livePartnerAuth) {
      const allowed = new Set(livePartnerAuth.allowedCategories ?? []);
      const synced: Record<string, boolean> = {};
      for (const mod of PARTNER_SHARING_MODULES) {
        synced[mod.key] = Boolean(livePartnerAuth.active && allowed.has(mod.key));
      }
      queueMicrotask(() => setSharingPerms(synced));
    }
  }, [visibleBoundPartnerId, livePartnerAuth]);

  const friendsWithMetaOverlay = useMemo<FriendProfile[]>(
    () =>
      visibleFriends.map((f) => {
        const ov = friendMetaOverlays[f.id];
        if (!ov) return f;
        return {
          ...f,
          ...(ov.remark !== undefined ? { remark: ov.remark } : {}),
          ...(ov.isMuted !== undefined ? { isMuted: ov.isMuted } : {}),
          ...(ov.isBlocked !== undefined ? { isBlocked: ov.isBlocked } : {}),
        };
      }),
    [visibleFriends, friendMetaOverlays],
  );

  const handleSaveSharingPerms = async (nextPerms: Record<string, boolean>) => {
    setSharingPerms(nextPerms);
    if (user?.id) {
      setHealthPrefsSync(user.id, { sharingPerms: nextPerms as unknown as typeof preloadedHealthPrefs.sharingPerms });
    }
    try {
      const raw = await AsyncStorage.getItem(prefsStorageKey);
      const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      await AsyncStorage.setItem(
        prefsStorageKey,
        JSON.stringify({ ...parsed, sharingPerms: nextPerms }),
      );
    } catch {}
    if (visibleBoundPartnerId && user?.id) {
      const allowedCategories = Object.entries(nextPerms)
        .filter(([, enabled]) => Boolean(enabled))
        .map(([k]) => k);
      enqueueOutboxOp(user.id, {
        kind: 'health.setPartnerAuthorization',
        payload: {
          granteeId: visibleBoundPartnerId,
          active: allowedCategories.length > 0,
          allowedCategories,
        },
      });
    }
  };

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: palette.background }]} edges={['left', 'right']}>
      <BindPartnerContent
        friends={friendsWithMetaOverlay}
        boundPartnerId={visibleBoundPartnerId}
        pendingInvite={visibleBoundPartnerId ? null : effectiveOutgoingInvite}
        incomingInvites={visibleBoundPartnerId ? [] : effectiveIncomingInvites}
        sharingEnabledCount={Object.values(effectiveSharingPerms).filter(Boolean).length}
        loading={visibleLoading}
        onBack={() => router.back()}
        onSendInvite={handleSendPartnerInvite}
        onCancelInvite={handleCancelPartnerInvite}
        onRespondIncomingInvite={handleRespondIncomingInvite}
        onUnbind={handleUnbind}
        onOpenSharingPerms={() => {
          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
          setSharingModalVisible(true);
        }}
      />

      {/* Figma P2.5 `401:19307` 搭子空间 / 健康共享权限 */}
      <PartnerSharingPermsModal
        visible={sharingModalVisible}
        perms={effectiveSharingPerms}
        onClose={() => setSharingModalVisible(false)}
        onSave={async (next) => {
          await handleSaveSharingPerms(next);
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          setSharingModalVisible(false);
        }}
      />
    </SafeAreaView>
  );
}

function PartnerSharingPermsModal({
  visible,
  perms,
  onClose,
  onSave,
}: {
  visible: boolean;
  perms: Record<string, boolean>;
  onClose: () => void;
  onSave: (next: Record<string, boolean>) => void;
}) {
  const { isDark } = useAppTheme();
  const palette = isDark ? profileColors.dark : profileColors.light;
  const font = useSharedTypography();
  const insets = useSafeAreaInsets();
  const [draft, setDraft] = useState<Record<string, boolean>>(perms);

  useEffect(() => {
    if (!visible) return;
    const t = setTimeout(() => setDraft(perms), 0);
    return () => clearTimeout(t);
  }, [visible, perms]);

  if (!visible) return null;

  return (
    <Modal
      visible
      transparent={false}
      animationType="slide"
      statusBarTranslucent
      navigationBarTranslucent
      supportedOrientations={['portrait', 'landscape', 'landscape-left', 'landscape-right']}
      onRequestClose={onClose}
    >
      <View style={[styles.container, { backgroundColor: palette.pageBg }]}>
        <View
          style={[
            styles.sharingHeader,
            { paddingTop: Math.max(insets.top + 8, 16) },
          ]}
        >
          <Pressable onPress={onClose} style={({ pressed }) => [pressed && styles.pressed]}>
            <GlassSurface dark={isDark} radius={22} style={styles.circleBtn}>
              <SemanticIcon name="chevronBack" size={20} color={palette.primaryText} />
            </GlassSurface>
          </Pressable>
          <Pressable
            onPress={() => onSave(draft)}
            style={({ pressed }) => [pressed && styles.pressed]}
          >
            <GlassSurface dark={isDark} radius={22} style={styles.savePill}>
              <Text style={[styles.savePillText, font('600'), { color: palette.accent }]}>保存</Text>
            </GlassSurface>
          </Pressable>
        </View>

        <ScrollView
          contentContainerStyle={[
            styles.sharingScroll,
            { paddingBottom: Math.max(insets.bottom + 36, 48) },
          ]}
          showsVerticalScrollIndicator={false}
        >
          <Text style={[profileType.subPageTitle, font('700'), { color: palette.primaryText }]}>
            共享权限
          </Text>
          <Text style={[profileType.caption, font('400'), styles.sharingSub, { color: palette.secondaryText }]}>
            选择允许搭子查看的健康数据
          </Text>

          <Text style={[styles.sharingGroupLabel, font('600'), { color: palette.secondaryText }]}>
            共享项目
          </Text>
          <View style={[styles.sharingCard, { backgroundColor: palette.cardBg }]}>
            {PARTNER_SHARING_MODULES.map((mod, idx) => (
              <View
                key={mod.key}
                style={[
                  styles.sharingRow,
                  idx < PARTNER_SHARING_MODULES.length - 1 && {
                    borderBottomWidth: StyleSheet.hairlineWidth,
                    borderBottomColor: palette.separator,
                  },
                ]}
              >
                <Text style={[profileType.rowTitle, font('400'), { color: palette.primaryText }]}>
                  {mod.label}
                </Text>
                <FigmaSwitch
                  value={Boolean(draft[mod.key])}
                  onValueChange={(val) => {
                    Haptics.selectionAsync();
                    setDraft((prev) => ({ ...prev, [mod.key]: val }));
                  }}
                  accessibilityLabel={`共享${mod.label}`}
                />
              </View>
            ))}
          </View>

          <Text style={[profileType.caption, font('400'), styles.sharingHint, { color: palette.secondaryText }]}>
            仅共享已开启的类别，可随时撤销。
          </Text>

          <Pressable
            onPress={() => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
              const allOff: Record<string, boolean> = {};
              PARTNER_SHARING_MODULES.forEach((m) => {
                allOff[m.key] = false;
              });
              setDraft(allOff);
            }}
            style={({ pressed }) => [
              styles.stopAllCard,
              { backgroundColor: palette.cardBg },
              pressed && styles.pressed,
            ]}
          >
            <Text style={[profileType.rowTitle, font('500'), { color: palette.danger }]}>
              停止全部共享
            </Text>
          </Pressable>
        </ScrollView>
      </View>
    </Modal>
  );
}

interface BindPartnerContentProps {
  friends: FriendProfile[];
  boundPartnerId: string | null;
  pendingInvite: PendingPartnerInviteItem | null;
  incomingInvites: PendingPartnerInviteItem[];
  sharingEnabledCount: number;
  loading: boolean;
  onBack: () => void;
  onSendInvite: (friendId: string, friendName: string) => void;
  onCancelInvite: (friendId: string, friendName: string) => void;
  onRespondIncomingInvite: (invite: PendingPartnerInviteItem, accept: boolean) => void;
  onUnbind: () => void;
  onOpenSharingPerms: () => void;
}

function BindPartnerContent({
  friends,
  boundPartnerId,
  pendingInvite,
  incomingInvites,
  sharingEnabledCount,
  loading,
  onBack,
  onSendInvite,
  onCancelInvite,
  onRespondIncomingInvite,
  onUnbind,
  onOpenSharingPerms,
}: BindPartnerContentProps) {
  const { isDark } = useAppTheme();
  const palette = isDark ? profileColors.dark : profileColors.light;
  const font = useSharedTypography();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const layout = getDeviceLayout(width, height);
  const geo = getProfileLayoutGeometry(layout, width);
  const horizontalInset = Math.max(geo.tablet ? 28 : 20, insets.left + 12, insets.right + 12);

  const boundFriend = boundPartnerId ? friends.find((f) => f.id === boundPartnerId) : null;
  const boundPartnerLabel = boundFriend?.nickname || boundFriend?.username || '当前搭子';
  const headerTop = Math.max(insets.top + 8, 16);
  const contentTopOffset = headerTop + 54;

  const listHeader = (
    <>
      <Text
        style={[
          profileType.subPageTitle,
          font('700'),
          styles.pageTitle,
          { color: palette.primaryText },
        ]}
      >
        搭子关系
      </Text>

      {boundPartnerId ? (
        <>
          <View style={[styles.relationCard, { backgroundColor: palette.cardBg }]}>
            <Text style={[styles.relationName, font('600'), { color: palette.primaryText }]}>
              {boundPartnerLabel}
            </Text>
            <Text style={[profileType.body, font('400'), styles.relationState, { color: palette.secondaryText }]}>
              已建立搭子关系
            </Text>
            <Text style={[profileType.caption, font('400'), styles.relationNote, { color: palette.secondaryText }]}>
              打卡进度将仅向绑定的搭子发送实时通知
            </Text>
          </View>

          <View style={[styles.manageCard, { backgroundColor: palette.cardBg }]}>
            <Pressable
              style={({ pressed }) => [
                styles.manageRowSplit,
                { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: palette.separator },
                pressed && styles.pressed,
              ]}
              onPress={onOpenSharingPerms}
              accessibilityRole="button"
              accessibilityLabel={`健康共享权限，已开启 ${sharingEnabledCount} 项`}
            >
              <Text style={[profileType.rowTitle, font('400'), { color: palette.primaryText }]}>
                健康共享权限
              </Text>
              <View style={styles.manageRight}>
                <Text style={[profileType.caption, font('400'), { color: palette.secondaryText }]}>
                  已开启 {sharingEnabledCount} 项
                </Text>
                <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
              </View>
            </Pressable>

            <Pressable
              style={({ pressed }) => [styles.manageRow, pressed && styles.pressed]}
              onPress={onUnbind}
              accessibilityRole="button"
              accessibilityLabel="解除搭子关系"
            >
              <Text style={[profileType.rowTitle, font('500'), { color: palette.danger }]}>
                解除搭子关系
              </Text>
            </Pressable>
          </View>
        </>
      ) : pendingInvite ? (
        /* Figma P2.5 `401:19291` 搭子空间 / 等待接受 */
        <View style={[styles.relationCard, { backgroundColor: palette.cardBg }]}>
          <Text style={[styles.relationName, font('600'), { color: palette.primaryText }]}>
            {pendingInvite.peerName}
          </Text>
          <Text style={[profileType.body, font('400'), styles.relationState, { color: palette.accent }]}>
            已发送搭子邀请
          </Text>
          <Text style={[profileType.caption, font('400'), styles.relationNote, { color: palette.secondaryText }]}>
            对方同意后才会建立搭子关系，健康数据默认不共享
          </Text>
          <View style={styles.pendingFooterRow}>
            <View style={[styles.pendingPill, { backgroundColor: palette.pageBg }]}>
              <Text style={[profileType.caption, font('500'), { color: palette.secondaryText }]}>
                等待对方接受邀请
              </Text>
            </View>
            <Pressable
              onPress={() => onCancelInvite(pendingInvite.peerId, pendingInvite.peerName)}
              style={({ pressed }) => [
                styles.cancelInviteBtn,
                { backgroundColor: palette.pageBg },
                pressed && styles.pressed,
              ]}
              accessibilityRole="button"
              accessibilityLabel="取消邀请"
            >
              <Text style={[profileType.caption, font('500'), { color: palette.danger }]}>
                取消邀请
              </Text>
            </Pressable>
          </View>
        </View>
      ) : (
        <View style={[styles.relationCard, { backgroundColor: palette.cardBg }]}>
          <Text style={[styles.relationName, font('600'), { color: palette.primaryText }]}>
            尚未绑定搭子
          </Text>
          <Text style={[profileType.caption, font('400'), styles.relationNote, { color: palette.secondaryText }]}>
            从下方好友中选择一位发送搭子邀请，对方同意后双方打卡进度将互相通知。
          </Text>
        </View>
      )}

      {!boundPartnerId && incomingInvites.length > 0 && (
        <View style={styles.incomingSection}>
          <Text style={[profileType.sectionTitle, font('700'), styles.incomingHeading, { color: palette.primaryText }]}>
            收到的搭子邀请
          </Text>
          {incomingInvites.map((inv) => (
            <View key={inv.peerId} style={[styles.incomingCard, { backgroundColor: palette.cardBg }]}>
              <View style={styles.incomingRow}>
                <ChatAvatar
                  seed={inv.peerId}
                  name={inv.peerName}
                  avatarUrl={inv.peerAvatarUrl ?? null}
                  size={42}
                  radius={12}
                  dark={isDark}
                />
                <View style={styles.incomingMeta}>
                  <Text numberOfLines={1} style={[profileType.rowTitle, font('600'), { color: palette.primaryText }]}>
                    {inv.peerName}
                  </Text>
                  <Text style={[profileType.caption, font('400'), { color: palette.secondaryText }]}>
                    邀请你成为健康搭子（数据默认不共享）
                  </Text>
                </View>
              </View>
              <View style={styles.incomingActions}>
                <Pressable
                  onPress={() => onRespondIncomingInvite(inv, false)}
                  style={({ pressed }) => [
                    styles.incomingRejectBtn,
                    { backgroundColor: palette.pageBg },
                    pressed && styles.pressed,
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel={`拒绝 ${inv.peerName} 的搭子邀请`}
                >
                  <Text style={[profileType.caption, font('500'), { color: palette.secondaryText }]}>
                    拒绝
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => onRespondIncomingInvite(inv, true)}
                  style={({ pressed }) => [
                    styles.incomingAcceptBtn,
                    { backgroundColor: palette.accent },
                    pressed && styles.pressed,
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel={`接受 ${inv.peerName} 的搭子邀请`}
                >
                  <Text style={[profileType.caption, font('600'), { color: '#FFFFFF' }]}>
                    接受邀请
                  </Text>
                </Pressable>
              </View>
            </View>
          ))}
        </View>
      )}

      <Text
        style={[
          profileType.sectionTitle,
          font('700'),
          styles.listHeading,
          { color: palette.primaryText },
        ]}
      >
        选择好友
      </Text>
    </>
  );

  return (
    <View style={[styles.container, { backgroundColor: palette.pageBg }]}>
      <StatusBar style={isDark ? 'light' : 'dark'} />

      <FlatList
        data={loading ? [] : friends}
        extraData={isDark}
        keyExtractor={(item) => item.id}
        showsVerticalScrollIndicator={false}
        style={styles.inner}
        contentContainerStyle={[
          geo.tablet && { maxWidth: geo.maxSubPageWidth, alignSelf: 'center', width: '100%' },
          {
            paddingTop: contentTopOffset,
            paddingHorizontal: horizontalInset,
            paddingBottom: Math.max(insets.bottom + 28, 36),
          },
        ]}
        ListHeaderComponent={listHeader}
        ListEmptyComponent={
          loading ? (
            <ConversationListSkeleton
              count={5}
              avatarSize={42}
              showTime={false}
              cardBg={palette.cardBg}
              dividerColor={palette.separator}
              horizontalPadding={16}
              dark={isDark}
            />
          ) : (
            <View style={[styles.emptyCard, { backgroundColor: palette.cardBg }]}>
              <SemanticIcon name="room" size={32} color={palette.mutedText} />
              <Text style={[profileType.body, font('400'), styles.emptyText, { color: palette.secondaryText }]}>
                你还没有添加好友
              </Text>
            </View>
          )
        }
        renderItem={({ item, index }) => {
          const label = item.nickname || item.username || '好友';
          const isBound = boundPartnerId === item.id;
          const isPendingOut = !boundPartnerId && pendingInvite?.peerId === item.id;
          const isFirst = index === 0;
          const isLast = index === friends.length - 1;
          return (
            <Pressable
              style={({ pressed }) => [
                styles.friendRow,
                { backgroundColor: palette.cardBg },
                isFirst && styles.friendRowFirst,
                isLast && styles.friendRowLast,
                !isLast && {
                  borderBottomWidth: StyleSheet.hairlineWidth,
                  borderBottomColor: palette.separator,
                },
                pressed && styles.pressed,
              ]}
              onPress={() => {
                if (isBound) return;
                onSendInvite(item.id, label);
              }}
              accessibilityRole="button"
              accessibilityLabel={`${label}${isBound ? '，当前已绑定' : isPendingOut ? '，等待对方接受' : '，发送搭子邀请'}`}
            >
              <ChatAvatar
                seed={item.id}
                name={label}
                avatarUrl={item.avatar_url ?? null}
                size={42}
                radius={12}
                dark={isDark}
              />
              <Text
                numberOfLines={1}
                style={[profileType.rowTitle, font('500'), styles.friendName, { color: palette.primaryText }]}
              >
                {label}
              </Text>
              {isBound ? (
                <SemanticIcon name="check" size={18} color={palette.success} />
              ) : isPendingOut ? (
                <Text style={[profileType.caption, font('500'), { color: palette.secondaryText }]}>
                  等待确认
                </Text>
              ) : (
                <Text style={[profileType.caption, font('500'), { color: palette.accent }]}>
                  邀请
                </Text>
              )}
            </Pressable>
          );
        }}
      />

      <View
        pointerEvents="box-none"
        style={[
          styles.topBar,
          {
            top: headerTop,
            paddingHorizontal: horizontalInset,
          },
        ]}
      >
        <Pressable
          onPress={onBack}
          accessibilityRole="button"
          accessibilityLabel="返回"
          style={({ pressed }) => [pressed && styles.pressed]}
        >
          <GlassSurface dark={isDark} radius={22} style={styles.circleBtn}>
            <SemanticIcon name="chevronBack" size={20} color={palette.primaryText} />
          </GlassSurface>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, position: 'relative' },
  topBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    zIndex: 20,
    flexDirection: 'row',
    alignItems: 'center',
  },
  circleBtn: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  inner: { flex: 1 },
  pageTitle: { marginTop: 6, marginBottom: 18 },
  relationCard: {
    borderRadius: 20,
    paddingHorizontal: 18,
    paddingVertical: 18,
  },
  relationName: { fontSize: 20, lineHeight: 26 },
  relationState: { marginTop: 6 },
  relationNote: { marginTop: 10, lineHeight: 19 },
  manageCard: {
    marginTop: 14,
    borderRadius: 18,
    paddingHorizontal: 16,
  },
  manageRow: {
    height: 56,
    justifyContent: 'center',
  },
  manageRowSplit: {
    height: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  manageRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  pendingFooterRow: {
    marginTop: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  pendingPill: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 14,
  },
  cancelInviteBtn: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 14,
  },
  incomingSection: {
    marginTop: 18,
    gap: 10,
  },
  incomingHeading: {
    marginBottom: 2,
  },
  incomingCard: {
    borderRadius: 18,
    padding: 16,
    gap: 14,
  },
  incomingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  incomingMeta: {
    flex: 1,
    gap: 2,
  },
  incomingActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
  },
  incomingRejectBtn: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 12,
  },
  incomingAcceptBtn: {
    paddingHorizontal: 18,
    paddingVertical: 8,
    borderRadius: 12,
  },
  sharingHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingBottom: 10,
  },
  savePill: {
    height: 44,
    paddingHorizontal: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  savePillText: { fontSize: 16 },
  sharingScroll: {
    paddingHorizontal: 20,
    paddingTop: 4,
  },
  sharingSub: { marginTop: 4, marginBottom: 18 },
  sharingGroupLabel: {
    fontSize: 13,
    lineHeight: 18,
    marginBottom: 8,
    paddingLeft: 4,
  },
  sharingCard: {
    borderRadius: 18,
    paddingHorizontal: 16,
    overflow: 'hidden',
  },
  sharingRow: {
    height: 54,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sharingHint: {
    marginTop: 10,
    paddingHorizontal: 4,
  },
  stopAllCard: {
    marginTop: 20,
    height: 54,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  listHeading: {
    marginTop: 22,
    marginBottom: 10,
  },
  center: { paddingVertical: 48, alignItems: 'center' },
  emptyCard: {
    borderRadius: 18,
    paddingVertical: 36,
    alignItems: 'center',
    gap: 10,
  },
  emptyText: { textAlign: 'center' },
  friendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    paddingHorizontal: 16,
    gap: 12,
  },
  friendRowFirst: { borderTopLeftRadius: 18, borderTopRightRadius: 18 },
  friendRowLast: { borderBottomLeftRadius: 18, borderBottomRightRadius: 18 },
  friendName: { flex: 1 },
  pressed: Platform.OS === 'ios' ? { opacity: 0.68 } : {},
});
// --- END OF FILE src/app/bind_partner.tsx ---