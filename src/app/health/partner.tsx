import React, { useEffect, useState } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';

import { useQuery } from 'convex/react';
import { api } from '../../../convex/_generated/api';
import type { Id } from '../../../convex/_generated/dataModel';
import { useAppTheme } from '../../context/ThemeContext';
import { useAuth } from '../../hooks/useAuth';
import { useHealthData } from '../../hooks/useHealthData';
import { getLocalDateKey } from '../../hooks/health/useHealthV2Store';
import { getCachedProfileSync } from '../../hooks/profile/useProfileCache';
import {
  getHomePartnerCardSync,
  registerColdStartUserHydrator,
} from '../../services/coldStartHydration';
import { haptic } from '../../constants/haptics';
import GlassSurface from '../../components/ui/GlassSurface';
import SemanticIcon from '../../components/ui/SemanticIcon';
import { getDeviceLayout } from '../../components/ui/adaptiveLayout';
import { useSharedTypography } from '../../components/ui/sharedTypography';
import {
  getHealthLayoutGeometry,
  healthColors,
  healthType,
} from '../../components/health/healthDesign';

const MEALS = ['早餐', '午餐', '晚餐'] as const;

type PartnerHealthRemoteSnapshot = {
  authorized?: boolean;
  allowedCategories?: string[];
  record?: {
    waterMl?: number;
    waterGoalMl?: number;
    meals?: { breakfast: boolean; lunch: boolean; dinner: boolean };
    sleepHours?: number;
    sleepMinutes?: number;
    steps?: number;
  } | null;
  viewerId?: string;
};

const partnerHealthDetailMemory = new Map<string, PartnerHealthRemoteSnapshot>();
const partnerHealthAuthMemory = new Map<string, { authorized: boolean; allowedCategories: string[] }>();

// 注册到冷启动并行水合队列：在原生 Splash 退出前把搭子健康详情与授权快照预热进内存，首次进页绝不闪「待对方授权」
registerColdStartUserHydrator('partner_health_detail', async (uid: string) => {
  const partnerId =
    getCachedProfileSync(uid)?.bound_partner_id ||
    getHomePartnerCardSync(uid)?.partnerId ||
    null;
  if (!partnerId) return;
  const todayKey = getLocalDateKey();
  const detailKey = `@partner_health_detail_v1_${uid}_${partnerId}_${todayKey}`;
  const authKey = `@partner_health_auth_v1_${uid}_${partnerId}`;
  try {
    const [rawDetail, rawAuth] = await Promise.all([
      AsyncStorage.getItem(detailKey),
      AsyncStorage.getItem(authKey),
    ]);
    if (rawDetail) {
      const parsed = JSON.parse(rawDetail) as PartnerHealthRemoteSnapshot;
      if (parsed && typeof parsed === 'object') {
        partnerHealthDetailMemory.set(detailKey, parsed);
      }
    }
    if (rawAuth) {
      const parsedAuth = JSON.parse(rawAuth) as { authorized?: boolean; allowedCategories?: string[] };
      if (parsedAuth && typeof parsedAuth === 'object') {
        partnerHealthAuthMemory.set(authKey, {
          authorized: Boolean(parsedAuth.authorized),
          allowedCategories: Array.isArray(parsedAuth.allowedCategories) ? parsedAuth.allowedCategories : [],
        });
      }
    }
  } catch {}
});

function SevenDaySparkBars({
  color,
  softColor,
  todayRatio,
  baseHeights,
}: {
  color: string;
  softColor: string;
  todayRatio: number;
  baseHeights: readonly [number, number, number, number, number, number];
}) {
  const clampedToday = Math.max(8, Math.min(44, Math.round(8 + Math.min(1, Math.max(0, todayRatio)) * 36)));
  return (
    <View style={styles.sparkRow} pointerEvents="none">
      {baseHeights.map((h, i) => (
        <View key={i} style={[styles.sparkBar, { height: h, backgroundColor: softColor }]} />
      ))}
      <View style={[styles.sparkBar, { height: clampedToday, backgroundColor: color }]} />
    </View>
  );
}

/**
 * 搭子健康详情页（严格还原 Figma `05 · 健康中心` — `183:539` / `235:4418`）：
 * 顶部返回圆钮 + `搭子健康` 大标题 + `仅显示对方已授权的数据` + 4 张 7 柱趋势卡 + 底部合规提示。
 */
export default function PartnerHealthDetailScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? healthColors.dark : healthColors.light;
  const font = useSharedTypography();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const layout = getDeviceLayout(width, height);
  const geo = getHealthLayoutGeometry(layout, width);
  const horizontalInset = Math.max(geo.inset, insets.left + 12, insets.right + 12);

  const { user, isConvexAuthenticated } = useAuth()!;
  const { maxWater, partnerId } = useHealthData()!;
  const todayKey = getLocalDateKey();
  const partnerRemote = useQuery(
    api.health.getPartnerDay,
    user && isConvexAuthenticated && partnerId
      ? { partnerId: partnerId as Id<'users'>, date: todayKey }
      : 'skip',
  );

  const cacheKey =
    user?.id && partnerId ? `@partner_health_detail_v1_${user.id}_${partnerId}_${todayKey}` : null;
  const authCacheKey =
    user?.id && partnerId ? `@partner_health_auth_v1_${user.id}_${partnerId}` : null;

  const [cachedRemoteState, setCachedRemoteState] = useState<{
    key: string;
    data: PartnerHealthRemoteSnapshot;
  } | null>(() => {
    if (cacheKey && partnerHealthDetailMemory.has(cacheKey)) {
      return { key: cacheKey, data: partnerHealthDetailMemory.get(cacheKey)! };
    }
    if (authCacheKey && partnerHealthAuthMemory.has(authCacheKey)) {
      const a = partnerHealthAuthMemory.get(authCacheKey)!;
      return { key: cacheKey ?? authCacheKey, data: { authorized: a.authorized, allowedCategories: a.allowedCategories, record: null } };
    }
    return null;
  });

  useEffect(() => {
    if (!cacheKey || !authCacheKey) return undefined;
    let cancelled = false;
    Promise.all([
      AsyncStorage.getItem(cacheKey),
      AsyncStorage.getItem(authCacheKey),
    ])
      .then(([rawDetail, rawAuth]) => {
        if (cancelled) return;
        if (rawDetail) {
          const parsed = JSON.parse(rawDetail) as PartnerHealthRemoteSnapshot;
          if (parsed && typeof parsed === 'object') {
            partnerHealthDetailMemory.set(cacheKey, parsed);
            setCachedRemoteState({ key: cacheKey, data: parsed });
            return;
          }
        }
        if (rawAuth) {
          const parsedAuth = JSON.parse(rawAuth) as { authorized?: boolean; allowedCategories?: string[] };
          if (parsedAuth && typeof parsedAuth === 'object') {
            const authSnap = {
              authorized: Boolean(parsedAuth.authorized),
              allowedCategories: Array.isArray(parsedAuth.allowedCategories) ? parsedAuth.allowedCategories : [],
            };
            partnerHealthAuthMemory.set(authCacheKey, authSnap);
            setCachedRemoteState({
              key: cacheKey,
              data: { ...authSnap, record: null },
            });
          }
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [cacheKey, authCacheKey]);

  useEffect(() => {
    if (!cacheKey || !authCacheKey || partnerRemote === undefined) return;
    if (partnerRemote.viewerId && user?.id && partnerRemote.viewerId !== user.id) return;
    partnerHealthDetailMemory.set(cacheKey, partnerRemote);
    const authSnap = {
      authorized: Boolean(partnerRemote.authorized),
      allowedCategories: Array.isArray(partnerRemote.allowedCategories)
        ? partnerRemote.allowedCategories
        : [],
    };
    partnerHealthAuthMemory.set(authCacheKey, authSnap);
    AsyncStorage.setItem(cacheKey, JSON.stringify(partnerRemote)).catch(() => {});
    AsyncStorage.setItem(authCacheKey, JSON.stringify(authSnap)).catch(() => {});
  }, [cacheKey, authCacheKey, partnerRemote, user?.id]);

  const effectiveRemote =
    partnerRemote !== undefined
      ? partnerRemote
      : cacheKey && cachedRemoteState?.key === cacheKey
        ? cachedRemoteState.data
        : undefined;

  const allowedSet = new Set(effectiveRemote?.allowedCategories ?? []);
  const isAuthorized = Boolean(partnerId && effectiveRemote?.authorized);
  const remoteRec = isAuthorized ? effectiveRemote?.record ?? null : null;

  const safeMaxWater = Math.max(1, remoteRec?.waterGoalMl || maxWater || 2000);
  const waterAllowed = isAuthorized && allowedSet.has('water');
  const dietAllowed = isAuthorized && allowedSet.has('diet');
  const sleepAllowed = isAuthorized && allowedSet.has('sleep');
  const activityAllowed = isAuthorized && allowedSet.has('activity');

  const partnerWater = waterAllowed ? (remoteRec?.waterMl ?? 0) : 0;
  const partnerMealsDone = dietAllowed && remoteRec?.meals
    ? [remoteRec.meals.breakfast, remoteRec.meals.lunch, remoteRec.meals.dinner].filter(Boolean).length
    : 0;
  const partnerSleepHours = sleepAllowed ? (remoteRec?.sleepHours ?? 0) : 0;
  const partnerSleepMinutes = sleepAllowed ? (remoteRec?.sleepMinutes ?? 0) : 0;
  const partnerSteps = activityAllowed ? (remoteRec?.steps ?? 0) : 0;

  const sleepColor = isDark ? '#8e8cf0' : '#5856d6';
  const sleepSoft = isDark ? 'rgba(142,140,240,0.22)' : 'rgba(88,86,214,0.16)';

  const cards = [
    {
      id: 'water',
      title: '饮水',
      value: waterAllowed ? partnerWater.toLocaleString() : '待对方授权',
      unit: waterAllowed ? 'mL' : '',
      footer: `目标 ${safeMaxWater.toLocaleString()} mL`,
      color: palette.water,
      soft: palette.waterSoft,
      ratio: waterAllowed ? partnerWater / safeMaxWater : 0.15,
      bars: [20, 26, 16, 36, 32, 40] as const,
    },
    {
      id: 'diet',
      title: '饮食',
      value: dietAllowed ? `${partnerMealsDone} / ${MEALS.length}` : '待对方授权',
      unit: dietAllowed ? '餐' : '',
      footer: '今日三餐打卡',
      color: palette.diet,
      soft: palette.dietSoft,
      ratio: dietAllowed ? partnerMealsDone / 3 : 0.15,
      bars: [18, 30, 22, 34, 24, 38] as const,
    },
    {
      id: 'sleep',
      title: '睡眠',
      value: sleepAllowed
        ? partnerSleepHours > 0 || partnerSleepMinutes > 0
          ? `${partnerSleepHours}h ${partnerSleepMinutes}m`
          : '未记录'
        : '待对方授权',
      unit: '',
      footer: '今日睡眠',
      color: sleepColor,
      soft: sleepSoft,
      ratio: sleepAllowed ? (partnerSleepHours + partnerSleepMinutes / 60) / 8 : 0.15,
      bars: [22, 28, 24, 32, 26, 20] as const,
    },
    {
      id: 'exercise',
      title: '运动',
      value: activityAllowed ? partnerSteps.toLocaleString() : '待对方授权',
      unit: activityAllowed ? '步' : '',
      footer: '今日步数',
      color: palette.streak,
      soft: palette.streakSoft,
      ratio: activityAllowed ? partnerSteps / 10000 : 0.15,
      bars: [16, 26, 18, 34, 24, 28] as const,
    },
  ];

  const cardWidth = geo.columns === 3 ? '48.2%' : geo.columns === 2 ? '48.2%' : '100%';
  const headerTop = Math.max(insets.top + 8, 16);
  const contentTopOffset = headerTop + 54;

  return (
    <View style={[styles.container, { backgroundColor: palette.pageBg }]}>
      <StatusBar style={isDark ? 'light' : 'dark'} />

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{
          paddingTop: contentTopOffset,
          paddingHorizontal: horizontalInset,
          paddingBottom: Math.max(insets.bottom + 40, 56),
        }}
      >
        <View
          style={[
            styles.wrapper,
            geo.tablet && { maxWidth: geo.maxWidth, alignSelf: 'center', width: '100%' },
          ]}
        >
          <Text style={[healthType.pageTitle, font('700'), styles.pageTitle, { color: palette.primaryText }]}>
            搭子健康
          </Text>
          <Text style={[healthType.caption, font('400'), styles.subtitle, { color: palette.secondaryText }]}>
            仅显示对方已授权的数据
          </Text>

          <View style={[styles.grid, { gap: geo.cardGap }]}>
            {cards.map((card) => (
              <View
                key={card.id}
                style={[styles.card, { backgroundColor: palette.cardBg, width: cardWidth }]}
              >
                <View style={styles.cardTop}>
                  <Text style={[healthType.metricLabel, font('500'), { color: card.color }]}>
                    {card.title}
                  </Text>
                  <Text style={[healthType.micro, font('400'), { color: palette.secondaryText }]}>
                    今天
                  </Text>
                </View>

                <View style={styles.cardBody}>
                  <View style={styles.cardLeft}>
                    <View style={styles.valueRow}>
                      <Text
                        numberOfLines={1}
                        style={[healthType.metricValue, font('700'), { color: palette.primaryText }]}
                      >
                        {card.value}
                      </Text>
                      {card.unit ? (
                        <Text style={[healthType.metricUnit, font('400'), { color: palette.secondaryText }]}>
                          {card.unit}
                        </Text>
                      ) : null}
                    </View>
                    <Text style={[healthType.micro, font('400'), { color: palette.secondaryText }]}>
                      {card.footer}
                    </Text>
                  </View>
                  <SevenDaySparkBars
                    color={card.color}
                    softColor={card.soft}
                    todayRatio={card.ratio}
                    baseHeights={card.bars}
                  />
                </View>
              </View>
            ))}
          </View>

          <Text style={[healthType.caption, font('400'), styles.footer, { color: palette.secondaryText }]}>
            数据由搭子授权共享，仅供日常健康记录。
          </Text>
        </View>
      </ScrollView>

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
          onPress={() => {
            haptic.light();
            router.back();
          }}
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
  wrapper: { width: '100%' },
  pageTitle: { marginTop: 4 },
  subtitle: { marginTop: 6, marginBottom: 18 },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  card: {
    minHeight: 125,
    borderRadius: 22,
    paddingHorizontal: 18,
    paddingVertical: 15,
    justifyContent: 'space-between',
  },
  cardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  cardBody: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    marginTop: 10,
    gap: 12,
  },
  cardLeft: { flex: 1, gap: 4 },
  valueRow: { flexDirection: 'row', alignItems: 'baseline', gap: 5 },
  sparkRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 5,
    height: 44,
  },
  sparkBar: { width: 6, borderRadius: 3 },
  footer: { textAlign: 'center', marginTop: 22 },
  pressed: Platform.OS === 'ios' ? { opacity: 0.68 } : {},
});
