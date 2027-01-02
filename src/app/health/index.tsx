import React, { useMemo, useState } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useQuery } from 'convex/react';

import { api } from '../../../convex/_generated/api';
import type { Id } from '../../../convex/_generated/dataModel';
import { useHealthData } from '../../hooks/useHealthData';
import { useAuth } from '../../hooks/useAuth';
import { useHealthV2Store, type HealthCategoryKey } from '../../hooks/health/useHealthV2Store';
import { useHealthPrefsStore } from '../../hooks/health/useHealthPrefsStore';
import { useOutboxPartnerAuthOverlay } from '../../services/offlineOutbox';
import { getHomePartnerCardSync } from '../../services/coldStartHydration';
import { useAppTheme } from '../../context/ThemeContext';
import { haptic } from '../../constants/haptics';
import GlassSurface from '../../components/ui/GlassSurface';
import SemanticIcon from '../../components/ui/SemanticIcon';
import SpringGlassPressable from '../../components/ui/SpringGlassPressable';
import ChatAvatar from '../../components/chat/ChatAvatar';
import HealthGoalAndManageModals, { type HealthModalKind } from '../../components/health/HealthGoalAndManageModals';
import { getDeviceLayout } from '../../components/ui/adaptiveLayout';
import { useSharedTypography } from '../../components/ui/sharedTypography';
import {
  formatHealthDateLabel,
  getHealthLayoutGeometry,
  healthColors,
  healthType,
} from '../../components/health/healthDesign';

const MEALS = ['早餐', '午餐', '晚餐'] as const;
const SHARING_LABELS: Record<string, string> = {
  water: '饮水',
  diet: '饮食',
  activity: '活动',
  sleep: '睡眠',
  body: '身体测量',
  mental: '心理健康',
  habits: '生活习惯',
  medication: '用药',
  cycle: '经期管理',
};
type HealthSegment = 'summary' | 'sharing' | 'browse';

interface SparkBarProps {
  color: string;
  softColor: string;
  todayRatio: number;
  baseHeights: readonly [number, number, number, number, number, number];
}

/**
 * Figma `05 · 健康中心` 摘要卡片右侧 7 柱微图（`179:440` / `207:1194`）：
 * 前 6 根使用柔和半透明底色，第 7 根（今日）按实时进度动态高亮。
 */
function SevenDaySparkBars({ color, softColor, todayRatio, baseHeights }: SparkBarProps) {
  const clampedToday = Math.max(8, Math.min(44, Math.round(8 + Math.min(1, Math.max(0, todayRatio)) * 36)));
  return (
    <View style={styles.sparkRow} pointerEvents="none">
      {baseHeights.map((h, i) => (
        <View
          key={i}
          style={[styles.sparkBar, { height: h, backgroundColor: softColor }]}
        />
      ))}
      <View style={[styles.sparkBar, { height: clampedToday, backgroundColor: color }]} />
    </View>
  );
}

interface SummaryCardSpec {
  id: string;
  category: HealthCategoryKey;
  title: string;
  topTag: string;
  value: string;
  unit: string;
  footer: string;
  color: string;
  soft: string;
  showBars: boolean;
  ratio: number;
  bars: readonly [number, number, number, number, number, number];
}

/**
 * 健康中心一级主页（严格还原 Figma `05 · 健康中心` — `179:440` 摘要 / `183:474` 共享 / `182:438` 浏览）：
 * - 「摘要」页纯粹展示 10 张健康指标摘要卡（步数 / 睡眠 / 饮水 / 运动 / 饮食 / 体重 / 心情 / 生活习惯 / 用药管理 / 经期管理），
 *   点击任意卡片进入对应二级详情页 `/health/[category]` 进行记录与查看；
 * - 「共享」页展示与你共享 / 你共享的数据 / 共同目标；
 * - 「浏览」页展示全部健康分类，点击直达对应二级详情页；
 * - 完整保留 FINAL-2 设备日期回拨提示横幅。
 */
export default function HealthDetailScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? healthColors.dark : healthColors.light;
  const font = useSharedTypography();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const layout = getDeviceLayout(width, height);
  const geo = getHealthLayoutGeometry(layout, width);
  const horizontalInset = Math.max(geo.inset, insets.left + 12, insets.right + 12);

  const { user, isConvexAuthenticated } = useAuth()!;
  const {
    mealsStatus,
    waterAmount,
    maxWater,
    partnerId,
    partnerData,
    profile,
    dateAnomalyNotice,
    clearDateAnomalyNotice,
  } = useHealthData()!;

  const { data: v2, updateData: updateV2 } = useHealthV2Store(user?.id);
  const { prefs: healthPrefs } = useHealthPrefsStore(user?.id);
  const partnerAuthOverlay = useOutboxPartnerAuthOverlay(user?.id, partnerId);
  const livePartnerAuth = useQuery(
    api.health.getMyAuthorization,
    user && isConvexAuthenticated && partnerId ? { granteeId: partnerId as Id<'users'> } : 'skip',
  );
  const livePartnerProfiles = useQuery(
    api.users.getProfilesByIds,
    user && isConvexAuthenticated && partnerId ? { ids: [partnerId as Id<'users'>] } : 'skip',
  );
  const livePartnerProfile = livePartnerProfiles?.[0] ?? null;

  const partnerCardSnap = getHomePartnerCardSync(user?.id);
  const partnerDisplayName =
    (livePartnerProfile?.nickname || livePartnerProfile?.username || '').trim() ||
    (partnerCardSnap?.partnerId === partnerId ? partnerCardSnap?.partnerName : null) ||
    profile?.bound_partner_nickname ||
    '我的搭子';
  const partnerDisplayAvatar =
    livePartnerProfile?.avatarUrl ??
    (partnerCardSnap?.partnerId === partnerId ? partnerCardSnap?.partnerAvatarUrl : null);

  const [segment, setSegment] = useState<HealthSegment>('summary');
  const [sharedGoalModal, setSharedGoalModal] = useState<HealthModalKind>(null);
  const [todayLabel] = useState(() => formatHealthDateLabel(new Date()));

  const summaryPrefs = (healthPrefs.summaryItems as Record<string, boolean> | undefined) ?? null;

  // 合并优先级：离线乐观授权 Overlay > 实时云端授权 > 统一冷启动预热的本地共享偏好
  const sharingPrefs = useMemo<Record<string, boolean>>(() => {
    const base: Record<string, boolean> = { ...healthPrefs.sharingPerms };
    if (partnerAuthOverlay) {
      const allowed = new Set(partnerAuthOverlay.active ? partnerAuthOverlay.allowedCategories : []);
      const out: Record<string, boolean> = {};
      for (const key of Object.keys(SHARING_LABELS)) {
        out[key] = allowed.has(key);
      }
      return out;
    }
    if (livePartnerAuth !== undefined && livePartnerAuth !== null) {
      const allowed = new Set(livePartnerAuth.active ? livePartnerAuth.allowedCategories : []);
      const out: Record<string, boolean> = {};
      for (const key of Object.keys(SHARING_LABELS)) {
        out[key] = allowed.has(key);
      }
      return out;
    }
    return base;
  }, [healthPrefs.sharingPerms, partnerAuthOverlay, livePartnerAuth]);

  const enabledSharingNames = Object.entries(sharingPrefs)
    .filter(([, enabled]) => Boolean(enabled))
    .map(([key]) => SHARING_LABELS[key])
    .filter((x): x is string => Boolean(x));
  const sharingSummaryText =
    enabledSharingNames.length > 0
      ? `已向搭子共享 ${enabledSharingNames.length} 项（${enabledSharingNames.join('、')}）`
      : '当前未向搭子共享任何健康数据';

  const safeMaxWater = Math.max(1, maxWater || 2000);
  const waterRatio = Math.min(1, Math.max(0, waterAmount / safeMaxWater));
  const waterPercent = Math.round(waterRatio * 100);
  const mealsDoneCount = MEALS.filter((m) => Boolean(mealsStatus?.[m])).length;
  const mealsRatio = mealsDoneCount / MEALS.length;

  const partnerMeals = partnerData?.mealsStatus || {};
  const partnerMealsDone = MEALS.filter((m) => Boolean(partnerMeals[m])).length;
  const partnerWater = partnerData?.waterAmount ?? 0;
  const partnerWaterPercent = Math.min(100, Math.round((partnerWater / safeMaxWater) * 100));

  const metricCardWidth =
    geo.columns === 3 ? '31.5%' : geo.columns === 2 ? '48.2%' : '100%';

  const openCategoryDetail = (cat: HealthCategoryKey) => {
    haptic.light();
    router.push({ pathname: '/health/[category]', params: { category: cat } });
  };

  const sleepTotalHours = v2.sleepHours + v2.sleepMinutes / 60;
  const sleepText =
    sleepTotalHours > 0 ? `${v2.sleepHours}小时${v2.sleepMinutes}分钟` : '未记录';
  const habitsDoneCount = v2.habits.filter((h) => h.done).length;
  const medsTakenCount = v2.medPlans.filter((m) => m.taken).length;

  const sleepColor = isDark ? '#8e8cf0' : '#5856d6';
  const sleepSoft = isDark ? 'rgba(142,140,240,0.22)' : 'rgba(88,86,214,0.16)';
  const bodyColor = isDark ? '#64d2ff' : '#32ade6';
  const bodySoft = isDark ? 'rgba(100,210,255,0.22)' : 'rgba(50,173,230,0.18)';
  const habitsColor = isDark ? '#ff9f0a' : '#e07a14';
  const habitsSoft = isDark ? 'rgba(255,159,10,0.22)' : 'rgba(224,122,20,0.16)';
  const medColor = isDark ? '#bf5af2' : '#af52de';
  const medSoft = isDark ? 'rgba(191,90,242,0.22)' : 'rgba(175,82,222,0.16)';
  const cycleColor = isDark ? '#ff375f' : '#ff2d55';
  const cycleSoft = isDark ? 'rgba(255,55,95,0.22)' : 'rgba(255,45,85,0.16)';

  // 严格按 Figma 179:440 顺序排列的 10 张摘要卡片
  const summaryCards: readonly SummaryCardSpec[] = [
    {
      id: 'steps',
      category: 'activity',
      title: '步数',
      topTag: '今天',
      value: v2.steps.toLocaleString(),
      unit: '步',
      footer: '过去7天',
      color: palette.diet,
      soft: palette.dietSoft,
      showBars: true,
      ratio: Math.min(1, v2.steps / Math.max(1, v2.stepGoal)),
      bars: [18, 30, 22, 34, 24, 38],
    },
    {
      id: 'sleep',
      category: 'sleep',
      title: '睡眠',
      topTag: '今天',
      value: sleepText,
      unit: '',
      footer: '过去7天',
      color: sleepColor,
      soft: sleepSoft,
      showBars: true,
      ratio: Math.min(1, sleepTotalHours / Math.max(1, v2.sleepGoalHours)),
      bars: [26, 20, 34, 28, 20, 30],
    },
    {
      id: 'water',
      category: 'water',
      title: '饮水',
      topTag: '今天',
      value: waterAmount.toLocaleString(),
      unit: 'mL',
      footer: `目标 ${safeMaxWater.toLocaleString()} mL`,
      color: palette.water,
      soft: palette.waterSoft,
      showBars: true,
      ratio: waterRatio,
      bars: [18, 28, 36, 24, 32, 40],
    },
    {
      id: 'exercise',
      category: 'activity',
      title: '运动',
      topTag: '今天',
      value: String(v2.activeMinutes),
      unit: '分钟',
      footer: '过去7天',
      color: palette.streak,
      soft: palette.streakSoft,
      showBars: true,
      ratio: Math.min(1, v2.activeMinutes / Math.max(1, v2.activeMinutesGoal)),
      bars: [14, 26, 18, 36, 28, 32],
    },
    {
      id: 'diet',
      category: 'diet',
      title: '饮食',
      topTag: '',
      value: `${mealsDoneCount} / ${MEALS.length}`,
      unit: '餐',
      footer: '今日三餐记录',
      color: palette.diet,
      soft: palette.dietSoft,
      showBars: true,
      ratio: mealsRatio,
      bars: [20, 32, 24, 36, 28, 40],
    },
    {
      id: 'weight',
      category: 'body',
      title: '体重',
      topTag: '',
      value: v2.weightKg || '--',
      unit: 'kg',
      footer: '最近一次记录',
      color: bodyColor,
      soft: bodySoft,
      showBars: false,
      ratio: 0.5,
      bars: [20, 20, 20, 20, 20, 20],
    },
    {
      id: 'mental',
      category: 'mental',
      title: '心情',
      topTag: '',
      value: v2.mood || '未记录',
      unit: '',
      footer: '今日心情记录',
      color: palette.streak,
      soft: palette.streakSoft,
      showBars: false,
      ratio: 0.7,
      bars: [20, 20, 20, 20, 20, 20],
    },
    {
      id: 'habits',
      category: 'habits',
      title: '生活习惯',
      topTag: '',
      value: `${habitsDoneCount} / ${v2.habits.length}`,
      unit: '已完成',
      footer: '今日目标',
      color: habitsColor,
      soft: habitsSoft,
      showBars: false,
      ratio: habitsDoneCount / Math.max(1, v2.habits.length),
      bars: [20, 20, 20, 20, 20, 20],
    },
    {
      id: 'medication',
      category: 'medication',
      title: '用药管理',
      topTag: '',
      value: v2.medsEnabled ? `${medsTakenCount} / ${v2.medPlans.length}` : '尚未设置',
      unit: v2.medsEnabled ? '次' : '',
      footer: v2.medsEnabled ? '今日用药计划' : '可在编辑中启用或隐藏',
      color: medColor,
      soft: medSoft,
      showBars: false,
      ratio: 0.2,
      bars: [20, 20, 20, 20, 20, 20],
    },
    {
      id: 'cycle',
      category: 'cycle',
      title: '经期管理',
      topTag: '',
      value: v2.cycleEnabled ? v2.cycleStatus : '尚未设置',
      unit: '',
      footer: v2.cycleEnabled ? `本次已记录 ${v2.cycleDaysLogged} 天` : '可在编辑中启用或隐藏',
      color: cycleColor,
      soft: cycleSoft,
      showBars: false,
      ratio: 0.2,
      bars: [20, 20, 20, 20, 20, 20],
    },
  ];

  const browseCategories: readonly {
    key: HealthCategoryKey | 'partner' | 'goals';
    title: string;
    desc: string;
    color: string;
  }[] = [
    {
      key: 'activity',
      title: '活动',
      desc: v2.steps > 0 ? `今日 ${v2.steps.toLocaleString()} 步 · 运动 ${v2.activeMinutes} 分钟` : '步数、步行距离与每日运动时长',
      color: palette.diet,
    },
    {
      key: 'sleep',
      title: '睡眠',
      desc: sleepTotalHours > 0 ? `昨夜睡眠 ${sleepText}` : '睡眠时长、入睡与起床记录',
      color: sleepColor,
    },
    {
      key: 'water',
      title: '饮水',
      desc: `今日 ${waterAmount.toLocaleString()} mL · 目标 ${safeMaxWater.toLocaleString()} mL`,
      color: palette.water,
    },
    {
      key: 'diet',
      title: '饮食',
      desc: `今日三餐已记录 ${mealsDoneCount} / ${MEALS.length} 餐`,
      color: palette.diet,
    },
    {
      key: 'body',
      title: '身体测量',
      desc: v2.weightKg ? `当前体重 ${v2.weightKg} kg` : '体重、身高与 BMI 趋势记录',
      color: bodyColor,
    },
    {
      key: 'mental',
      title: '心理健康',
      desc: v2.mood ? `今日心情：${v2.mood}` : '记录每日心情状态与情绪随笔',
      color: palette.streak,
    },
    {
      key: 'habits',
      title: '生活习惯',
      desc: `今日已完成 ${habitsDoneCount} / ${v2.habits.length} 项习惯`,
      color: habitsColor,
    },
    {
      key: 'medication',
      title: '用药管理',
      desc: v2.medsEnabled ? `今日计划 ${medsTakenCount} / ${v2.medPlans.length} 次` : '管理日常用药与营养剂服药计划',
      color: medColor,
    },
    {
      key: 'cycle',
      title: '经期管理',
      desc: v2.cycleEnabled ? `上次开始：${v2.cycleStartLabel}` : '月历标记周期与每日症状记录',
      color: cycleColor,
    },
    {
      key: 'partner',
      title: '搭子健康',
      desc: '查看搭子已授权共享的健康与打卡进度',
      color: palette.partner,
    },
    {
      key: 'goals',
      title: '健康设置与权限',
      desc: '管理摘要显示项目、每日目标、提醒与数据来源',
      color: '#5b7699',
    },
  ];

  const handleBrowsePress = (key: (typeof browseCategories)[number]['key']) => {
    if (key === 'partner') {
      haptic.light();
      setSegment('sharing');
    } else if (key === 'goals') {
      haptic.light();
      router.push('/settings/health');
    } else {
      openCategoryDetail(key);
    }
  };

  const headerTop = Math.max(insets.top + 8, 16);
  const contentTopOffset = headerTop + 56;

  return (
    <View style={[styles.container, { backgroundColor: palette.pageBg }]}>
      <StatusBar style={isDark ? 'light' : 'dark'} />

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{
          paddingTop: contentTopOffset,
          paddingBottom: Math.max(insets.bottom + 40, 56),
          paddingHorizontal: horizontalInset,
        }}
      >
        <View
          style={[
            styles.contentWrapper,
            geo.tablet && { maxWidth: geo.maxWidth, alignSelf: 'center', width: '100%' },
          ]}
        >
          {/* FINAL-2：设备日期异常（回拨）写入拒绝提示横幅 */}
          {dateAnomalyNotice ? (
            <View
              style={[
                styles.noticeBanner,
                { backgroundColor: palette.cardBg, borderColor: palette.accent },
              ]}
            >
              <SemanticIcon name="warning" size={18} color={palette.accent} />
              <Text style={[styles.noticeText, font('400'), { color: palette.primaryText }]}>
                {dateAnomalyNotice}
              </Text>
              <Pressable
                onPress={clearDateAnomalyNotice}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel="关闭提示"
                style={({ pressed }) => [pressed && styles.pressed]}
              >
                <SemanticIcon name="close" size={16} color={palette.secondaryText} />
              </Pressable>
            </View>
          ) : null}

          {segment === 'summary' ? (
            <>
              <View style={styles.titleRow}>
                <View>
                  <Text style={[healthType.pageTitle, font('700'), { color: palette.primaryText }]}>
                    摘要
                  </Text>
                  <Text
                    style={[
                      healthType.caption,
                      font('400'),
                      styles.dateLabel,
                      { color: palette.secondaryText },
                    ]}
                  >
                    {todayLabel}
                  </Text>
                </View>

                <SpringGlassPressable
                  onPress={() => {
                    haptic.light();
                    router.push('/settings/health');
                  }}
                  scaleTo={0.9}
                  accessibilityRole="button"
                  accessibilityLabel="编辑摘要"
                  contentStyle={styles.editLink}
                >
                  <Text style={[styles.editLinkText, font('500'), { color: palette.accent }]}>
                    编辑
                  </Text>
                </SpringGlassPressable>
              </View>

              {/* Figma 179:440 摘要卡片网格：点击每一项进入对应二级详情页；支持健康设置「摘要显示项目」实时显隐 */}
              <View style={[styles.metricGrid, { gap: geo.cardGap }]}>
                {summaryCards
                  .filter((card) => {
                    if (!summaryPrefs) return true;
                    const prefKey = card.category;
                    return summaryPrefs[prefKey] !== false;
                  })
                  .map((card) => (
                  <SpringGlassPressable
                    key={card.id}
                    onPress={() => openCategoryDetail(card.category)}
                    scaleTo={0.96}
                    accessibilityRole="button"
                    accessibilityLabel={`${card.title} ${card.value} ${card.unit}`}
                    style={{ width: metricCardWidth }}
                    contentStyle={[styles.metricCard, { backgroundColor: palette.cardBg }]}
                  >
                    <View style={styles.metricTop}>
                      <Text style={[healthType.metricLabel, font('500'), { color: card.color }]}>
                        {card.title}
                      </Text>
                      <View style={styles.metricTopRight}>
                        {card.topTag ? (
                          <Text style={[healthType.micro, font('400'), { color: palette.secondaryText }]}>
                            {card.topTag}
                          </Text>
                        ) : null}
                        <SemanticIcon name="chevronRight" size={11} color={palette.mutedText} />
                      </View>
                    </View>

                    <View style={styles.metricBody}>
                      <View style={styles.metricLeftCol}>
                        <View style={styles.metricValueRow}>
                          <Text
                            numberOfLines={1}
                            style={[
                              card.value.length > 6 ? healthType.metricValueCompact : healthType.metricValue,
                              font('600'),
                              { color: palette.primaryText },
                            ]}
                          >
                            {card.value}
                          </Text>
                          {card.unit ? (
                            <Text style={[healthType.metricUnit, font('400'), { color: palette.secondaryText }]}>
                              {card.unit}
                            </Text>
                          ) : null}
                        </View>
                        <Text
                          numberOfLines={1}
                          style={[healthType.micro, font('400'), { color: palette.secondaryText }]}
                        >
                          {card.footer}
                        </Text>
                      </View>
                      {card.showBars ? (
                        <SevenDaySparkBars
                          color={card.color}
                          softColor={card.soft}
                          todayRatio={card.ratio}
                          baseHeights={card.bars}
                        />
                      ) : null}
                    </View>
                  </SpringGlassPressable>
                ))}
              </View>
            </>
          ) : segment === 'sharing' ? (
            <>
              <View style={styles.titleRow}>
                <View>
                  <Text style={[healthType.pageTitle, font('700'), { color: palette.primaryText }]}>
                    共享
                  </Text>
                  <Text
                    style={[
                      healthType.caption,
                      font('400'),
                      styles.dateLabel,
                      { color: palette.secondaryText },
                    ]}
                  >
                    与搭子共享健康数据
                  </Text>
                </View>
              </View>

              <Text
                style={[
                  healthType.sectionTitle,
                  font('700'),
                  styles.sectionHeadingTight,
                  { color: palette.primaryText },
                ]}
              >
                与你共享
              </Text>

              {!partnerId ? (
                <View style={[styles.emptyShareCard, { backgroundColor: palette.cardBg }]}>
                  <View style={[styles.emptyIconBox, { backgroundColor: palette.partnerSoft }]}>
                    <SemanticIcon name="room" size={28} color={palette.partner} />
                  </View>
                  <Text style={[healthType.sectionTitle, font('700'), { color: palette.primaryText }]}>
                    尚未绑定健康搭子
                  </Text>
                  <Text
                    style={[
                      healthType.caption,
                      font('400'),
                      styles.emptyShareDesc,
                      { color: palette.secondaryText },
                    ]}
                  >
                    邀请好友建立搭子关系后，可在此实时查看对方的饮水与三餐打卡状态。
                  </Text>
                  <Pressable
                    onPress={() => {
                      haptic.light();
                      router.push('/bind_partner');
                    }}
                    accessibilityRole="button"
                    accessibilityLabel="前往绑定搭子"
                    style={({ pressed }) => [
                      styles.primaryPillBtn,
                      { backgroundColor: palette.accent },
                      pressed && styles.pressed,
                    ]}
                  >
                    <Text style={[styles.primaryPillText, font('600')]}>前往绑定搭子</Text>
                  </Pressable>
                </View>
              ) : (
                <>
                  <Pressable
                    onPress={() => {
                      haptic.light();
                      router.push('/health/partner');
                    }}
                    accessibilityRole="button"
                    accessibilityLabel="我的搭子，查看搭子健康详情"
                    style={({ pressed }) => [
                      styles.shareHeroCard,
                      { backgroundColor: palette.cardBg },
                      pressed && styles.pressed,
                    ]}
                  >
                    <View style={styles.shareHeroTop}>
                      <ChatAvatar
                        seed={partnerId}
                        name={partnerDisplayName}
                        avatarUrl={partnerDisplayAvatar}
                        size={42}
                        radius={21}
                        dark={isDark}
                      />
                      <View style={styles.shareHeroMeta}>
                        <Text style={[styles.shareHeroTitle, font('600'), { color: palette.primaryText }]}>
                          {partnerDisplayName}
                        </Text>
                        <Text style={[healthType.caption, font('400'), { color: palette.secondaryText }]}>
                          今日饮水 {partnerWater} mL，三餐 {partnerMealsDone}/{MEALS.length} 餐
                        </Text>
                      </View>
                      <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
                    </View>
                    <View style={[styles.shareDivider, { backgroundColor: palette.separator }]} />
                    <Text style={[healthType.caption, font('400'), { color: palette.secondaryText }]}>
                      已授权共享：饮水、饮食打卡
                    </Text>
                  </Pressable>

                  <Text
                    style={[
                      healthType.sectionTitle,
                      font('700'),
                      styles.sectionHeading,
                      { color: palette.primaryText },
                    ]}
                  >
                    你共享的数据
                  </Text>
                  <View style={[styles.shareHeroCard, { backgroundColor: palette.cardBg }]}>
                    <Text style={[styles.shareCardTitle, font('600'), { color: palette.primaryText }]}>
                      我的健康数据
                    </Text>
                    <Text
                      style={[
                        healthType.caption,
                        font('400'),
                        styles.shareCardSub,
                        { color: palette.secondaryText },
                      ]}
                    >
                      {sharingSummaryText}
                    </Text>
                    <View style={[styles.shareDivider, { backgroundColor: palette.separator }]} />
                    <Pressable
                      onPress={() => {
                        haptic.light();
                        router.push('/settings/health');
                      }}
                      accessibilityRole="button"
                      accessibilityLabel="管理共享权限"
                      style={({ pressed }) => [styles.manageInlineBtn, pressed && styles.pressed]}
                    >
                      <Text style={[healthType.body, font('500'), { color: palette.accent }]}>
                        管理共享权限
                      </Text>
                    </Pressable>
                  </View>

                  <View style={styles.sharedGoalHeaderRow}>
                    <Text
                      style={[
                        healthType.sectionTitle,
                        font('700'),
                        styles.sectionHeading,
                        { color: palette.primaryText },
                      ]}
                    >
                      共同目标
                    </Text>
                    <Pressable
                      onPress={() => {
                        haptic.light();
                        setSharedGoalModal('sharedGoals');
                      }}
                      style={({ pressed }) => [styles.sharedGoalManageBtn, pressed && styles.pressed]}
                    >
                      <Text style={[healthType.body, font('500'), { color: palette.accent }]}>
                        管理与创建
                      </Text>
                    </Pressable>
                  </View>
                  <Pressable
                    onPress={() => {
                      haptic.light();
                      setSharedGoalModal('sharedGoals');
                    }}
                    accessibilityRole="button"
                    accessibilityLabel="查看与管理共同目标"
                    style={({ pressed }) => [
                      styles.shareHeroCard,
                      { backgroundColor: palette.cardBg },
                      pressed && styles.pressed,
                    ]}
                  >
                    <View style={styles.sharedGoalCardTop}>
                      <Text style={[styles.shareCardTitle, font('600'), { color: palette.primaryText }]}>
                        每日饮水目标
                      </Text>
                      <Text style={[healthType.caption, font('500'), { color: palette.accent }]}>查看</Text>
                    </View>

                    <View style={styles.goalCompareRow}>
                      <Text style={[styles.goalCompareLabel, font('400'), { color: palette.secondaryText }]}>
                        我
                      </Text>
                      <View style={[styles.goalCompareTrack, { backgroundColor: palette.trackBg }]}>
                        <View
                          style={[
                            styles.goalCompareFill,
                            { width: `${waterPercent}%`, backgroundColor: palette.water },
                          ]}
                        />
                      </View>
                      <Text style={[styles.goalComparePct, font('500'), { color: palette.secondaryText }]}>
                        {waterPercent}%
                      </Text>
                    </View>

                    <View style={styles.goalCompareRow}>
                      <Text style={[styles.goalCompareLabel, font('400'), { color: palette.secondaryText }]}>
                        搭子
                      </Text>
                      <View style={[styles.goalCompareTrack, { backgroundColor: palette.trackBg }]}>
                        <View
                          style={[
                            styles.goalCompareFill,
                            { width: `${partnerWaterPercent}%`, backgroundColor: palette.streak },
                          ]}
                        />
                      </View>
                      <Text style={[styles.goalComparePct, font('500'), { color: palette.secondaryText }]}>
                        {partnerWaterPercent}%
                      </Text>
                    </View>
                  </Pressable>

                  {v2.sharedGoals.slice(0, 2).map((goal) => (
                    <Pressable
                      key={goal.id}
                      onPress={() => {
                        haptic.light();
                        setSharedGoalModal('sharedGoals');
                      }}
                      style={({ pressed }) => [
                        styles.shareHeroCard,
                        { backgroundColor: palette.cardBg, marginTop: 10 },
                        pressed && styles.pressed,
                      ]}
                    >
                      <View style={styles.sharedGoalCardTop}>
                        <Text style={[styles.shareCardTitle, font('600'), { color: palette.primaryText }]}>
                          {goal.title}
                        </Text>
                        <Text style={[healthType.caption, font('500'), { color: palette.secondaryText }]}>
                          {goal.status === 'pending' ? '等待同意' : '进行中'}
                        </Text>
                      </View>
                      <Text style={[healthType.caption, font('400'), { color: palette.secondaryText }]}>
                        我的每日目标：{goal.myTargetText}
                      </Text>
                    </Pressable>
                  ))}

                  <Text
                    style={[
                      healthType.caption,
                      font('400'),
                      styles.shareFooter,
                      { color: palette.secondaryText },
                    ]}
                  >
                    数据由搭子授权共享，仅供日常健康记录。
                  </Text>
                </>
              )}
            </>
          ) : (
            <>
              <View style={styles.titleRow}>
                <Text style={[healthType.pageTitle, font('700'), { color: palette.primaryText }]}>
                  浏览
                </Text>
              </View>

              <Text
                style={[
                  healthType.sectionTitle,
                  font('700'),
                  styles.sectionHeadingTight,
                  { color: palette.primaryText },
                ]}
              >
                健康分类
              </Text>

              <View style={[styles.browseCard, { backgroundColor: palette.cardBg }]}>
                {browseCategories.map((cat, idx) => (
                  <Pressable
                    key={cat.key}
                    onPress={() => handleBrowsePress(cat.key)}
                    accessibilityRole="button"
                    accessibilityLabel={`${cat.title}，${cat.desc}`}
                    style={({ pressed }) => [
                      styles.browseRow,
                      idx < browseCategories.length - 1 && {
                        borderBottomWidth: 1,
                        borderBottomColor: palette.separator,
                      },
                      pressed && styles.pressed,
                    ]}
                  >
                    <View style={[styles.browseBar, { backgroundColor: cat.color }]} />
                    <View style={styles.browseTextCol}>
                      <Text style={[styles.browseTitle, font('500'), { color: cat.color }]}>
                        {cat.title}
                      </Text>
                      <Text
                        numberOfLines={1}
                        style={[healthType.micro, font('400'), { color: palette.secondaryText }]}
                      >
                        {cat.desc}
                      </Text>
                    </View>
                    <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
                  </Pressable>
                ))}
              </View>
            </>
          )}
        </View>
      </ScrollView>

      {/* 顶部悬浮 Liquid Glass 导航栏：返回 + 摘要/共享/浏览 三段胶囊 + 设置 */}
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
        <SpringGlassPressable
          onPress={() => {
            haptic.light();
            router.back();
          }}
          scaleTo={0.88}
          accessibilityRole="button"
          accessibilityLabel="返回"
        >
          <GlassSurface dark={isDark} radius={22} style={styles.circleBtn}>
            <SemanticIcon name="chevronBack" size={20} color={palette.primaryText} />
          </GlassSurface>
        </SpringGlassPressable>

        <GlassSurface dark={isDark} radius={22} style={styles.segmentPill}>
          {(
            [
              { key: 'summary', label: '摘要' },
              { key: 'sharing', label: '共享' },
              { key: 'browse', label: '浏览' },
            ] as const
          ).map((tab) => {
            const active = segment === tab.key;
            return (
              <SpringGlassPressable
                key={tab.key}
                onPress={() => {
                  haptic.selection();
                  setSegment(tab.key);
                }}
                scaleTo={0.9}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                style={styles.segmentBtnWrap}
                contentStyle={[
                  styles.segmentBtn,
                  active && [
                    styles.segmentBtnActive,
                    { backgroundColor: palette.segmentActiveBg },
                  ],
                ]}
              >
                <Text
                  style={[
                    styles.segmentText,
                    font(active ? '600' : '400'),
                    { color: active ? palette.primaryText : palette.secondaryText },
                  ]}
                >
                  {tab.label}
                </Text>
              </SpringGlassPressable>
            );
          })}
        </GlassSurface>

        <SpringGlassPressable
          onPress={() => {
            haptic.light();
            router.push('/settings/health');
          }}
          scaleTo={0.88}
          accessibilityRole="button"
          accessibilityLabel="健康设置"
        >
          <GlassSurface dark={isDark} radius={22} style={styles.circleBtn}>
            <SemanticIcon name="settings" size={19} color={palette.primaryText} />
          </GlassSurface>
        </SpringGlassPressable>
      </View>

      <HealthGoalAndManageModals
        dark={isDark}
        modal={sharedGoalModal}
        onClose={() => setSharedGoalModal(null)}
        onNavigateModal={setSharedGoalModal}
        v2={v2}
        updateV2={updateV2}
        maxWater={safeMaxWater}
        waterPercent={waterPercent}
        partnerWaterPercent={partnerWaterPercent}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, position: 'relative' },
  sharedGoalHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sharedGoalManageBtn: {
    paddingHorizontal: 6,
    paddingVertical: 4,
    marginTop: 10,
  },
  sharedGoalCardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  topBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    zIndex: 20,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  circleBtn: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentBtnWrap: {
    flex: 1,
  },
  segmentPill: {
    height: 44,
    padding: 4,
    flexDirection: 'row',
    alignItems: 'center',
    minWidth: 224,
  },
  segmentBtn: {
    flex: 1,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
  },
  segmentBtnActive: {
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.08,
    shadowRadius: 4,
  },
  segmentText: {
    fontSize: 15,
    lineHeight: 20,
  },
  contentWrapper: { width: '100%' },
  noticeBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 16,
    borderWidth: 1,
    marginTop: 8,
    marginBottom: 12,
  },
  noticeText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    marginTop: 8,
    marginBottom: 16,
  },
  dateLabel: { marginTop: 4 },
  editLink: { paddingVertical: 6, paddingHorizontal: 4 },
  editLinkText: { fontSize: 14, lineHeight: 19 },
  metricGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  metricCard: {
    minHeight: 125,
    borderRadius: 22,
    paddingHorizontal: 18,
    paddingVertical: 15,
    justifyContent: 'space-between',
  },
  metricTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  metricTopRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  metricBody: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    marginTop: 10,
    gap: 12,
  },
  metricLeftCol: {
    flex: 1,
    gap: 4,
  },
  metricValueRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 5,
  },
  sparkRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 5,
    height: 44,
  },
  sparkBar: {
    width: 6,
    borderRadius: 3,
  },
  sectionHeading: {
    marginTop: 24,
    marginBottom: 12,
  },
  sectionHeadingTight: {
    marginTop: 6,
    marginBottom: 12,
  },
  emptyShareCard: {
    borderRadius: 22,
    padding: 24,
    alignItems: 'center',
    gap: 10,
  },
  emptyIconBox: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  emptyShareDesc: {
    textAlign: 'center',
    maxWidth: 280,
  },
  primaryPillBtn: {
    marginTop: 8,
    paddingHorizontal: 22,
    height: 42,
    borderRadius: 21,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryPillText: {
    color: '#ffffff',
    fontSize: 15,
  },
  shareHeroCard: {
    borderRadius: 22,
    padding: 18,
  },
  shareHeroTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  partnerAvatar: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  partnerAvatarText: {
    fontSize: 18,
  },
  shareHeroMeta: {
    flex: 1,
    gap: 3,
  },
  shareHeroTitle: {
    fontSize: 17,
    lineHeight: 22,
  },
  shareDivider: {
    height: 1,
    marginVertical: 14,
  },
  shareCardTitle: {
    fontSize: 17,
    lineHeight: 22,
  },
  shareCardSub: {
    marginTop: 4,
  },
  manageInlineBtn: {
    paddingVertical: 2,
  },
  goalCompareRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 14,
  },
  goalCompareLabel: {
    width: 34,
    fontSize: 14,
  },
  goalCompareTrack: {
    flex: 1,
    height: 8,
    borderRadius: 4,
    overflow: 'hidden',
  },
  goalCompareFill: {
    height: '100%',
    borderRadius: 4,
  },
  goalComparePct: {
    width: 42,
    textAlign: 'right',
    fontSize: 13,
  },
  shareFooter: {
    textAlign: 'center',
    marginTop: 18,
  },
  browseCard: {
    borderRadius: 22,
    paddingHorizontal: 16,
    overflow: 'hidden',
  },
  browseRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 15,
    gap: 14,
  },
  browseBar: {
    width: 4,
    height: 28,
    borderRadius: 2,
  },
  browseTextCol: {
    flex: 1,
    gap: 3,
  },
  browseTitle: {
    fontSize: 17,
    lineHeight: 22,
  },
  pressed: Platform.OS === 'ios' ? { opacity: 0.68 } : {},
});
