import React, { useEffect, useMemo, useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import SyncHomeView from '../../components/home/SyncHomeView';
import { selectCinemaHomeHistory } from '../../components/cinema/cinemaHomeHistory';
import { haptic } from '../../constants/haptics';
import { useAppTheme } from '../../context/ThemeContext';
import { useAuth } from '../../hooks/useAuth';
import { useOwnerKey } from '../../hooks/useOwnerKey';
import { useHealthData } from '../../hooks/useHealthData';
import { useWatchHistory } from '../../hooks/browser/useWatchHistory';
import { api } from '../../../convex/_generated/api';
import type { Id } from '../../../convex/_generated/dataModel';
import { convexClient } from '../../services/convex';

interface PartnerProfileSummary {
  id: string;
  nickname: string | null;
  username: string | null;
  avatar_url: string | null;
}

export default function HomeScreen() {
  const { isDark } = useAppTheme();
  const { user, authEpoch } = useAuth()!;
  const { ownerKey, isOwnerKeyCurrent } = useOwnerKey();
  const {
    streakDays,
    motto,
    partnerId,
    profile,
  } = useHealthData()!;

  const { watchList } = useWatchHistory(user?.id ?? null, authEpoch);
  const { featured } = useMemo(() => selectCinemaHomeHistory(watchList), [watchList]);

  const [partnerState, setPartnerState] = useState<{
    ownerKey: string;
    partnerId: string | null;
    profile: PartnerProfileSummary | null;
  }>({ ownerKey, partnerId: null, profile: null });

  useEffect(() => {
    let active = true;
    const ownerSnapshot = ownerKey;
    const targetPartnerId = partnerId;

    (async () => {
      if (!targetPartnerId || !convexClient) {
        if (active && isOwnerKeyCurrent(ownerSnapshot)) {
          setPartnerState({ ownerKey: ownerSnapshot, partnerId: null, profile: null });
        }
        return;
      }
      try {
        const rows = await convexClient.query(api.users.getProfilesByIds, {
          ids: [targetPartnerId as Id<'users'>],
        });
        const hit = rows?.[0];
        if (active && isOwnerKeyCurrent(ownerSnapshot)) {
          setPartnerState({
            ownerKey: ownerSnapshot,
            partnerId: targetPartnerId,
            profile: hit
              ? {
                  id: hit.id,
                  nickname: hit.nickname,
                  username: hit.username,
                  avatar_url: hit.avatarUrl,
                }
              : null,
          });
        }
      } catch {
        if (active && isOwnerKeyCurrent(ownerSnapshot)) {
          setPartnerState({ ownerKey: ownerSnapshot, partnerId: targetPartnerId, profile: null });
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [partnerId, ownerKey, isOwnerKeyCurrent]);

  const partnerProfile =
    partnerState.ownerKey === ownerKey && partnerState.partnerId === partnerId
      ? partnerState.profile
      : null;

  const selfDisplayName = profile?.nickname?.trim() || profile?.username?.trim() || '';
  const selfInitial = selfDisplayName ? selfDisplayName.slice(0, 1).toUpperCase() : '';
  const partnerDisplayName =
    partnerProfile?.nickname?.trim() || partnerProfile?.username?.trim() || null;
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
    if (partnerId) {
      router.push({
        pathname: '/chat_room',
        params: {
          targetId: partnerId,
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
        selfAvatarUrl={profile?.avatar_url ?? null}
        selfInitial={selfInitial}
        partnerBound={Boolean(partnerId)}
        partnerName={partnerDisplayName}
        partnerAvatarUrl={partnerProfile?.avatar_url ?? null}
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
