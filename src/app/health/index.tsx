import React, { type ComponentRef, useEffect, useRef, useState } from 'react';
import {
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

import { useHealthData } from '../../hooks/useHealthData';
import { useAuth } from '../../hooks/useAuth';
import { useAppTheme } from '../../context/ThemeContext';
import { haptic } from '../../constants/haptics';
import MealListItem from '../../components/MealListItem';
import MealDetailSheet from '../../components/MealDetailSheet';
import WaterProgress from '../../components/WaterProgress';
import HealthV2ModuleModal, {
  DEFAULT_HEALTH_V2_DATA,
  getHealthV2ModuleMeta,
  type HealthV2LocalData,
  type HealthV2ModuleKey,
} from '../../components/health/HealthV2ModuleModal';
import GlassSurface from '../../components/ui/GlassSurface';
import SemanticIcon from '../../components/ui/SemanticIcon';
import { getDeviceLayout } from '../../components/ui/adaptiveLayout';
import { useSharedTypography } from '../../components/ui/sharedTypography';
import {
  formatHealthDateLabel,
  getHealthLayoutGeometry,
  healthColors,
  healthType,
} from '../../components/health/healthDesign';

const MEALS = ['早餐', '午餐', '晚餐'] as const;
type HealthSegment = 'summary' | 'sharing' | 'browse';

interface SparkBarProps {
  color: string;
  softColor: string;
  todayRatio: number;
  baseHeights: readonly [number, number, number, number, number, number];
}

/**
 * Figma `05 · 健康中心` 摘要卡片右侧 7 柱微图（`179:440` / `207:1194`）：
 * 前 6 根使用柔和半透明底色，第 7 根（今日）按实时真实进度动态高亮。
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

/**
 * 健康中心页面（Figma `05 · 健康中心` — `179:440` / `183:474` / `182:438` / `207:1194` / `216:2245`）：
 * - 顶部 Liquid Glass 返回圆钮 + 三段切换胶囊（摘要 / 共享 / 浏览）+ 右侧设置圆钮；
 * - 「摘要」页：饮水 / 饮食 / 连续打卡 7 柱微图卡片 + 饮食记录打卡卡 + 水分补充滑动条；
 * - 「共享」页：与你共享（搭子状态卡）+ 你共享的数据 + 共同目标（双人每日饮水对比条）；
 * - 「浏览」页：Figma 左侧彩色竖条分类列表，直达饮水 / 饮食 / 打卡 / 搭子与目标设置；
 * - 完整保留 FINAL-2 设备日期回拨提示横幅与 MealDetailSheet 身份/实例隔离参数。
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

  const {
    selectedMeal,
    currentSessionOwnerKey,
    selectedMealSelectionId,
    mealsStatus,
    waterAmount,
    maxWater,
    streakDays,
    partnerId,
    partnerData,
    openMeal,
    closeMeal,
    confirmCheck,
    undoCheck,
    setWaterDirect,
    updateMaxWater,
    dateAnomalyNotice,
    clearDateAnomalyNotice,
  } = useHealthData()!;

  const [segment, setSegment] = useState<HealthSegment>('summary');
  const [scrollEnabled, setScrollEnabled] = useState(true);
  const [todayLabel] = useState(() => formatHealthDateLabel(new Date()));
  const { user } = useAuth()!;
  const v2StorageKey = `@health_v2_records_${user?.id || 'guest'}`;
  const [v2Data, setV2Data] = useState<HealthV2LocalData>(DEFAULT_HEALTH_V2_DATA);
  const [activeV2Module, setActiveV2Module] = useState<HealthV2ModuleKey | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const raw = await AsyncStorage.getItem(v2StorageKey);
        if (!cancelled && raw) {
          const parsed = JSON.parse(raw) as Partial<HealthV2LocalData>;
          setV2Data({ ...DEFAULT_HEALTH_V2_DATA, ...parsed });
        }
      } catch {
        // 忽略本地扩展健康记录读取异常
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [v2StorageKey]);

  const updateV2Data = (updater: (prev: HealthV2LocalData) => HealthV2LocalData) => {
    setV2Data((prev) => {
      const next = updater(prev);
      AsyncStorage.setItem(v2StorageKey, JSON.stringify(next)).catch(() => {});
      return next;
    });
  };

  const scrollRef = useRef<ComponentRef<typeof ScrollView> | null>(null);
  const mealsSectionYRef = useRef(0);
  const waterSectionYRef = useRef(0);

  const safeMaxWater = Math.max(1, maxWater || 1800);
  const waterRatio = Math.min(1, Math.max(0, waterAmount / safeMaxWater));
  const waterPercent = Math.round(waterRatio * 100);
  const mealsDoneCount = MEALS.filter((m) => Boolean(mealsStatus?.[m])).length;
  const mealsRatio = mealsDoneCount / MEALS.length;
  const allMealsDone = mealsDoneCount === MEALS.length;
  const todayComplete = allMealsDone && waterAmount >= safeMaxWater;
  const todayOverallRatio = (mealsDoneCount + (waterAmount >= safeMaxWater ? 1 : 0)) / 4;

  const partnerMeals = partnerData?.mealsStatus || {};
  const partnerMealsDone = MEALS.filter((m) => Boolean(partnerMeals[m])).length;
  const partnerWater = partnerData?.waterAmount ?? 0;
  const partnerWaterPercent = Math.min(100, Math.round((partnerWater / safeMaxWater) * 100));

  const metricCardWidth =
    geo.columns === 3 ? '31.5%' : geo.columns === 2 ? '48.2%' : '100%';

  const jumpToSummarySection = (target: 'top' | 'meals' | 'water') => {
    haptic.light();
    setSegment('summary');
    setTimeout(() => {
      if (target === 'top') {
        scrollRef.current?.scrollTo({ y: 0, animated: true });
      } else if (target === 'meals') {
        scrollRef.current?.scrollTo({ y: Math.max(0, mealsSectionYRef.current - 12), animated: true });
      } else if (target === 'water') {
        scrollRef.current?.scrollTo({ y: Math.max(0, waterSectionYRef.current - 12), animated: true });
      }
    }, 40);
  };

  const browseCategories = [
    {
      key: 'water',
      title: '饮水',
      desc: '今日饮水量、滑动记录与每日饮水目标',
      color: palette.water,
    },
    {
      key: 'diet',
      title: '饮食',
      desc: '早餐、午餐、晚餐打卡与自定义食谱建议',
      color: palette.diet,
    },
    {
      key: 'activity',
      title: '活动',
      desc: v2Data.steps > 0 ? `今日 ${v2Data.steps.toLocaleString()} 步 · 活动 ${v2Data.activeMinutes} 分钟` : '步数与每日活动时长记录',
      color: getHealthV2ModuleMeta('activity').color,
    },
    {
      key: 'sleep',
      title: '睡眠',
      desc: v2Data.sleepHours > 0 ? `昨夜睡眠 ${v2Data.sleepHours} 小时` : '记录每日睡眠时长与作息目标',
      color: getHealthV2ModuleMeta('sleep').color,
    },
    {
      key: 'body',
      title: '身体测量',
      desc: v2Data.weightKg ? `当前体重 ${v2Data.weightKg} kg` : '体重、身高与 BMI 记录',
      color: getHealthV2ModuleMeta('body').color,
    },
    {
      key: 'mental',
      title: '心理健康',
      desc: `今日心情：${v2Data.mood}`,
      color: getHealthV2ModuleMeta('mental').color,
    },
    {
      key: 'habits',
      title: '生活习惯',
      desc: `今日已完成 ${v2Data.habitsDone.length} / 4 项习惯`,
      color: getHealthV2ModuleMeta('habits').color,
    },
    {
      key: 'medication',
      title: '用药管理',
      desc: `今日已记录 ${v2Data.medsTaken.length} 项服药状态`,
      color: getHealthV2ModuleMeta('medication').color,
    },
    {
      key: 'cycle',
      title: '经期管理',
      desc: `当前状态：${v2Data.cycleStatus}`,
      color: getHealthV2ModuleMeta('cycle').color,
    },
    {
      key: 'streak',
      title: '连续打卡',
      desc: '每日健康任务完成度与连续坚持天数',
      color: palette.streak,
    },
    {
      key: 'partner',
      title: '搭子健康',
      desc: '查看搭子已授权共享的健康与打卡进度',
      color: palette.partner,
    },
    {
      key: 'goals',
      title: '目标与权限设置',
      desc: '调整每日目标、提醒、数据来源与共享权限',
      color: '#5b7699',
    },
    {
      key: 'relationship',
      title: '搭子关系管理',
      desc: '邀请好友建立搭子关系或管理当前绑定',
      color: '#9e7a34',
    },
  ] as const;

  const handleBrowsePress = (key: (typeof browseCategories)[number]['key']) => {
    if (key === 'water') {
      jumpToSummarySection('water');
    } else if (key === 'diet') {
      jumpToSummarySection('meals');
    } else if (key === 'streak') {
      jumpToSummarySection('top');
    } else if (key === 'partner') {
      haptic.light();
      setSegment('sharing');
    } else if (key === 'goals') {
      haptic.light();
      router.push('/settings/health');
    } else if (key === 'relationship') {
      haptic.light();
      router.push('/bind_partner');
    } else {
      haptic.light();
      setActiveV2Module(key);
    }
  };

  const extendedSummaryCards: readonly {
    key: HealthV2ModuleKey;
    value: string;
    unit: string;
    sub: string;
    ratio: number;
    bars: readonly [number, number, number, number, number, number];
  }[] = [
    {
      key: 'activity',
      value: v2Data.steps.toLocaleString(),
      unit: '步',
      sub: `活动 ${v2Data.activeMinutes} 分钟`,
      ratio: Math.min(1, v2Data.steps / 8000),
      bars: [22, 34, 28, 38, 26, 32],
    },
    {
      key: 'sleep',
      value: v2Data.sleepHours > 0 ? String(v2Data.sleepHours) : '--',
      unit: '小时',
      sub: v2Data.sleepHours > 0 ? '昨夜睡眠时长' : '点击记录睡眠',
      ratio: Math.min(1, v2Data.sleepHours / 8),
      bars: [30, 34, 28, 36, 32, 34],
    },
    {
      key: 'body',
      value: v2Data.weightKg || '--',
      unit: 'kg',
      sub: v2Data.heightCm ? `身高 ${v2Data.heightCm} cm` : '点击记录体重',
      ratio: v2Data.weightKg ? 0.72 : 0.12,
      bars: [26, 26, 25, 25, 24, 24],
    },
    {
      key: 'mental',
      value: v2Data.mood,
      unit: '',
      sub: v2Data.moodNote || '点击记录今日心情',
      ratio: 0.78,
      bars: [28, 32, 30, 36, 34, 38],
    },
    {
      key: 'habits',
      value: `${v2Data.habitsDone.length} / 4`,
      unit: '项',
      sub: '今日生活习惯打卡',
      ratio: v2Data.habitsDone.length / 4,
      bars: [18, 24, 30, 26, 34, 32],
    },
    {
      key: 'medication',
      value: `${v2Data.medsTaken.length} / 3`,
      unit: '项',
      sub: '今日用药管理记录',
      ratio: v2Data.medsTaken.length / 3,
      bars: [24, 24, 32, 32, 24, 32],
    },
    {
      key: 'cycle',
      value: v2Data.cycleStatus,
      unit: '',
      sub: v2Data.cycleSymptoms.length > 0 ? v2Data.cycleSymptoms.join('、') : '点击记录周期与症状',
      ratio: v2Data.cycleStatus === '未记录' ? 0.15 : 0.7,
      bars: [16, 20, 24, 28, 24, 20],
    },
  ];

  return (
    <View style={[styles.container, { backgroundColor: palette.pageBg }]}>
      <StatusBar style={isDark ? 'light' : 'dark'} />

      {/* 顶部 Liquid Glass 导航栏：返回 + 摘要/共享/浏览 三段胶囊 + 设置 */}
      <View
        style={[
          styles.topBar,
          {
            paddingTop: Math.max(insets.top + 8, 16),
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
              <Pressable
                key={tab.key}
                onPress={() => {
                  haptic.selection();
                  setSegment(tab.key);
                }}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                style={[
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
              </Pressable>
            );
          })}
        </GlassSurface>

        <Pressable
          onPress={() => {
            haptic.light();
            router.push('/settings/health');
          }}
          accessibilityRole="button"
          accessibilityLabel="健康设置"
          style={({ pressed }) => [pressed && styles.pressed]}
        >
          <GlassSurface dark={isDark} radius={22} style={styles.circleBtn}>
            <SemanticIcon name="settings" size={19} color={palette.primaryText} />
          </GlassSurface>
        </Pressable>
      </View>

      <ScrollView
        ref={scrollRef}
        showsVerticalScrollIndicator={false}
        scrollEnabled={scrollEnabled}
        contentContainerStyle={{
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

                <Pressable
                  onPress={() => {
                    haptic.light();
                    router.push('/settings/health');
                  }}
                  accessibilityRole="button"
                  accessibilityLabel="编辑目标"
                  style={({ pressed }) => [styles.editLink, pressed && styles.pressed]}
                >
                  <Text style={[styles.editLinkText, font('500'), { color: palette.accent }]}>
                    编辑
                  </Text>
                </Pressable>
              </View>

              {/* Figma 125dp 摘要卡片网格（含右侧 7 柱微图） */}
              <View style={[styles.metricGrid, { gap: geo.cardGap }]}>
                {/* 饮水卡片 */}
                <Pressable
                  onPress={() => jumpToSummarySection('water')}
                  accessibilityRole="button"
                  accessibilityLabel={`饮水 ${waterAmount} 毫升，目标 ${safeMaxWater} 毫升`}
                  style={({ pressed }) => [
                    styles.metricCard,
                    { backgroundColor: palette.cardBg, width: metricCardWidth },
                    pressed && styles.pressed,
                  ]}
                >
                  <View style={styles.metricTop}>
                    <Text style={[healthType.metricLabel, font('500'), { color: palette.water }]}>
                      饮水
                    </Text>
                    <View style={styles.metricTopRight}>
                      <Text style={[healthType.micro, font('400'), { color: palette.secondaryText }]}>
                        今天
                      </Text>
                      <SemanticIcon name="chevronRight" size={11} color={palette.mutedText} />
                    </View>
                  </View>

                  <View style={styles.metricBody}>
                    <View style={styles.metricLeftCol}>
                      <View style={styles.metricValueRow}>
                        <Text style={[healthType.metricValue, font('700'), { color: palette.primaryText }]}>
                          {waterAmount.toLocaleString()}
                        </Text>
                        <Text style={[healthType.metricUnit, font('400'), { color: palette.secondaryText }]}>
                          mL
                        </Text>
                      </View>
                      <Text style={[healthType.micro, font('400'), { color: palette.secondaryText }]}>
                        目标 {safeMaxWater.toLocaleString()} mL
                      </Text>
                    </View>
                    <SevenDaySparkBars
                      color={palette.water}
                      softColor={palette.waterSoft}
                      todayRatio={waterRatio}
                      baseHeights={[18, 28, 36, 24, 32, 40]}
                    />
                  </View>
                </Pressable>

                {/* 饮食卡片 */}
                <Pressable
                  onPress={() => jumpToSummarySection('meals')}
                  accessibilityRole="button"
                  accessibilityLabel={`饮食 ${mealsDoneCount} / ${MEALS.length} 餐`}
                  style={({ pressed }) => [
                    styles.metricCard,
                    { backgroundColor: palette.cardBg, width: metricCardWidth },
                    pressed && styles.pressed,
                  ]}
                >
                  <View style={styles.metricTop}>
                    <Text style={[healthType.metricLabel, font('500'), { color: palette.diet }]}>
                      饮食
                    </Text>
                    <View style={styles.metricTopRight}>
                      <Text style={[healthType.micro, font('400'), { color: palette.secondaryText }]}>
                        今天
                      </Text>
                      <SemanticIcon name="chevronRight" size={11} color={palette.mutedText} />
                    </View>
                  </View>

                  <View style={styles.metricBody}>
                    <View style={styles.metricLeftCol}>
                      <View style={styles.metricValueRow}>
                        <Text style={[healthType.metricValue, font('700'), { color: palette.primaryText }]}>
                          {mealsDoneCount} / {MEALS.length}
                        </Text>
                        <Text style={[healthType.metricUnit, font('400'), { color: palette.secondaryText }]}>
                          餐
                        </Text>
                      </View>
                      <Text style={[healthType.micro, font('400'), { color: palette.secondaryText }]}>
                        今日三餐记录
                      </Text>
                    </View>
                    <SevenDaySparkBars
                      color={palette.diet}
                      softColor={palette.dietSoft}
                      todayRatio={mealsRatio}
                      baseHeights={[20, 32, 24, 36, 28, 40]}
                    />
                  </View>
                </Pressable>

                {/* 连续打卡卡片 */}
                <Pressable
                  onPress={() => jumpToSummarySection('meals')}
                  accessibilityRole="button"
                  accessibilityLabel={`连续打卡 ${streakDays || 0} 天`}
                  style={({ pressed }) => [
                    styles.metricCard,
                    { backgroundColor: palette.cardBg, width: metricCardWidth },
                    pressed && styles.pressed,
                  ]}
                >
                  <View style={styles.metricTop}>
                    <Text style={[healthType.metricLabel, font('500'), { color: palette.streak }]}>
                      连续打卡
                    </Text>
                    <View style={styles.metricTopRight}>
                      <Text style={[healthType.micro, font('400'), { color: palette.secondaryText }]}>
                        {todayComplete ? '已达成' : '今天'}
                      </Text>
                      <SemanticIcon name="chevronRight" size={11} color={palette.mutedText} />
                    </View>
                  </View>

                  <View style={styles.metricBody}>
                    <View style={styles.metricLeftCol}>
                      <View style={styles.metricValueRow}>
                        <Text style={[healthType.metricValue, font('700'), { color: palette.primaryText }]}>
                          {streakDays || 0}
                        </Text>
                        <Text style={[healthType.metricUnit, font('400'), { color: palette.secondaryText }]}>
                          天
                        </Text>
                      </View>
                      <Text style={[healthType.micro, font('400'), { color: palette.secondaryText }]}>
                        {todayComplete ? '今日已全部完成' : `今日进度 ${Math.round(todayOverallRatio * 100)}%`}
                      </Text>
                    </View>
                    <SevenDaySparkBars
                      color={palette.streak}
                      softColor={palette.streakSoft}
                      todayRatio={todayOverallRatio}
                      baseHeights={[16, 26, 20, 34, 24, 36]}
                    />
                  </View>
                </Pressable>

                {/* Figma Health V2.0 其余全部健康模块摘要卡 */}
                {extendedSummaryCards.map((card) => {
                  const meta = getHealthV2ModuleMeta(card.key);
                  return (
                    <Pressable
                      key={card.key}
                      onPress={() => {
                        haptic.light();
                        setActiveV2Module(card.key);
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={`${meta.title} ${card.value} ${card.unit}`}
                      style={({ pressed }) => [
                        styles.metricCard,
                        { backgroundColor: palette.cardBg, width: metricCardWidth },
                        pressed && styles.pressed,
                      ]}
                    >
                      <View style={styles.metricTop}>
                        <Text style={[healthType.metricLabel, font('500'), { color: meta.color }]}>
                          {meta.title}
                        </Text>
                        <View style={styles.metricTopRight}>
                          <Text style={[healthType.micro, font('400'), { color: palette.secondaryText }]}>
                            今天
                          </Text>
                          <SemanticIcon name="chevronRight" size={11} color={palette.mutedText} />
                        </View>
                      </View>

                      <View style={styles.metricBody}>
                        <View style={styles.metricLeftCol}>
                          <View style={styles.metricValueRow}>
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
                          <Text
                            numberOfLines={1}
                            style={[healthType.micro, font('400'), { color: palette.secondaryText }]}
                          >
                            {card.sub}
                          </Text>
                        </View>
                        <SevenDaySparkBars
                          color={meta.color}
                          softColor={meta.soft}
                          todayRatio={card.ratio}
                          baseHeights={card.bars}
                        />
                      </View>
                    </Pressable>
                  );
                })}
              </View>

              {/* 饮食记录交互区 */}
              <View
                onLayout={(e) => {
                  mealsSectionYRef.current = e.nativeEvent.layout.y;
                }}
              >
                <Text
                  style={[
                    healthType.sectionTitle,
                    font('700'),
                    styles.sectionHeading,
                    { color: palette.primaryText },
                  ]}
                >
                  饮食记录
                </Text>
                <View style={[styles.surfaceCard, { backgroundColor: palette.cardBg }]}>
                  {MEALS.map((meal, index) => (
                    <View key={meal}>
                      <MealListItem
                        meal={meal}
                        checked={mealsStatus?.[meal]}
                        onPress={() => openMeal(meal)}
                      />
                      {index < MEALS.length - 1 && (
                        <View style={[styles.separator, { backgroundColor: palette.separator }]} />
                      )}
                    </View>
                  ))}
                </View>
              </View>

              {/* 水分补充交互区 */}
              <View
                onLayout={(e) => {
                  waterSectionYRef.current = e.nativeEvent.layout.y;
                }}
              >
                <Text
                  style={[
                    healthType.sectionTitle,
                    font('700'),
                    styles.sectionHeading,
                    { color: palette.primaryText },
                  ]}
                >
                  水分补充
                </Text>
                <View style={[styles.surfaceCard, { backgroundColor: palette.cardBg }]}>
                  <WaterProgress
                    waterAmount={waterAmount}
                    maxWater={maxWater}
                    onSetWater={setWaterDirect}
                    onMaxWaterChange={updateMaxWater}
                    setScrollEnabled={setScrollEnabled}
                  />
                </View>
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
                  {/* 与你共享：搭子总览卡（Figma 183:474） */}
                  <Pressable
                    onPress={() => {
                      haptic.light();
                      router.push('/bind_partner');
                    }}
                    accessibilityRole="button"
                    accessibilityLabel="我的搭子，查看搭子关系"
                    style={({ pressed }) => [
                      styles.shareHeroCard,
                      { backgroundColor: palette.cardBg },
                      pressed && styles.pressed,
                    ]}
                  >
                    <View style={styles.shareHeroTop}>
                      <View style={[styles.partnerAvatar, { backgroundColor: palette.trackBg }]}>
                        <Text style={[styles.partnerAvatarText, font('600'), { color: palette.primaryText }]}>
                          搭
                        </Text>
                      </View>
                      <View style={styles.shareHeroMeta}>
                        <Text style={[styles.shareHeroTitle, font('600'), { color: palette.primaryText }]}>
                          我的搭子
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

                  {/* 你共享的数据（Figma 183:474） */}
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
                      已向搭子共享 2 项（饮水、三餐打卡）
                    </Text>
                    <View style={[styles.shareDivider, { backgroundColor: palette.separator }]} />
                    <Pressable
                      onPress={() => {
                        haptic.light();
                        router.push('/bind_partner');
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

                  {/* 共同目标：双人每日饮水对比条（Figma 183:474） */}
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
                  <View style={[styles.shareHeroCard, { backgroundColor: palette.cardBg }]}>
                    <Text style={[styles.shareCardTitle, font('600'), { color: palette.primaryText }]}>
                      每日饮水目标
                    </Text>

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
                  </View>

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

              <View style={styles.browseList}>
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
                      <Text style={[styles.browseTitle, font('600'), { color: cat.color }]}>
                        {cat.title}
                      </Text>
                      <Text
                        numberOfLines={1}
                        style={[healthType.caption, font('400'), { color: palette.secondaryText }]}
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

      <MealDetailSheet
        meal={selectedMeal}
        sessionOwnerKey={currentSessionOwnerKey}
        selectionId={selectedMealSelectionId}
        checked={selectedMeal ? mealsStatus?.[selectedMeal] : false}
        onClose={closeMeal}
        onConfirm={confirmCheck}
        onUndo={undoCheck}
      />

      <HealthV2ModuleModal
        visible={activeV2Module !== null}
        moduleKey={activeV2Module}
        dark={isDark}
        data={v2Data}
        onUpdate={updateV2Data}
        onClose={() => setActiveV2Module(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: 12,
    gap: 10,
  },
  circleBtn: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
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
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.08,
    shadowRadius: 6,
    elevation: 2,
  },
  segmentText: { fontSize: 14, lineHeight: 18 },
  contentWrapper: { width: '100%' },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    marginTop: 8,
    marginBottom: 18,
  },
  dateLabel: { marginTop: 4 },
  editLink: { paddingVertical: 8, paddingHorizontal: 4 },
  editLinkText: { fontSize: 14 },
  noticeBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 14,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 16,
    borderWidth: 1,
  },
  noticeText: { flex: 1, fontSize: 13, lineHeight: 18 },
  metricGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  metricCard: {
    minHeight: 125,
    borderRadius: 20,
    paddingHorizontal: 16,
    paddingVertical: 14,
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
    marginTop: 6,
    gap: 12,
  },
  metricLeftCol: {
    flex: 1,
    minWidth: 0,
    gap: 6,
  },
  metricValueRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 6,
  },
  sparkRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 5,
    height: 46,
    paddingBottom: 2,
  },
  sparkBar: {
    width: 8,
    borderRadius: 3,
  },
  sectionHeading: {
    marginTop: 24,
    marginBottom: 10,
  },
  sectionHeadingTight: {
    marginTop: 4,
    marginBottom: 12,
  },
  surfaceCard: {
    borderRadius: 20,
    overflow: 'hidden',
  },
  separator: {
    height: StyleSheet.hairlineWidth,
    marginLeft: 58,
  },
  emptyShareCard: {
    borderRadius: 22,
    paddingVertical: 36,
    paddingHorizontal: 24,
    alignItems: 'center',
  },
  emptyIconBox: {
    width: 58,
    height: 58,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  emptyShareDesc: {
    textAlign: 'center',
    lineHeight: 20,
    marginTop: 8,
  },
  primaryPillBtn: {
    marginTop: 20,
    height: 46,
    borderRadius: 23,
    paddingHorizontal: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryPillText: { color: '#ffffff', fontSize: 15 },
  shareHeroCard: {
    borderRadius: 20,
    paddingHorizontal: 18,
    paddingVertical: 16,
  },
  shareHeroTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  partnerAvatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  partnerAvatarText: { fontSize: 17 },
  shareHeroMeta: { flex: 1, gap: 3 },
  shareHeroTitle: { fontSize: 17, lineHeight: 22 },
  shareDivider: {
    height: StyleSheet.hairlineWidth,
    marginVertical: 14,
  },
  shareCardTitle: { fontSize: 17, lineHeight: 22 },
  shareCardSub: { marginTop: 4 },
  manageInlineBtn: { paddingVertical: 2 },
  goalCompareRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginTop: 14,
  },
  goalCompareLabel: { width: 32, fontSize: 13 },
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
  goalComparePct: { width: 40, textAlign: 'right', fontSize: 13 },
  shareFooter: {
    marginTop: 16,
    paddingHorizontal: 6,
  },
  browseList: {
    marginTop: 4,
  },
  browseRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 16,
    gap: 14,
  },
  browseBar: {
    width: 4,
    height: 36,
    borderRadius: 2,
  },
  browseTextCol: {
    flex: 1,
    gap: 4,
  },
  browseTitle: { fontSize: 17, lineHeight: 22 },
  pressed: { opacity: 0.7 },
});
