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
import { useOutboxProfileOverlay } from '../../services/offlineOutbox';
import { api } from '../../../convex/_generated/api';
import type { Id } from '../../../convex/_generated/dataModel';

export default function HomeScreen() {
  const { isDark } = useAppTheme();
  const { user, authEpoch } = useAuth()!;
  const {
    streakDays,
    motto,
    partnerId,
    profile,
  } = useHealthData()!;

  const liveMe = useQuery(api.users.getMe, user ? {} : 'skip');
  const profileOverlay = useOutboxProfileOverlay(user?.id);
  const resolvedPartnerId =
    liveMe !== undefined ? (liveMe?.partnerId ?? null) : (partnerId ?? null);
  const partnerRows = useQuery(
    api.users.getProfilesByIds,
    user && resolvedPartnerId ? { ids: [resolvedPartnerId as Id<'users'>] } : 'skip',
  );
  const partnerHit = partnerRows?.[0] ?? null;

  const partnerCardCacheKey =
    user?.id && resolvedPartnerId ? `@home_partner_card_${user.id}_${resolvedPartnerId}` : null;
  const [cachedPartnerCard, setCachedPartnerCard] = useState<{
    key: string;
    name: string | null;
    avatarUrl: string | null;
  } | null>(null);

  useEffect(() => {
    if (!partnerCardCacheKey) return undefined;
    let cancelled = false;
    AsyncStorage.getItem(partnerCardCacheKey)
      .then((raw) => {
        if (cancelled || !raw) return;
        const parsed = JSON.parse(raw) as { name?: string | null; avatarUrl?: string | null };
        if (parsed && typeof parsed === 'object') {
          setCachedPartnerCard({
            key: partnerCardCacheKey,
            name: parsed.name ?? null,
            avatarUrl: parsed.avatarUrl ?? null,
          });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [partnerCardCacheKey]);

  useEffect(() => {
    if (!partnerCardCacheKey || !partnerHit) return;
    const name = partnerHit.nickname?.trim() || partnerHit.username?.trim() || null;
    const avatarUrl = partnerHit.avatarUrl ?? null;
    AsyncStorage.setItem(partnerCardCacheKey, JSON.stringify({ name, avatarUrl })).catch(() => {});
  }, [partnerCardCacheKey, partnerHit]);

  const { watchList } = useWatchHistory(user?.id ?? null, authEpoch);
  const { featured } = useMemo(() => selectCinemaHomeHistory(watchList), [watchList]);

  const selfDisplayName =
    profileOverlay?.nickname?.trim() ||
    liveMe?.nickname?.trim() ||
    profile?.nickname?.trim() ||
    profile?.username?.trim() ||
    '';
  const selfInitial = selfDisplayName ? selfDisplayName.slice(0, 1).toUpperCase() : '';
  const selfAvatarUrl =
    profileOverlay?.avatarLocalUri || liveMe?.avatarUrl || profile?.avatar_url || null;
  const activeCachedPartner =
    partnerCardCacheKey && cachedPartnerCard?.key === partnerCardCacheKey ? cachedPartnerCard : null;
  const partnerDisplayName =
    partnerHit?.nickname?.trim() ||
    partnerHit?.username?.trim() ||
    activeCachedPartner?.name ||
    profile?.bound_partner_nickname ||
    null;
  const partnerAvatarUrl = partnerHit?.avatarUrl ?? activeCachedPartner?.avatarUrl ?? null;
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
        selfAvatarUrl={selfAvatarUrl}
        selfInitial={selfInitial}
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
