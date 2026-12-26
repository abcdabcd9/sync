import React, { useCallback, useEffect, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useFocusEffect, useRouter } from 'expo-router';

import { useAppTheme } from '../../context/ThemeContext';
import { useAuth } from '../../hooks/useAuth';
import { useOwnerKey } from '../../hooks/useOwnerKey';
import { useProfileCache } from '../../hooks/profile/useProfileCache';
import { useHealthData } from '../../hooks/useHealthData';
import { useChatFavorites } from '../../hooks/chat/useChatFavorites';
import { useWatchHistory } from '../../hooks/browser/useWatchHistory';
import { haptic } from '../../constants/haptics';
import { supabase } from '../../services/supabase';
import ProfileMainView from '../../components/profile/ProfileMainView';

/**
 * 「我的」主页（Figma `08 · 个人中心` — `385:19076` / `416:5802` / `427:3921` / `427:4099`）：
 * 完整接入实时用户资料（Cache-First）、搭子关系、好友数、观影记录数、收藏数与全部快捷入口。
 * 性能优化：不再重复挂载整套 useChatList（避免与聊天页并发订阅 Realtime 及重复拉全量消息），
 * 改为仅读取本地好友缓存 + 聚焦时单次 head count 计数查询。
 */
export default function ProfileScreen() {
  const { isDark } = useAppTheme();
  const router = useRouter();
  const { user } = useAuth()!;
  const { ownerKey } = useOwnerKey();

  const { profile, loading: loadingProfile, refresh } = useProfileCache(user);
  const health = useHealthData();
  const { count: favoritesCount } = useChatFavorites(user);
  const { watchList } = useWatchHistory(user?.id);

  const [localAvatarUri, setLocalAvatarUri] = useState<string | null>(null);
  const [friendsCountState, setFriendsCountState] = useState<{
    ownerKey: string;
    count: number;
  }>({ ownerKey, count: 0 });

  const [partnerInfo, setPartnerInfo] = useState<{
    ownerKey: string;
    partnerId: string;
    name: string;
  } | null>(null);

  const partnerId = health?.partnerId ?? profile?.bound_partner_id ?? null;

  const refreshFriendsCount = useCallback(async () => {
    const uid = user?.id;
    const ownerSnapshot = ownerKey;
    if (!uid) return;
    try {
      const raw = await AsyncStorage.getItem(`@friends_list_${uid}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          setFriendsCountState({ ownerKey: ownerSnapshot, count: parsed.length });
        }
      }
    } catch {
      // 本地缓存缺失时继续走轻量云端 count
    }
    try {
      const { count } = await supabase!
        .from('friends')
        .select('*', { count: 'exact', head: true })
        .eq('user_id', uid);
      if (typeof count === 'number') {
        setFriendsCountState({ ownerKey: ownerSnapshot, count });
      }
    } catch {
      // 离线保留缓存计数
    }
  }, [user?.id, ownerKey]);

  const userId = user?.id ?? null;

  useFocusEffect(
    useCallback(() => {
      refresh();
      refreshFriendsCount();
      if (userId) {
        AsyncStorage.getItem(`@profile_avatar_${userId}`)
          .then((uri) => setLocalAvatarUri(uri || null))
          .catch(() => {});
      } else {
        setLocalAvatarUri(null);
      }
    }, [refresh, refreshFriendsCount, userId]),
  );

  useEffect(() => {
    if (!user?.id || !partnerId) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const { data } = await supabase!
          .from('profiles')
          .select('nickname, username')
          .eq('id', partnerId)
          .maybeSingle();
        if (cancelled) return;
        const resolved = (data?.nickname || data?.username || '').trim();
        if (resolved) {
          setPartnerInfo({ ownerKey, partnerId, name: resolved });
        }
      } catch {
        // 离线保留缓存名称，静默降级
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user?.id, partnerId, ownerKey]);

  const resolvedPartnerName =
    partnerInfo && partnerInfo.ownerKey === ownerKey && partnerInfo.partnerId === partnerId
      ? partnerInfo.name
      : profile?.bound_partner_nickname || null;

  const friendsCount = friendsCountState.ownerKey === ownerKey ? friendsCountState.count : 0;

  const isSignedIn = Boolean(user);
  const nickname = isSignedIn ? profile?.nickname || '我的昵称' : '本地账户';
  const syncIdText = isSignedIn
    ? `Sync ID: ${profile?.sync_id || '加载中...'}`
    : '点击连接云端账号';
  const bioText = isSignedIn
    ? health?.motto || '记录生活中的每一个瞬间。'
    : '登录后同步健康打卡、影院与聊天记录。';

  const partnerBound = Boolean(isSignedIn && partnerId);
  const partnerSubtitle = partnerBound
    ? resolvedPartnerName
      ? `已与 ${resolvedPartnerName} 绑定`
      : '已建立搭子关系'
    : '邀请好友建立搭子关系';

  const handleEditProfile = () => {
    haptic.medium();
    if (!user) router.push('/auth');
    else router.push('/account_info');
  };

  const handleOpenSettings = () => {
    haptic.light();
    router.push('/settings');
  };

  return (
    <ProfileMainView
      dark={isDark}
      isSignedIn={isSignedIn}
      loadingProfile={loadingProfile}
      avatarUrl={isSignedIn ? (localAvatarUri || profile?.avatar_url || null) : null}
      nickname={nickname}
      syncIdText={syncIdText}
      bioText={bioText}
      friendsCount={isSignedIn ? friendsCount : 0}
      watchHistoryCount={watchList.length}
      favoritesCount={isSignedIn ? favoritesCount : 0}
      partnerBound={partnerBound}
      partnerName={resolvedPartnerName}
      partnerSubtitle={partnerSubtitle}
      onEditProfile={handleEditProfile}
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
      onOpenHealth={() => {
        haptic.light();
        router.push('/health');
      }}
      onOpenSettings={handleOpenSettings}
    />
  );
}
