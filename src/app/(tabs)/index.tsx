import React, { useEffect, useMemo, useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { router } from 'expo-router';
import { useQuery } from 'convex/react';
import SyncHomeView from '../../components/home/SyncHomeView';
import { selectCinemaHomeHistory } from '../../components/cinema/cinemaHomeHistory';
import { haptic } from '../../constants/haptics';
import { useAppTheme } from '../../context/ThemeContext';
import { useAuth } from '../../hooks/useAuth';
import { useHealthData } from '../../hooks/useHealthData';
import { useWatchHistory } from '../../hooks/browser/useWatchHistory';
import { getCachedProfileSync } from '../../hooks/profile/useProfileCache';
import { useOutboxProfileOverlay } from '../../services/offlineOutbox';
import {
  getHomePartnerCardSync,
  setHomePartnerCardSync,
} from '../../services/coldStartHydration';
import { api } from '../../../convex/_generated/api';
import type { Id } from '../../../convex/_generated/dataModel';

export default function HomeScreen() {
  const { isDark } = useAppTheme();
  const { user, authEpoch, isConvexAuthenticated } = useAuth()!;
  const {
    streakDays,
    motto,
    partnerId,
    profile,
  } = useHealthData()!;

  const uid = user?.id ?? null;
  const cachedProfileSync = getCachedProfileSync(uid);
  const preloadedPartnerCard = getHomePartnerCardSync(uid);

  const liveMe = useQuery(api.users.getMe, uid && isConvexAuthenticated ? {} : 'skip');
  const profileOverlay = useOutboxProfileOverlay(uid);
  const resolvedPartnerId =
    liveMe !== undefined
      ? (liveMe?.partnerId ?? null)
      : (partnerId ?? preloadedPartnerCard?.partnerId ?? cachedProfileSync?.bound_partner_id ?? null);
  const partnerRows = useQuery(
    api.users.getProfilesByIds,
    uid && isConvexAuthenticated && resolvedPartnerId
      ? { ids: [resolvedPartnerId as Id<'users'>] }
      : 'skip',
  );
  const partnerHit = partnerRows?.[0] ?? null;

  // 兼容迁移旧双跳缓存 key（仅当单跳 V2 快照缺失时兜底一次）
  const legacyPartnerCardKey =
    uid && resolvedPartnerId && !preloadedPartnerCard
      ? `@home_partner_card_${uid}_${resolvedPartnerId}`
      : null;
  const [legacyCard, setLegacyCard] = useState<{
    key: string;
    name: string | null;
    avatarUrl: string | null;
  } | null>(null);

  useEffect(() => {
    if (!legacyPartnerCardKey || !uid || !resolvedPartnerId) return undefined;
    let cancelled = false;
    AsyncStorage.getItem(legacyPartnerCardKey)
      .then((raw) => {
        if (cancelled || !raw) return;
        const parsed = JSON.parse(raw) as { name?: string | null; avatarUrl?: string | null };
        if (parsed && typeof parsed === 'object') {
          const next = {
            key: legacyPartnerCardKey,
            name: parsed.name ?? null,
            avatarUrl: parsed.avatarUrl ?? null,
          };
          setLegacyCard(next);
          setHomePartnerCardSync(uid, {
            partnerId: resolvedPartnerId,
            partnerName: next.name,
            partnerAvatarUrl: next.avatarUrl,
            updatedAt: Date.now(),
          });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [legacyPartnerCardKey, uid, resolvedPartnerId]);

  // 静默同步单跳快照：当云端确认解绑或搭子资料更新时立即落盘，保证下次重启第 0 帧原样复原
  useEffect(() => {
    if (!uid) return;
    if (liveMe !== undefined && !liveMe?.partnerId) {
      setHomePartnerCardSync(uid, {
        partnerId: null,
        partnerName: null,
        partnerAvatarUrl: null,
        updatedAt: Date.now(),
      });
      return;
    }
    if (resolvedPartnerId && partnerHit) {
      const name = partnerHit.nickname?.trim() || partnerHit.username?.trim() || null;
      const avatarUrl = partnerHit.avatarUrl ?? null;
      setHomePartnerCardSync(uid, {
        partnerId: resolvedPartnerId,
        partnerName: name,
        partnerAvatarUrl: avatarUrl,
        updatedAt: Date.now(),
      });
    }
  }, [uid, liveMe, resolvedPartnerId, partnerHit]);

  const { watchList } = useWatchHistory(uid, authEpoch);
  const { featured } = useMemo(() => selectCinemaHomeHistory(watchList), [watchList]);

  const userMetaNickname =
    typeof user?.user_metadata?.nickname === 'string' ? user.user_metadata.nickname.trim() : '';
  const userMetaAvatar =
    typeof user?.user_metadata?.avatar_url === 'string' ? user.user_metadata.avatar_url : null;

  const selfDisplayName =
    profileOverlay?.nickname?.trim() ||
    liveMe?.nickname?.trim() ||
    profile?.nickname?.trim() ||
    cachedProfileSync?.nickname?.trim() ||
    profile?.username?.trim() ||
    userMetaNickname ||
    '';
  const selfInitial = selfDisplayName ? selfDisplayName.slice(0, 1).toUpperCase() : '';
  const selfAvatarUrl =
    profileOverlay?.avatarLocalUri ||
    liveMe?.avatarUrl ||
    profile?.avatar_url ||
    cachedProfileSync?.avatar_url ||
    userMetaAvatar ||
    null;

  const matchedPreloadedPartner =
    resolvedPartnerId && preloadedPartnerCard?.partnerId === resolvedPartnerId
      ? preloadedPartnerCard
      : null;
  const activeLegacyPartner =
    legacyPartnerCardKey && legacyCard?.key === legacyPartnerCardKey ? legacyCard : null;

  const partnerDisplayName =
    partnerHit?.nickname?.trim() ||
    partnerHit?.username?.trim() ||
    matchedPreloadedPartner?.partnerName ||
    activeLegacyPartner?.name ||
    profile?.bound_partner_nickname ||
    cachedProfileSync?.bound_partner_nickname ||
    null;
  const partnerAvatarUrl =
    partnerHit?.avatarUrl ??
    matchedPreloadedPartner?.partnerAvatarUrl ??
    activeLegacyPartner?.avatarUrl ??
    null;
  const partnerInitial = partnerDisplayName ? partnerDisplayName.slice(0, 1).toUpperCase() : '';

  // 保持 Figma `247:428` 原稿固定副标题，不随当日饮水/三餐数据覆盖
  const healthSummaryText = '记录与共享健康';

  const partnerFooterText = useMemo(() => {
    if (streakDays > 0) return `在一起的每一天  已连续打卡 ${streakDays} 天`;
    return '在一起的每一天';
  }, [streakDays]);

  const recentActivitySubtitle = useMemo(() => {
    if (featured?.title) {
      const ep = featured.episodeLabel?.trim();
      return ep ? `继续观看 ${featured.title} ${ep}` : `继续观看 ${featured.title}`;
    }
    return '继续上次观看';
  }, [featured]);

  const handlePressPartner = () => {
    haptic.light();
    if (resolvedPartnerId) {
      router.push({
        pathname: '/chat_room',
        params: {
          targetId: resolvedPartnerId,
          targetName: partnerDisplayName || '我的搭子',
        },
      });
    } else {
      router.push('/bind_partner');
    }
  };

  return (
    <View style={styles.root}>
      <SyncHomeView
        dark={isDark}
        subtitle={motto?.trim() || '与你的搭子，共享日常'}
        selfId={uid}
        selfAvatarUrl={selfAvatarUrl}
        selfInitial={selfInitial}
        partnerId={resolvedPartnerId}
        partnerBound={Boolean(resolvedPartnerId)}
        partnerName={partnerDisplayName}
        partnerAvatarUrl={partnerAvatarUrl}
        partnerInitial={partnerInitial}
        partnerFooterText={partnerFooterText}
        healthSummaryText={healthSummaryText}
        recentActivitySubtitle={recentActivitySubtitle}
        onPressPartner={handlePressPartner}
        onPressCinema={() => {
          haptic.light();
          router.push('/cinema');
        }}
        onPressChat={() => {
          haptic.light();
          router.navigate('/chat');
        }}
        onPressHealth={() => {
          haptic.light();
          router.push('/health');
        }}
        onPressMoments={() => {
          haptic.light();
          router.push('/moments');
        }}
        onPressRecentActivity={() => {
          haptic.light();
          router.push({
            pathname: '/browser/watch-history',
            params: { origin: 'cinema-home' },
          });
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    ...(Platform.OS === 'web' ? { minHeight: '100%' } : null),
  },
});
