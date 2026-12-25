import React, { useCallback, useEffect, useState } from 'react';
import * as Haptics from 'expo-haptics';
import { useFocusEffect, useRouter } from 'expo-router';

import { useAppTheme } from '../../context/ThemeContext';
import { useAuth } from '../../hooks/useAuth';
import { useOwnerKey } from '../../hooks/useOwnerKey';
import { useProfileCache } from '../../hooks/profile/useProfileCache';
import { useHealthData } from '../../hooks/useHealthData';
import { useChatList } from '../../hooks/chat/useChatList';
import { useChatFavorites } from '../../hooks/chat/useChatFavorites';
import { useWatchHistory } from '../../hooks/browser/useWatchHistory';
import { supabase } from '../../services/supabase';
import ProfileMainView from '../../components/profile/ProfileMainView';

/**
 * 「我的」主页（Figma `08 · 个人中心` — `385:19076` / `416:5802` / `427:3921` / `427:4099`）：
 * 完整接入实时用户资料（Cache-First）、搭子关系、好友数、观影记录数、收藏数与全部快捷入口。
 */
export default function ProfileScreen() {
  const { isDark } = useAppTheme();
  const router = useRouter();
  const { user } = useAuth()!;
  const { ownerKey } = useOwnerKey();

  const { profile, loading: loadingProfile, refresh } = useProfileCache(user);
  const health = useHealthData();
  const { friends } = useChatList(user);
  const { count: favoritesCount } = useChatFavorites(user);
  const { watchList } = useWatchHistory(user?.id);

  const [partnerInfo, setPartnerInfo] = useState<{
    ownerKey: string;
    partnerId: string;
    name: string;
  } | null>(null);

  const partnerId = health?.partnerId ?? profile?.bound_partner_id ?? null;

  useFocusEffect(
    useCallback(() => {
      refresh();
    }, [refresh]),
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
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (!user) router.push('/auth');
    else router.push('/account_info');
  };

  const handleOpenSettings = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    router.push('/settings');
  };

  return (
    <ProfileMainView
      dark={isDark}
      isSignedIn={isSignedIn}
      loadingProfile={loadingProfile}
      nickname={nickname}
      syncIdText={syncIdText}
      bioText={bioText}
      friendsCount={isSignedIn ? friends.length : 0}
      watchHistoryCount={watchList.length}
      favoritesCount={isSignedIn ? favoritesCount : 0}
      partnerBound={partnerBound}
      partnerName={resolvedPartnerName}
      partnerSubtitle={partnerSubtitle}
      onEditProfile={handleEditProfile}
      onOpenFriends={() => {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        router.push('/chat/contacts');
      }}
      onOpenWatchHistory={() => {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        router.push('/browser/watch-history');
      }}
      onOpenFavorites={() => {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        router.push('/chat/favorites');
      }}
      onOpenPartnerSpace={() => {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        if (!user) router.push('/auth');
        else router.push('/bind_partner');
      }}
      onOpenMoments={() => {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        router.push('/moments');
      }}
      onOpenHealth={() => {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        router.push('/health');
      }}
      onOpenSettings={handleOpenSettings}
    />
  );
}
