import React, { useEffect, useMemo, useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { router, usePathname } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import SyncHomeView from '../../components/home/SyncHomeView';
import { selectCinemaHomeHistory } from '../../components/cinema/cinemaHomeHistory';
import { haptic } from '../../constants/haptics';
import { useAppTheme } from '../../context/ThemeContext';
import { useAuth } from '../../hooks/useAuth';
import { useOwnerKey } from '../../hooks/useOwnerKey';
import { useHealthData } from '../../hooks/useHealthData';
import { useWatchHistory } from '../../hooks/browser/useWatchHistory';
import { supabase } from '../../services/supabase';
import type { ProfilesRow } from '../../types/database';

type PartnerProfileSummary = Pick<ProfilesRow, 'id' | 'nickname' | 'username' | 'avatar_url'>;

export default function HomeScreen() {
  const { isDark } = useAppTheme();
  const pathname = usePathname();
  const { user, authEpoch } = useAuth()!;
  const { ownerKey, isOwnerKeyCurrent } = useOwnerKey();
  const {
    mealsStatus,
    waterAmount,
    maxWater,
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
      if (!targetPartnerId || !supabase) {
        if (active && isOwnerKeyCurrent(ownerSnapshot)) {
          setPartnerState({ ownerKey: ownerSnapshot, partnerId: null, profile: null });
        }
        return;
      }
      try {
        const { data } = await supabase
          .from('profiles')
          .select('id, nickname, username, avatar_url')
          .eq('id', targetPartnerId)
          .maybeSingle();
        if (active && isOwnerKeyCurrent(ownerSnapshot)) {
          setPartnerState({
            ownerKey: ownerSnapshot,
            partnerId: targetPartnerId,
            profile: (data as PartnerProfileSummary | null) ?? null,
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

  const healthSummaryText = useMemo(() => {
    const meals = Object.values(mealsStatus || {});
    const mealsDone = meals.filter(Boolean).length;
    const mealsTotal = meals.length || 3;
    if (waterAmount > 0 || mealsDone > 0) {
      return `饮水 ${waterAmount}/${maxWater} ml  三餐 ${mealsDone}/${mealsTotal}`;
    }
    return '记录与共享健康';
  }, [mealsStatus, waterAmount, maxWater]);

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
      {(pathname === '/' || pathname === '/index') && (
        <StatusBar style={isDark ? 'light' : 'dark'} />
      )}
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
          router.navigate('/cinema-home');
        }}
        onPressChat={() => {
          haptic.light();
          router.navigate('/chat');
        }}
        onPressHealth={() => {
          haptic.light();
          router.push('/health');
        }}
        onPressBrowser={() => {
          haptic.light();
          router.push('/browser');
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
