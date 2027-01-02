import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useFocusEffect, useRouter } from 'expo-router';
import { useQuery } from 'convex/react';
import { pickSingleSystemPhoto, saveNormalizedProfileImage } from '../../utils/profileImage';

import { useAppTheme } from '../../context/ThemeContext';
import { useAuth } from '../../hooks/useAuth';
import { useOwnerKey } from '../../hooks/useOwnerKey';
import { useProfileCache } from '../../hooks/profile/useProfileCache';
import { useHealthData } from '../../hooks/useHealthData';
import { useChatFavorites } from '../../hooks/chat/useChatFavorites';
import { useWatchHistory } from '../../hooks/browser/useWatchHistory';
import { haptic } from '../../constants/haptics';
import { api } from '../../../convex/_generated/api';
import type { Id } from '../../../convex/_generated/dataModel';
import { convexClient } from '../../services/convex';
import { enqueueOutboxOp, useOutboxProfileOverlay } from '../../services/offlineOutbox';
import { getHomePartnerCardSync } from '../../services/coldStartHydration';
import { setLocalAvatarImmediate } from '../../services/avatarDiskCache';
import ProfileMainView from '../../components/profile/ProfileMainView';
import ChatMediaPickerSheet, { type PickedMediaAsset } from '../../components/chat/ChatMediaPickerSheet';
import ActionSheetModal from '../../components/ui/ActionSheetModal';

/**
 * 「我的」主页（Figma `08 · 个人中心` — `385:19076` / `416:5802` / `427:3921` / `427:4099`）：
 * 完整接入实时用户资料（Cache-First）、搭子关系、好友数、观影记录数、收藏数与全部快捷入口。
 * 性能优化：不再重复挂载整套 useChatList（避免与聊天页并发订阅 Realtime 及重复拉全量消息），
 * 改为仅读取本地好友缓存 + 聚焦时单次 head count 计数查询。
 */
const profileFriendsCountMemory = new Map<string, number>();

export default function ProfileScreen() {
  const { isDark } = useAppTheme();
  const router = useRouter();
  const { user, isConvexAuthenticated } = useAuth()!;
  const { ownerKey } = useOwnerKey();

  const { profile, loading: loadingProfile, refresh, updateLocalProfile } = useProfileCache(user);
  const liveMe = useQuery(api.users.getMe, user && isConvexAuthenticated ? {} : 'skip');
  const liveFriends = useQuery(api.friends.listFriends, user && isConvexAuthenticated ? {} : 'skip');
  const profileOverlay = useOutboxProfileOverlay(user?.id);
  const health = useHealthData();
  const { count: favoritesCount } = useChatFavorites(user);
  const { watchList } = useWatchHistory(user?.id);

  const userId = user?.id ?? null;
  const activeUserIdRef = useRef<string | null>(userId);
  useEffect(() => {
    activeUserIdRef.current = userId;
    lastCloudRefreshAtRef.current = 0;
  }, [userId]);

  const [localMediaState, setLocalMediaState] = useState<{
    owner: string | null;
    avatarUri: string | null;
    coverUri: string | null;
  }>({ owner: userId, avatarUri: null, coverUri: null });
  const localAvatarUri = localMediaState.owner === userId ? localMediaState.avatarUri : null;
  const localCoverUri = localMediaState.owner === userId ? localMediaState.coverUri : null;
  const setLocalAvatarUri = useCallback(
    (uri: string | null) =>
      setLocalMediaState((prev) => ({
        owner: userId,
        avatarUri: uri,
        coverUri: prev.owner === userId ? prev.coverUri : null,
      })),
    [userId],
  );
  const setLocalCoverUri = useCallback(
    (uri: string | null) =>
      setLocalMediaState((prev) => ({
        owner: userId,
        avatarUri: prev.owner === userId ? prev.avatarUri : null,
        coverUri: uri,
      })),
    [userId],
  );

  const [coverSheetOpen, setCoverSheetOpen] = useState(false);
  const [coverPickerOpen, setCoverPickerOpen] = useState(false);
  const [friendsCountState, setFriendsCountState] = useState<{
    ownerKey: string;
    count: number;
  }>(() => ({
    ownerKey,
    count: userId ? (profileFriendsCountMemory.get(userId) ?? 0) : 0,
  }));

  const preloadedPartnerCard = getHomePartnerCardSync(userId);
  const partnerId =
    liveMe !== undefined
      ? (liveMe?.partnerId ?? null)
      : (health?.partnerId ?? profile?.bound_partner_id ?? preloadedPartnerCard?.partnerId ?? null);
  const partnerProfiles = useQuery(
    api.users.getProfilesByIds,
    user && isConvexAuthenticated && partnerId ? { ids: [partnerId as Id<'users'>] } : 'skip',
  );
  const livePartner = partnerProfiles?.[0] ?? null;

  const refreshFriendsCount = useCallback(async () => {
    const uid = user?.id;
    const ownerSnapshot = ownerKey;
    if (!uid) return;
    try {
      const raw = await AsyncStorage.getItem(`@friends_list_${uid}`);
      if (activeUserIdRef.current !== uid) return;
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          profileFriendsCountMemory.set(uid, parsed.length);
          setFriendsCountState({ ownerKey: ownerSnapshot, count: parsed.length });
        }
      }
    } catch {
      // 本地缓存缺失时继续走轻量云端 count
    }
    try {
      if (convexClient && convexClient.connectionState().isWebSocketConnected) {
        let timer: ReturnType<typeof setTimeout> | null = null;
        try {
          const list = await Promise.race([
            convexClient.query(api.friends.listFriends, {}),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(new Error('FRIENDS_COUNT_TIMEOUT')), 6000);
            }),
          ]);
          if (activeUserIdRef.current !== uid) return;
          profileFriendsCountMemory.set(uid, list.length);
          setFriendsCountState({ ownerKey: ownerSnapshot, count: list.length });
          AsyncStorage.setItem(
            `@friends_list_${uid}`,
            JSON.stringify(
              list.map((f) => ({
                id: f.id,
                sync_id: f.syncId,
                nickname: f.nickname,
                username: f.username,
                bio: f.bio ?? null,
                avatar_url: f.avatarUrl,
                cover_url: f.coverUrl ?? null,
                remark: f.remark,
                is_starred: Boolean(f.isStarred),
                isMuted: Boolean(f.isMuted),
                isBlocked: Boolean(f.isBlocked),
                hideMyMoments: Boolean(f.hideMyMoments),
                hideTheirMoments: Boolean(f.hideTheirMoments),
              })),
            ),
          ).catch(() => {});
        } finally {
          if (timer) clearTimeout(timer);
        }
      }
    } catch {
      // 离线保留缓存计数
    }
  }, [user?.id, ownerKey]);

  const lastCloudRefreshAtRef = useRef(0);

  useFocusEffect(
    useCallback(() => {
      // 将聚焦后的本地读取与云端计数延后一帧执行，并对云端拉取做 15s 节流，
      // 保证切入「我的」Tab 首帧 0ms 瞬时响应，不再被网络/存储并发重渲染拖慢一拍。
      let cancelled = false;
      const frame = requestAnimationFrame(() => {
        if (cancelled) return;
        const now = Date.now();
        if (now - lastCloudRefreshAtRef.current > 15000) {
          lastCloudRefreshAtRef.current = now;
          refresh();
          refreshFriendsCount();
        }
        if (userId) {
          AsyncStorage.getItem(`@profile_avatar_${userId}`)
            .then((uri) => {
              if (!cancelled && activeUserIdRef.current === userId) setLocalAvatarUri(uri || null);
            })
            .catch(() => {});
          AsyncStorage.getItem(`@profile_cover_${userId}`)
            .then((uri) => {
              if (!cancelled && activeUserIdRef.current === userId) setLocalCoverUri(uri || null);
            })
            .catch(() => {});
        } else {
          setLocalAvatarUri(null);
          setLocalCoverUri(null);
        }
      });
      return () => {
        cancelled = true;
        cancelAnimationFrame(frame);
      };
    }, [refresh, refreshFriendsCount, userId, setLocalAvatarUri, setLocalCoverUri]),
  );

  const matchedPartnerCard =
    partnerId && preloadedPartnerCard?.partnerId === partnerId ? preloadedPartnerCard : null;
  const resolvedPartnerName =
    (livePartner?.nickname || livePartner?.username || '').trim() ||
    matchedPartnerCard?.partnerName ||
    profile?.bound_partner_nickname ||
    null;
  const resolvedPartnerAvatarUrl =
    livePartner?.avatarUrl ?? matchedPartnerCard?.partnerAvatarUrl ?? null;

  const friendsCount = Array.isArray(liveFriends)
    ? liveFriends.length
    : friendsCountState.ownerKey === ownerKey
      ? friendsCountState.count
      : (userId ? (profileFriendsCountMemory.get(userId) ?? 0) : 0);

  const isSignedIn = Boolean(user);
  const nickname = isSignedIn ? liveMe?.nickname || profile?.nickname || '我的昵称' : '本地账户';
  const syncIdText = isSignedIn
    ? `Sync ID: ${liveMe?.syncId || profile?.sync_id || '加载中...'}`
    : '点击连接云端账号';
  const bioText = isSignedIn
    ? liveMe?.bio?.trim() || health?.motto || profile?.motto || '记录生活中的每一个瞬间。'
    : '登录后同步健康打卡、影院与聊天记录。';

  const partnerBound = Boolean(isSignedIn && partnerId);
  const partnerSubtitle = partnerBound
    ? resolvedPartnerName
      ? `已与 ${resolvedPartnerName} 绑定`
      : '已建立搭子关系'
    : '邀请好友建立搭子关系';

  const handlePickCoverImage = useCallback(() => {
    if (!userId) return;
    setCoverPickerOpen(true);
  }, [userId]);

  const applyCoverSourceUri = useCallback(async (sourceUri: string) => {
    if (!sourceUri || !userId) return;
    try {
      const savedUri = await saveNormalizedProfileImage(sourceUri, 'profile_cover', userId, 1920);
      setLocalCoverUri(savedUri);
      void setLocalAvatarImmediate(userId, 'cover', savedUri);
      await AsyncStorage.setItem(`@profile_cover_${userId}`, savedUri);
      enqueueOutboxOp(userId, {
        kind: 'profile.update',
        payload: { coverLocalUri: savedUri },
      });
      haptic.success();
    } catch {
      Alert.alert('更换失败', '请稍后重试选择图片。');
    }
  }, [userId, setLocalCoverUri]);

  const handleCoverAssetsPicked = useCallback(async (assets: PickedMediaAsset[]) => {
    const picked = assets[0];
    if (!picked?.uri) return;
    await applyCoverSourceUri(picked.uri);
  }, [applyCoverSourceUri]);

  const handlePickCoverSystem = useCallback(async () => {
    if (!userId) return;
    const uri = await pickSingleSystemPhoto({ quality: 0.85 });
    if (uri) await applyCoverSourceUri(uri);
  }, [userId, applyCoverSourceUri]);

  const handleEditCover = () => {
    haptic.light();
    if (!userId) {
      router.push('/auth');
      return;
    }
    setCoverSheetOpen(true);
  };

  const handleEditProfile = () => {
    haptic.medium();
    if (!user) router.push('/auth');
    else router.push('/account_info');
  };

  const handleOpenSettings = () => {
    haptic.light();
    router.push('/settings');
  };

  const resolvedAvatarUrl = isSignedIn
    ? profileOverlay?.avatarLocalUri || localAvatarUri || liveMe?.avatarUrl || profile?.avatar_url || null
    : null;
  const resolvedCoverUrl = isSignedIn
    ? profileOverlay?.clearCover
      ? null
      : profileOverlay?.coverLocalUri || localCoverUri || liveMe?.coverUrl || profile?.cover_url || null
    : null;
  const effectiveNickname = profileOverlay?.nickname ?? nickname;
  const effectiveBioText = profileOverlay?.bio ?? bioText;

  return (
    <>
      <ProfileMainView
        dark={isDark}
        isSignedIn={isSignedIn}
        loadingProfile={loadingProfile}
        selfId={userId}
        partnerId={partnerId}
        avatarUrl={resolvedAvatarUrl}
        coverUrl={resolvedCoverUrl}
        nickname={effectiveNickname}
        syncIdText={syncIdText}
        bioText={effectiveBioText}
        friendsCount={isSignedIn ? friendsCount : 0}
        watchHistoryCount={watchList.length}
        favoritesCount={isSignedIn ? favoritesCount : 0}
        partnerBound={partnerBound}
        partnerName={resolvedPartnerName}
        partnerAvatarUrl={partnerBound ? resolvedPartnerAvatarUrl : null}
        partnerSubtitle={partnerSubtitle}
        onEditProfile={handleEditProfile}
        onEditCover={handleEditCover}
        onOpenFriends={() => {
          haptic.light();
          router.push('/chat/contacts');
        }}
        onOpenWatchHistory={() => {
          haptic.light();
          router.push('/browser/watch-history');
        }}
        onOpenFavorites={() => {
          haptic.light();
          router.push('/chat/favorites');
        }}
        onOpenPartnerSpace={() => {
          haptic.light();
          if (!user) router.push('/auth');
          else router.push('/bind_partner');
        }}
        onOpenMoments={() => {
          haptic.light();
          router.push('/moments');
        }}
        onOpenPrivate={() => {
          haptic.light();
          router.push('/private');
        }}
        onOpenHealth={() => {
          haptic.light();
          router.push('/health');
        }}
        onOpenSettings={handleOpenSettings}
      />

      <ActionSheetModal
        visible={coverSheetOpen}
        title="更换主页与朋友圈封面"
        onClose={() => setCoverSheetOpen(false)}
        actions={[
          {
            label: '从相册选择照片',
            tone: 'accent',
            onPress: () => {
              setCoverSheetOpen(false);
              handlePickCoverImage();
            },
          },
          {
            label: '使用系统相册选择',
            onPress: () => {
              setCoverSheetOpen(false);
              void handlePickCoverSystem();
            },
          },
          ...(resolvedCoverUrl
            ? [
                {
                  label: '恢复默认风景封面',
                  tone: 'destructive' as const,
                  onPress: () => {
                    setCoverSheetOpen(false);
                    if (userId) {
                      setLocalCoverUri(null);
                      AsyncStorage.removeItem(`@profile_cover_${userId}`).catch(() => {});
                      updateLocalProfile({ id: userId, cover_url: null });
                      enqueueOutboxOp(userId, {
                        kind: 'profile.update',
                        payload: { clearCover: true },
                      });
                      haptic.light();
                    }
                  },
                },
              ]
            : []),
        ]}
      />

      {/* 自制相册选择器：更换个人主页背景（附系统相册兜底，兼容全版本 iOS / iPad） */}
      <ChatMediaPickerSheet
        visible={coverPickerOpen}
        onClose={() => setCoverPickerOpen(false)}
        mediaTypes="photo"
        maxSelection={1}
        title="选择背景图片"
        confirmLabel="使用"
        onFallbackSystemPicker={() => {
          void handlePickCoverSystem();
        }}
        onSendAssets={(assets) => {
          void handleCoverAssetsPicked(assets);
        }}
      />
    </>
  );
}
