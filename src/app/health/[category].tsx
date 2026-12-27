import React, { useMemo, useState } from 'react';
import {
  Platform,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';

import { useAppTheme } from '../../context/ThemeContext';
import { useAuth } from '../../hooks/useAuth';
import { useHealthData } from '../../hooks/useHealthData';
import {
  formatNowClock,
  useHealthV2Store,
  type HabitItem,
  type HealthCategoryKey,
  type HealthLogEntry,
  type MedPlanItem,
} from '../../hooks/health/useHealthV2Store';
import { haptic } from '../../constants/haptics';
import WaterProgress from '../../components/WaterProgress';
import MealDetailSheet from '../../components/MealDetailSheet';
import HealthGoalAndManageModals, { type HealthModalKind } from '../../components/health/HealthGoalAndManageModals';
import GlassSurface from '../../components/ui/GlassSurface';
import AppleSpringModal from '../../components/ui/AppleSpringModal';
import SemanticIcon from '../../components/ui/SemanticIcon';
import SpringGlassPressable from '../../components/ui/SpringGlassPressable';
import { getDeviceLayout } from '../../components/ui/adaptiveLayout';
import { useSharedTypography } from '../../components/ui/sharedTypography';
import {
  getHealthLayoutGeometry,
  healthColors,
  healthType,
} from '../../components/health/healthDesign';

type TimeRange = 'day' | 'week' | 'month' | 'year';
const TIME_RANGES: readonly { key: TimeRange; label: string }[] = [
  { key: 'day', label: '日' },
  { key: 'week', label: '周' },
  { key: 'month', label: '月' },
  { key: 'year', label: '年' },
];
const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'] as const;
const CALENDAR_WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'] as const;
const MEALS = ['早餐', '午餐', '晚餐'] as const;
const MOOD_OPTIONS = ['很好', '愉快', '平静', '低落', '很差'] as const;
const CYCLE_SYMPTOMS = ['无明显不适', '轻微腹痛', '疲劳', '头痛', '情绪波动'] as const;

const VALID_CATEGORIES = new Set<string>([
  'water',
  'diet',
  'activity',
  'sleep',
  'body',
  'mental',
  'habits',
  'medication',
  'cycle',
]);

interface CategorySpec {
  title: string;
  addLabel: string;
  chartLabel: string;
  overviewHeading: string;
  color: string;
  soft: string;
}

function getCategorySpec(cat: HealthCategoryKey, dark: boolean): CategorySpec {
  const palette = dark ? healthColors.dark : healthColors.light;
  switch (cat) {
    case 'water':
      return {
        title: '饮水',
        addLabel: '添加记录',
        chartLabel: '今日饮水',
        overviewHeading: '目标与概览',
        color: palette.water,
        soft: palette.waterSoft,
      };
    case 'diet':
      return {
        title: '饮食',
        addLabel: '添加记录',
        chartLabel: '今日进餐',
        overviewHeading: '进餐目标',
        color: palette.diet,
        soft: palette.dietSoft,
      };
    case 'activity':
      return {
        title: '活动',
        addLabel: '添加记录',
        chartLabel: '步数',
        overviewHeading: '目标与概览',
        color: palette.diet,
        soft: palette.dietSoft,
      };
    case 'sleep':
      return {
        title: '睡眠',
        addLabel: '添加记录',
        chartLabel: '睡眠时长',
        overviewHeading: '目标与概览',
        color: dark ? '#8e8cf0' : '#5856d6',
        soft: dark ? 'rgba(142,140,240,0.22)' : 'rgba(88,86,214,0.16)',
      };
    case 'body':
      return {
        title: '身体测量',
        addLabel: '添加记录',
        chartLabel: '体重',
        overviewHeading: '身体概览',
        color: dark ? '#64d2ff' : '#32ade6',
        soft: dark ? 'rgba(100,210,255,0.22)' : 'rgba(50,173,230,0.18)',
      };
    case 'mental':
      return {
        title: '心理健康',
        addLabel: '添加记录',
        chartLabel: '今日心情',
        overviewHeading: '心情概览',
        color: palette.streak,
        soft: palette.streakSoft,
      };
    case 'habits':
      return {
        title: '生活习惯',
        addLabel: '添加习惯',
        chartLabel: '今日完成',
        overviewHeading: '今日习惯',
        color: dark ? '#ff9f0a' : '#e07a14',
        soft: dark ? 'rgba(255,159,10,0.22)' : 'rgba(224,122,20,0.16)',
      };
    case 'medication':
      return {
        title: '用药管理',
        addLabel: '添加用药',
        chartLabel: '今日用药计划',
        overviewHeading: '用药概览',
        color: dark ? '#bf5af2' : '#af52de',
        soft: dark ? 'rgba(191,90,242,0.22)' : 'rgba(175,82,222,0.16)',
      };
    case 'cycle':
      return {
        title: '经期管理',
        addLabel: '添加记录',
        chartLabel: '已记录经期',
        overviewHeading: '周期概览',
        color: dark ? '#ff375f' : '#ff2d55',
        soft: dark ? 'rgba(255,55,95,0.22)' : 'rgba(255,45,85,0.16)',
      };
  }
}

interface BarChartProps {
  values: readonly number[]; // 7 items, ratios 0..1
  yLabels: readonly [string, string, string];
  color: string;
  softColor: string;
  dark: boolean;
}

function FigmaDetailBarChart({ values, yLabels, color, softColor, dark }: BarChartProps) {
  const palette = dark ? healthColors.dark : healthColors.light;
  const font = useSharedTypography();
  const todayIdx = new Date().getDay(); // 0=日 .. 6=六

  return (
    <View style={styles.chartOuter}>
      <View style={styles.chartBody}>
        {/* 三条水平参考线 */}
        <View style={styles.gridLinesWrap} pointerEvents="none">
          <View style={[styles.gridLine, { backgroundColor: palette.separator }]} />
          <View style={[styles.gridLine, { backgroundColor: palette.separator }]} />
          <View style={[styles.gridLine, { backgroundColor: palette.separator }]} />
        </View>

        {/* 7 根柱子 */}
        <View style={styles.barsArea}>
          {values.map((ratio, idx) => {
            const clamped = Math.max(0.06, Math.min(1, ratio));
            const isToday = idx === todayIdx;
            return (
              <View key={WEEKDAYS[idx]} style={styles.barColumn}>
                <View style={styles.barSlot}>
                  <View
                    style={[
                      styles.barFill,
                      {
                        height: `${Math.round(clamped * 100)}%`,
                        backgroundColor: isToday ? color : softColor,
                      },
                    ]}
                  />
                </View>
              </View>
            );
          })}
        </View>

        {/* 右侧 Y 轴刻度 */}
        <View style={styles.yAxis}>
          {yLabels.map((lbl) => (
            <Text key={lbl} style={[styles.axisText, font('400'), { color: palette.secondaryText }]}>
              {lbl}
            </Text>
          ))}
        </View>
      </View>

      {/* 底部 X 轴星期标签 */}
      <View style={styles.xAxis}>
        {WEEKDAYS.map((day, idx) => {
          const isToday = idx === todayIdx;
          return (
            <Text
              key={day}
              style={[
                styles.axisText,
                styles.xAxisItem,
                font(isToday ? '600' : '400'),
                { color: isToday ? palette.primaryText : palette.secondaryText },
              ]}
            >
              {day}
            </Text>
          );
        })}
        <View style={styles.yAxisSpacer} />
      </View>
    </View>
  );
}

/**
 * 健康中心二级详情页（Figma `05 · 健康中心` — `185:693` 饮水 / `185:770` 饮食 / `185:540` 活动 /
 * `185:617` 睡眠 / `192:610` 身体测量 / `192:689` 心理健康 / `192:768` 生活习惯 / `192:859` 用药管理 / `192:916` 经期管理）。
 */
export default function HealthCategoryDetailScreen() {
  const params = useLocalSearchParams<{ category?: string }>();
  const rawCat = typeof params.category === 'string' ? params.category : 'water';
  const category: HealthCategoryKey = VALID_CATEGORIES.has(rawCat)
    ? (rawCat as HealthCategoryKey)
    : 'water';

  const { isDark } = useAppTheme();
  const palette = isDark ? healthColors.dark : healthColors.light;
  const font = useSharedTypography();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const layout = getDeviceLayout(width, height);
  const geo = getHealthLayoutGeometry(layout, width);
  const horizontalInset = Math.max(geo.inset, insets.left + 12, insets.right + 12);

  const { user } = useAuth()!;
  const {
    selectedMeal,
    currentSessionOwnerKey,
    selectedMealSelectionId,
    mealsStatus,
    waterAmount,
    maxWater,
    openMeal,
    closeMeal,
    confirmCheck,
    undoCheck,
    setWaterDirect,
    updateMaxWater,
  } = useHealthData()!;

  const { data: v2, updateData: updateV2 } = useHealthV2Store(user?.id);

  const [range, setRange] = useState<TimeRange>('week');
  const [addModalVisible, setAddModalVisible] = useState(false);
  const [figmaModal, setFigmaModal] = useState<HealthModalKind>(null);
  const [selectedHabit, setSelectedHabit] = useState<HabitItem | null>(null);
  const [selectedMedPlan, setSelectedMedPlan] = useState<MedPlanItem | null>(null);
  const [showAllRecords, setShowAllRecords] = useState(false);
  const [scrollEnabled, setScrollEnabled] = useState(true);

  // 录入草稿态
  const [draftInput1, setDraftInput1] = useState('');
  const [draftInput2, setDraftInput2] = useState('');
  const [draftMood, setDraftMood] = useState('愉快');

  const spec = getCategorySpec(category, isDark);
  const safeMaxWater = Math.max(1, maxWater || 2000);
  const waterRemaining = Math.max(0, safeMaxWater - waterAmount);
  const waterPct = Math.min(100, Math.round((waterAmount / safeMaxWater) * 100));
  const mealsDoneCount = MEALS.filter((m) => Boolean(mealsStatus?.[m])).length;

  const [today] = useState(() => new Date());
  const shortDateLabel = `${today.getMonth() + 1}月${today.getDate()}日`;
  const todayIdx = today.getDay();

  // 构造 7 柱占比数组（当日实时数据，其余 6 天为柔和历史基线）
  const chartModel = (() => {
    const buildBars = (base: number[], todayVal: number) => {
      const arr = [...base];
      arr[todayIdx] = Math.max(0.05, Math.min(1, todayVal));
      return arr;
    };
    switch (category) {
      case 'water':
        return {
          value: waterAmount.toLocaleString(),
          unit: 'mL',
          bars: buildBars([0.55, 0.82, 0.66, 0.94, 0.76, 0.88, 0.6], waterAmount / safeMaxWater),
          yLabels: [safeMaxWater.toLocaleString(), Math.round(safeMaxWater / 2).toLocaleString(), '0'] as const,
        };
      case 'diet':
        return {
          value: `${mealsDoneCount} / ${MEALS.length}`,
          unit: '餐',
          bars: buildBars([1, 0.66, 1, 1, 0.66, 1, 0.66], mealsDoneCount / 3),
          yLabels: ['3 餐', '2 餐', '0'] as const,
        };
      case 'activity':
        return {
          value: v2.steps.toLocaleString(),
          unit: '步',
          bars: buildBars([0.52, 0.76, 0.64, 0.86, 0.58, 0.72, 0.64], v2.steps / Math.max(1, v2.stepGoal)),
          yLabels: [v2.stepGoal.toLocaleString(), Math.round(v2.stepGoal / 2).toLocaleString(), '0'] as const,
        };
      case 'sleep': {
        const totalHours = v2.sleepHours + v2.sleepMinutes / 60;
        return {
          value: totalHours > 0 ? `${v2.sleepHours}小时${v2.sleepMinutes}分钟` : '未记录',
          unit: '',
          bars: buildBars([0.74, 0.68, 0.82, 0.76, 0.65, 0.78, 0.77], totalHours / 10),
          yLabels: ['10', '5', '0'] as const,
        };
      }
      case 'body': {
        const w = parseFloat(v2.weightKg);
        const ratio = Number.isFinite(w) && w > 0 ? Math.min(1, Math.max(0.2, (w - 40) / 50)) : 0.45;
        return {
          value: v2.weightKg || '--',
          unit: 'kg',
          bars: buildBars([0.54, 0.54, 0.52, 0.53, 0.52, 0.51, 0.52], ratio),
          yLabels: ['80', '60', '40'] as const,
        };
      }
      case 'mental': {
        const moodRatio =
          v2.mood === '很好' ? 1 : v2.mood === '愉快' ? 0.8 : v2.mood === '平静' ? 0.6 : v2.mood === '低落' ? 0.35 : 0.2;
        return {
          value: v2.mood || '未记录',
          unit: '',
          bars: buildBars([0.6, 0.8, 0.6, 0.8, 0.75, 0.6, 0.8], v2.mood ? moodRatio : 0.2),
          yLabels: ['很好', '平静', '很差'] as const,
        };
      }
      case 'habits': {
        const done = v2.habits.filter((h) => h.done).length;
        const total = Math.max(1, v2.habits.length);
        return {
          value: `${done} / ${total}`,
          unit: '项',
          bars: buildBars([0.6, 0.8, 0.6, 1, 0.8, 0.6, 0.6], done / total),
          yLabels: [String(total), String(Math.ceil(total / 2)), '0'] as const,
        };
      }
      case 'medication': {
        const taken = v2.medPlans.filter((m) => m.taken).length;
        const total = Math.max(1, v2.medPlans.length);
        return {
          value: `${taken} / ${total}`,
          unit: '次已记录',
          bars: buildBars([1, 1, 0.5, 1, 1, 0.5, 0.5], taken / total),
          yLabels: [String(total), '1', '0'] as const,
        };
      }
      case 'cycle':
        return {
          value: v2.cycleDaysLogged > 0 ? `${v2.cycleDaysLogged} 天` : '尚未设置',
          unit: '',
          bars: [0.3, 0.3, 0.3, 0.3, 0.3, 0.3, 0.3],
          yLabels: ['高', '中', '低'] as const,
        };
    }
  })();

  const handleQuickAddWater = (deltaMl: number) => {
    haptic.light();
    const next = Math.max(0, waterAmount + deltaMl);
    setWaterDirect(next);
    updateV2((prev) => ({
      ...prev,
      waterLogs: [
        {
          id: `w_${Date.now()}`,
          label: '饮水',
          time: formatNowClock(),
          valueText: `+${deltaMl} mL`,
        },
        ...prev.waterLogs.slice(0, 29),
      ],
    }));
  };

  const handleConfirmMeal = () => {
    const mealName = selectedMeal;
    confirmCheck();
    if (mealName) {
      updateV2((prev) => ({
        ...prev,
        dietLogTimes: { ...prev.dietLogTimes, [mealName]: formatNowClock() },
      }));
    }
  };

  const openAddModal = () => {
    haptic.light();
    if (category === 'activity') {
      setDraftInput1(v2.steps > 0 ? String(v2.steps) : '2000');
      setDraftInput2(v2.activeMinutes > 0 ? String(v2.activeMinutes) : '30');
    } else if (category === 'sleep') {
      setDraftInput1(v2.sleepHours > 0 ? String(v2.sleepHours) : '7');
      setDraftInput2(v2.sleepMinutes > 0 ? String(v2.sleepMinutes) : '30');
    } else if (category === 'body') {
      setDraftInput1(v2.weightKg);
      setDraftInput2(v2.heightCm);
    } else if (category === 'mental') {
      setDraftMood(v2.mood || '愉快');
      setDraftInput1(v2.moodNote);
    } else if (category === 'habits') {
      setDraftInput1('');
    } else if (category === 'medication') {
      setDraftInput1('');
      setDraftInput2('08:00');
    }
    setAddModalVisible(true);
  };

  const handleSaveModalEntry = () => {
    haptic.success();
    const nowTime = formatNowClock();
    if (category === 'activity') {
      const addSteps = Math.max(0, parseInt(draftInput1, 10) || 0);
      const addMins = Math.max(0, parseInt(draftInput2, 10) || 0);
      updateV2((prev) => ({
        ...prev,
        steps: addSteps,
        activeMinutes: addMins,
        distanceKm: Number(((addSteps * 0.72) / 1000).toFixed(1)),
        activityLogs: [
          {
            id: `act_${Date.now()}`,
            label: addMins > 0 ? '运动活动' : '步行',
            time: nowTime,
            valueText: `${addSteps.toLocaleString()} 步 · ${addMins} 分钟`,
          },
          ...prev.activityLogs.slice(0, 29),
        ],
      }));
    } else if (category === 'sleep') {
      const hrs = Math.max(0, Math.min(20, parseInt(draftInput1, 10) || 0));
      const mins = Math.max(0, Math.min(59, parseInt(draftInput2, 10) || 0));
      updateV2((prev) => ({
        ...prev,
        sleepHours: hrs,
        sleepMinutes: mins,
        bedTime: '23:15',
        wakeTime: '07:00',
        sleepLogs: [
          {
            id: `slp_${Date.now()}`,
            label: '睡眠记录',
            time: nowTime,
            valueText: `${hrs} 小时 ${mins} 分钟`,
          },
          ...prev.sleepLogs.slice(0, 29),
        ],
      }));
    } else if (category === 'body') {
      const w = draftInput1.trim();
      const h = draftInput2.trim();
      updateV2((prev) => ({
        ...prev,
        weightKg: w,
        heightCm: h,
        bodyLogs: w
          ? [
              { id: `body_${Date.now()}`, label: '体重', time: nowTime, valueText: `${w} kg` },
              ...prev.bodyLogs.slice(0, 29),
            ]
          : prev.bodyLogs,
      }));
    } else if (category === 'mental') {
      updateV2((prev) => ({
        ...prev,
        mood: draftMood,
        moodNote: draftInput1.trim(),
        moodLogs: [
          {
            id: `mood_${Date.now()}`,
            label: draftMood,
            time: nowTime,
            valueText: draftInput1.trim() || '查看',
          },
          ...prev.moodLogs.slice(0, 29),
        ],
      }));
    } else if (category === 'habits') {
      const title = draftInput1.trim();
      if (!title) {
        Alert.alert('请输入习惯名称');
        return;
      }
      updateV2((prev) => ({
        ...prev,
        habits: [...prev.habits, { id: `h_${Date.now()}`, title, done: false }],
      }));
    } else if (category === 'medication') {
      const name = draftInput1.trim();
      if (!name) {
        Alert.alert('请输入用药名称');
        return;
      }
      const time = draftInput2.trim() || '08:00';
      updateV2((prev) => ({
        ...prev,
        medsEnabled: true,
        medPlans: [...prev.medPlans, { id: `m_${Date.now()}`, name, time, taken: false }],
      }));
    }
    setAddModalVisible(false);
  };

  // 构建近期记录
  const recentLogs: HealthLogEntry[] = useMemo(() => {
    switch (category) {
      case 'water':
        return v2.waterLogs;
      case 'diet':
        return MEALS.filter((m) => Boolean(mealsStatus?.[m])).map((m) => ({
          id: `meal_${m}`,
          label: m,
          time: v2.dietLogTimes[m] || '今天已打卡',
          valueText: '查看',
        }));
      case 'activity':
        return v2.activityLogs;
      case 'sleep':
        return v2.sleepLogs;
      case 'body':
        return v2.bodyLogs;
      case 'mental':
        return v2.moodLogs;
      case 'medication':
        return v2.medLogs;
      case 'cycle':
        return v2.cycleLogs;
      case 'habits':
        return [];
    }
  }, [category, v2, mealsStatus]);

  const visibleLogs = showAllRecords ? recentLogs : recentLogs.slice(0, 4);

  const weightNum = parseFloat(v2.weightKg);
  const heightNum = parseFloat(v2.heightCm);
  const bmi =
    Number.isFinite(weightNum) && Number.isFinite(heightNum) && weightNum > 0 && heightNum > 50
      ? (weightNum / Math.pow(heightNum / 100, 2)).toFixed(1)
      : '--';

  // 经期管理月历天数
  const yearNum = today.getFullYear();
  const monthNum = today.getMonth();
  const daysInMonth = new Date(yearNum, monthNum + 1, 0).getDate();
  const firstDayOffset = (new Date(yearNum, monthNum, 1).getDay() + 6) % 7; // 周一为 0

  const headerTop = Math.max(insets.top + 8, 16);
  const contentTopOffset = headerTop + 56;

  return (
    <View style={[styles.container, { backgroundColor: palette.pageBg }]}>
      <StatusBar style={isDark ? 'light' : 'dark'} />

      <ScrollView
        showsVerticalScrollIndicator={false}
        scrollEnabled={scrollEnabled}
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
          {/* 34px 大标题 */}
          <Text style={[healthType.pageTitle, font('700'), styles.pageTitle, { color: palette.primaryText }]}>
            {spec.title}
          </Text>

          {/* 主图卡（经期管理为月历，其余 8 项为 日/周/月/年 + 大数值 + 7 柱图） */}
          <View style={[styles.chartCard, { backgroundColor: palette.cardBg }]}>
            {category === 'cycle' ? (
              <View>
                <View style={styles.calHeader}>
                  <Text style={[styles.calTitle, font('700'), { color: palette.primaryText }]}>
                    {yearNum}年{monthNum + 1}月
                  </Text>
                  <Text style={[healthType.caption, font('500'), { color: spec.color }]}>
                    点击日期标记经期
                  </Text>
                </View>
                <View style={styles.calWeekRow}>
                  {CALENDAR_WEEKDAYS.map((w) => (
                    <Text
                      key={w}
                      style={[styles.calCellText, font('500'), { color: palette.secondaryText }]}
                    >
                      {w}
                    </Text>
                  ))}
                </View>
                <View style={styles.calGrid}>
                  {Array.from({ length: firstDayOffset }).map((_, i) => (
                    <View key={`empty_${i}`} style={styles.calCell} />
                  ))}
                  {Array.from({ length: daysInMonth }, (_, i) => i + 1).map((day) => {
                    const marked = v2.cycleDaysInMonth.includes(day);
                    const isToday = day === today.getDate();
                    return (
                      <Pressable
                        key={day}
                        onPress={() => {
                          haptic.selection();
                          updateV2((prev) => {
                            const exists = prev.cycleDaysInMonth.includes(day);
                            const nextDays = exists
                              ? prev.cycleDaysInMonth.filter((d) => d !== day)
                              : [...prev.cycleDaysInMonth, day].sort((a, b) => a - b);
                            return {
                              ...prev,
                              cycleEnabled: true,
                              cycleDaysInMonth: nextDays,
                              cycleDaysLogged: nextDays.length,
                              cycleStartLabel:
                                nextDays.length > 0 ? `${monthNum + 1}月${nextDays[0]}日` : '未记录',
                              cycleStatus: nextDays.length > 0 ? '已记录经期' : '未记录',
                              cycleLogs: !exists
                                ? [
                                    {
                                      id: `cyc_${Date.now()}`,
                                      label: '经期记录',
                                      time: `${monthNum + 1}月${day}日`,
                                      valueText: '已标记',
                                    },
                                    ...prev.cycleLogs.slice(0, 29),
                                  ]
                                : prev.cycleLogs,
                            };
                          });
                        }}
                        style={styles.calCell}
                      >
                        <View
                          style={[
                            styles.calDayCircle,
                            marked && { backgroundColor: spec.color },
                            !marked && isToday && { borderWidth: 1.5, borderColor: spec.color },
                          ]}
                        >
                          <Text
                            style={[
                              styles.calDayNum,
                              font(marked || isToday ? '600' : '400'),
                              { color: marked ? '#ffffff' : palette.primaryText },
                            ]}
                          >
                            {day}
                          </Text>
                        </View>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            ) : (
              <>
                <View style={[styles.rangeTrack, { backgroundColor: palette.trackBg }]}>
                  {TIME_RANGES.map((item) => {
                    const active = range === item.key;
                    return (
                      <Pressable
                        key={item.key}
                        onPress={() => {
                          haptic.selection();
                          setRange(item.key);
                        }}
                        style={[
                          styles.rangeBtn,
                          active && [styles.rangeBtnActive, { backgroundColor: palette.cardBg }],
                        ]}
                      >
                        <Text
                          style={[
                            styles.rangeLabel,
                            font(active ? '600' : '400'),
                            { color: active ? palette.primaryText : palette.secondaryText },
                          ]}
                        >
                          {item.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>

                <Text style={[styles.chartSubLabel, font('500'), { color: spec.color }]}>
                  {spec.chartLabel}
                </Text>
                <View style={styles.heroValueRow}>
                  <Text style={[styles.heroValue, font('700'), { color: palette.primaryText }]}>
                    {chartModel.value}
                  </Text>
                  {chartModel.unit ? (
                    <Text style={[styles.heroUnit, font('400'), { color: palette.secondaryText }]}>
                      {chartModel.unit}
                    </Text>
                  ) : null}
                </View>
                <Text style={[healthType.caption, font('400'), styles.heroDate, { color: palette.secondaryText }]}>
                  {shortDateLabel}
                </Text>

                <FigmaDetailBarChart
                  values={chartModel.bars}
                  yLabels={chartModel.yLabels}
                  color={spec.color}
                  softColor={spec.soft}
                  dark={isDark}
                />
              </>
            )}
          </View>

          {/* 中段概览/目标卡片（严格按 Figma 顺序紧接主图卡下方，清晰 1px 灰色分隔线） */}
          <Text style={[healthType.sectionTitle, font('700'), styles.sectionHeading, { color: palette.primaryText }]}>
            {spec.overviewHeading}
          </Text>

          <View style={[styles.overviewCard, { backgroundColor: palette.cardBg }]}>
            {category === 'water' && (
              <>
                <View style={[styles.kvRow, { borderBottomColor: palette.separator }]}>
                  <Text style={[styles.kvTitleBold, font('600'), { color: palette.primaryText }]}>
                    每日目标 {safeMaxWater.toLocaleString()} mL
                  </Text>
                  <Pressable onPress={() => { haptic.light(); setFigmaModal('waterGoal'); }}>
                    <Text style={[styles.linkText, font('500'), { color: palette.accent }]}>目标设置</Text>
                  </Pressable>
                </View>
                <View style={[styles.kvRow, { borderBottomColor: palette.separator }]}>
                  <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>剩余目标</Text>
                  <Text style={[styles.kvValue, font('400'), { color: palette.primaryText }]}>
                    {waterRemaining.toLocaleString()} mL
                  </Text>
                </View>
                <View style={styles.kvRowLast}>
                  <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>今日完成</Text>
                  <Text style={[styles.kvValue, font('500'), { color: palette.primaryText }]}>{waterPct}%</Text>
                </View>
              </>
            )}

            {category === 'diet' && (
              <>
                <View style={[styles.kvRow, { borderBottomColor: palette.separator }]}>
                  <Text style={[styles.kvTitleBold, font('600'), { color: palette.primaryText }]}>
                    每日三餐记录
                  </Text>
                  <Pressable onPress={() => { haptic.light(); setFigmaModal('dietGoal'); }}>
                    <Text style={[styles.linkText, font('500'), { color: palette.accent }]}>目标设置</Text>
                  </Pressable>
                </View>
                {MEALS.map((meal, idx) => {
                  const done = Boolean(mealsStatus?.[meal]);
                  return (
                    <Pressable
                      key={meal}
                      onPress={() => openMeal(meal)}
                      style={({ pressed }) => [
                        idx < MEALS.length - 1 ? styles.kvRow : styles.kvRowLast,
                        { borderBottomColor: palette.separator },
                        pressed && styles.pressed,
                      ]}
                    >
                      <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>
                        {meal}
                      </Text>
                      <Text
                        style={[
                          styles.kvValue,
                          font(done ? '500' : '400'),
                          { color: done ? spec.color : palette.secondaryText },
                        ]}
                      >
                        {done ? '已记录' : '未记录'}
                      </Text>
                    </Pressable>
                  );
                })}
              </>
            )}

            {category === 'activity' && (
              <>
                <View style={[styles.kvRow, { borderBottomColor: palette.separator }]}>
                  <Text style={[styles.kvTitleBold, font('600'), { color: palette.primaryText }]}>
                    每日目标 {v2.stepGoal.toLocaleString()} 步
                  </Text>
                  <Pressable onPress={() => { haptic.light(); setFigmaModal('activityGoal'); }}>
                    <Text style={[styles.linkText, font('500'), { color: palette.accent }]}>目标设置</Text>
                  </Pressable>
                </View>
                <View style={[styles.kvRow, { borderBottomColor: palette.separator }]}>
                  <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>步行距离</Text>
                  <Text style={[styles.kvValue, font('400'), { color: palette.primaryText }]}>
                    {v2.distanceKm.toFixed(1)} km
                  </Text>
                </View>
                <View style={styles.kvRowLast}>
                  <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>运动时长</Text>
                  <Text style={[styles.kvValue, font('400'), { color: palette.primaryText }]}>
                    {v2.activeMinutes} 分钟
                  </Text>
                </View>
              </>
            )}

            {category === 'sleep' && (
              <>
                <View style={[styles.kvRow, { borderBottomColor: palette.separator }]}>
                  <Text style={[styles.kvTitleBold, font('600'), { color: palette.primaryText }]}>
                    每日目标 {v2.sleepGoalHours} 小时
                  </Text>
                  <Pressable onPress={() => { haptic.light(); setFigmaModal('sleepGoal'); }}>
                    <Text style={[styles.linkText, font('500'), { color: palette.accent }]}>目标设置</Text>
                  </Pressable>
                </View>
                <View style={[styles.kvRow, { borderBottomColor: palette.separator }]}>
                  <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>入睡时间</Text>
                  <Text style={[styles.kvValue, font('400'), { color: palette.primaryText }]}>{v2.bedTime}</Text>
                </View>
                <View style={styles.kvRowLast}>
                  <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>起床时间</Text>
                  <Text style={[styles.kvValue, font('400'), { color: palette.primaryText }]}>{v2.wakeTime}</Text>
                </View>
              </>
            )}

            {category === 'body' && (
              <>
                <View style={[styles.kvRow, { borderBottomColor: palette.separator }]}>
                  <Text style={[styles.kvTitleBold, font('600'), { color: palette.primaryText }]}>身体数据</Text>
                  <Pressable onPress={() => { haptic.light(); setFigmaModal('editBody'); }}>
                    <Text style={[styles.linkText, font('500'), { color: palette.accent }]}>编辑数据</Text>
                  </Pressable>
                </View>
                <View style={[styles.kvRow, { borderBottomColor: palette.separator }]}>
                  <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>身高</Text>
                  <Text style={[styles.kvValue, font('400'), { color: palette.primaryText }]}>
                    {v2.heightCm ? `${v2.heightCm} cm` : '未设置'}
                  </Text>
                </View>
                <View style={styles.kvRowLast}>
                  <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>BMI</Text>
                  <Text style={[styles.kvValue, font('500'), { color: palette.primaryText }]}>{bmi}</Text>
                </View>
              </>
            )}

            {category === 'mental' && (
              <>
                <View style={[styles.kvRow, { borderBottomColor: palette.separator }]}>
                  <Text style={[styles.kvTitleBold, font('600'), { color: palette.primaryText }]}>本周记录</Text>
                  <Pressable onPress={openAddModal}>
                    <Text style={[styles.linkText, font('500'), { color: palette.accent }]}>记录心情</Text>
                  </Pressable>
                </View>
                <View style={[styles.kvRow, { borderBottomColor: palette.separator }]}>
                  <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>已记录次数</Text>
                  <Text style={[styles.kvValue, font('400'), { color: palette.primaryText }]}>
                    {v2.moodLogs.length} 次
                  </Text>
                </View>
                <View style={styles.kvRowLast}>
                  <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>最近心情</Text>
                  <Text style={[styles.kvValue, font('500'), { color: spec.color }]}>
                    {v2.mood || '未记录'}
                  </Text>
                </View>
              </>
            )}

            {category === 'habits' && (
              <>
                <View style={[styles.kvRow, { borderBottomColor: palette.separator }]}>
                  <Text style={[styles.kvTitleBold, font('600'), { color: palette.primaryText }]}>今日习惯</Text>
                  <Pressable onPress={() => { haptic.light(); setFigmaModal('manageHabits'); }}>
                    <Text style={[styles.linkText, font('500'), { color: palette.accent }]}>管理</Text>
                  </Pressable>
                </View>
                {v2.habits.filter((h) => h.enabled !== false).map((h, idx, arr) => (
                  <Pressable
                    key={h.id}
                    onPress={() => {
                      haptic.selection();
                      updateV2((prev) => ({
                        ...prev,
                        habits: prev.habits.map((item) =>
                          item.id === h.id ? { ...item, done: !item.done } : item,
                        ),
                      }));
                    }}
                    style={({ pressed }) => [
                      idx < arr.length - 1 ? styles.kvRow : styles.kvRowLast,
                      { borderBottomColor: palette.separator },
                      pressed && styles.pressed,
                    ]}
                  >
                    <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>
                      {h.title}
                    </Text>
                    <Text
                      style={[
                        styles.kvValue,
                        font(h.done ? '600' : '400'),
                        { color: h.done ? spec.color : palette.secondaryText },
                      ]}
                    >
                      {h.done ? '✓ 已完成' : '未完成'}
                    </Text>
                  </Pressable>
                ))}
              </>
            )}

            {category === 'medication' && (
              <>
                <View style={[styles.kvRow, { borderBottomColor: palette.separator }]}>
                  <Text style={[styles.kvTitleBold, font('600'), { color: palette.primaryText }]}>今日计划</Text>
                  <Pressable onPress={() => { haptic.light(); setFigmaModal('manageMeds'); }}>
                    <Text style={[styles.linkText, font('500'), { color: palette.accent }]}>管理计划</Text>
                  </Pressable>
                </View>
                {v2.medPlans.filter((m) => m.enabled !== false).map((m, idx, arr) => (
                  <Pressable
                    key={m.id}
                    onPress={() => {
                      haptic.light();
                      setSelectedMedPlan(m);
                      setFigmaModal('recordMedStatus');
                    }}
                    style={({ pressed }) => [
                      idx < arr.length - 1 ? styles.kvRow : styles.kvRowLast,
                      { borderBottomColor: palette.separator },
                      pressed && styles.pressed,
                    ]}
                  >
                    <View>
                      <Text style={[styles.kvLabel, font('500'), { color: palette.primaryText }]}>
                        {m.name}
                      </Text>
                      <Text style={[healthType.micro, font('400'), { color: palette.secondaryText }]}>
                        {m.time}
                      </Text>
                    </View>
                    <Text
                      style={[
                        styles.kvValue,
                        font(m.taken ? '600' : '400'),
                        { color: m.taken ? spec.color : m.status === 'skipped' ? palette.mutedText : palette.secondaryText },
                      ]}
                    >
                      {m.status === 'skipped' ? '已跳过' : m.taken ? '已服用' : '去记录'}
                    </Text>
                  </Pressable>
                ))}
              </>
            )}

            {category === 'cycle' && (
              <>
                <View style={[styles.kvRow, { borderBottomColor: palette.separator }]}>
                  <Text style={[styles.kvTitleBold, font('600'), { color: palette.primaryText }]}>周期概览</Text>
                  <Pressable onPress={() => { haptic.light(); setFigmaModal('addCycleDate'); }}>
                    <Text style={[styles.linkText, font('500'), { color: palette.accent }]}>添加经期</Text>
                  </Pressable>
                </View>
                <View style={[styles.kvRow, { borderBottomColor: palette.separator }]}>
                  <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>上次经期开始</Text>
                  <Text style={[styles.kvValue, font('400'), { color: palette.primaryText }]}>
                    {v2.cycleStartLabel}
                  </Text>
                </View>
                <View style={styles.kvRowLast}>
                  <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>本次已记录</Text>
                  <Text style={[styles.kvValue, font('500'), { color: palette.primaryText }]}>
                    {v2.cycleDaysLogged} 天
                  </Text>
                </View>
              </>
            )}
          </View>

          {category === 'medication' && (
            <Text style={[styles.disclaimer, font('400'), { color: palette.secondaryText }]}>
              仅记录用户设置的计划，不提供用药建议。
            </Text>
          )}

          {/* 近期记录白卡（生活习惯直接在上方卡片打勾，其余 8 项均展示近期记录流水） */}
          {category !== 'habits' && (
            <>
              <View style={styles.sectionHeaderRow}>
                <Text style={[healthType.sectionTitle, font('700'), { color: palette.primaryText }]}>
                  近期记录
                </Text>
                {recentLogs.length > 4 && (
                  <Pressable onPress={() => setShowAllRecords((v) => !v)}>
                    <Text style={[styles.linkText, font('500'), { color: palette.accent }]}>
                      {showAllRecords ? '收起' : '全部记录'}
                    </Text>
                  </Pressable>
                )}
              </View>

              <View style={[styles.overviewCard, { backgroundColor: palette.cardBg }]}>
                {visibleLogs.length === 0 ? (
                  <View style={styles.emptyLogRow}>
                    <Text style={[healthType.caption, font('400'), { color: palette.secondaryText }]}>
                      暂无记录，点击右上角「{spec.addLabel}」开始记录
                    </Text>
                  </View>
                ) : (
                  visibleLogs.map((entry, idx) => (
                    <Pressable
                      key={entry.id}
                      disabled={category !== 'diet'}
                      onPress={() => {
                        if (category === 'diet') openMeal(entry.label);
                      }}
                      style={({ pressed }) => [
                        idx < visibleLogs.length - 1 ? styles.logRow : styles.logRowLast,
                        { borderBottomColor: palette.separator },
                        pressed && category === 'diet' && styles.pressed,
                      ]}
                    >
                      <View>
                        <Text style={[styles.kvLabel, font('500'), { color: palette.primaryText }]}>
                          {entry.label}
                        </Text>
                        <Text style={[healthType.micro, font('400'), styles.logTime, { color: palette.secondaryText }]}>
                          {entry.time}
                        </Text>
                      </View>
                      <Text
                        style={[
                          styles.kvValue,
                          font('500'),
                          { color: category === 'diet' ? palette.accent : palette.primaryText },
                        ]}
                      >
                        {entry.valueText}
                      </Text>
                    </Pressable>
                  ))
                )}
              </View>
            </>
          )}
          {/* 饮水二级页严格按 Figma 185:693 呈现：主图卡 → 目标与概览 → 近期记录；滑动调节放入「添加记录」弹窗内 */}
        </View>
      </ScrollView>

      {/* 顶部悬浮 Liquid Glass 导航栏：左上返回圆钮 + 右上「添加记录」胶囊 */}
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
          scaleTo={0.86}
          accessibilityRole="button"
          accessibilityLabel="返回"
        >
          <GlassSurface dark={isDark} radius={22} style={styles.circleBtn}>
            <SemanticIcon name="chevronBack" size={20} color={palette.primaryText} />
          </GlassSurface>
        </SpringGlassPressable>

        <SpringGlassPressable
          onPress={openAddModal}
          scaleTo={0.9}
          accessibilityRole="button"
          accessibilityLabel={spec.addLabel}
        >
          <GlassSurface dark={isDark} radius={22} style={styles.addPillBtn}>
            <Text style={[styles.addPillText, font('500'), { color: palette.primaryText }]}>
              {spec.addLabel}
            </Text>
          </GlassSurface>
        </SpringGlassPressable>
      </View>

      {/* 饮食打卡与食谱抽屉 */}
      <MealDetailSheet
        meal={selectedMeal}
        sessionOwnerKey={currentSessionOwnerKey}
        selectionId={selectedMealSelectionId}
        checked={selectedMeal ? mealsStatus?.[selectedMeal] : false}
        onClose={closeMeal}
        onConfirm={handleConfirmMeal}
        onUndo={undoCheck}
      />

      {/* 添加记录弹性弹窗 */}
      <AppleSpringModal
        visible={addModalVisible}
        variant="dialog"
        avoidKeyboard
        onClose={() => setAddModalVisible(false)}
      >
        <View style={[styles.modalCard, { backgroundColor: palette.cardBg }]}>
            <View style={[styles.modalHeader, { borderBottomColor: palette.separator }]}>
              <TouchableOpacity activeOpacity={Platform.OS === 'android' ? 1 : 0.65} onPress={() => setAddModalVisible(false)}>
                <Text style={[styles.modalBtnText, { color: palette.secondaryText }]}>取消</Text>
              </TouchableOpacity>
              <Text style={[styles.modalTitle, font('700'), { color: palette.primaryText }]}>
                {spec.addLabel}
              </Text>
              {category === 'water' || category === 'diet' || category === 'cycle' ? (
                <TouchableOpacity activeOpacity={Platform.OS === 'android' ? 1 : 0.65} onPress={() => setAddModalVisible(false)}>
                  <Text style={[styles.modalBtnText, font('600'), { color: palette.accent }]}>完成</Text>
                </TouchableOpacity>
              ) : (
                <TouchableOpacity activeOpacity={Platform.OS === 'android' ? 1 : 0.65} onPress={handleSaveModalEntry}>
                  <Text style={[styles.modalBtnText, font('600'), { color: palette.accent }]}>保存</Text>
                </TouchableOpacity>
              )}
            </View>

            <View style={styles.modalBody}>
              {category === 'water' && (
                <View style={styles.waterModalContent}>
                  <View style={styles.quickGrid}>
                    {[150, 200, 300, 500].map((ml) => (
                      <Pressable
                        key={ml}
                        onPress={() => {
                          handleQuickAddWater(ml);
                          setAddModalVisible(false);
                        }}
                        style={({ pressed }) => [
                          styles.quickWaterPill,
                          { backgroundColor: spec.soft, borderColor: spec.color },
                          pressed && styles.pressed,
                        ]}
                      >
                        <Text style={[styles.quickWaterText, font('600'), { color: spec.color }]}>
                          +{ml} mL
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                  <View style={styles.waterSliderWrap}>
                    <WaterProgress
                      waterAmount={waterAmount}
                      maxWater={maxWater}
                      onSetWater={(next) => {
                        const diff = next - waterAmount;
                        setWaterDirect(next);
                        if (diff > 0) {
                          updateV2((prev) => ({
                            ...prev,
                            waterLogs: [
                              {
                                id: `w_${Date.now()}`,
                                label: '饮水',
                                time: formatNowClock(),
                                valueText: `+${diff} mL`,
                              },
                              ...prev.waterLogs.slice(0, 29),
                            ],
                          }));
                        }
                      }}
                      onMaxWaterChange={updateMaxWater}
                      setScrollEnabled={setScrollEnabled}
                    />
                  </View>
                </View>
              )}

              {category === 'diet' && (
                <View style={styles.modalList}>
                  {MEALS.map((meal, idx) => (
                    <Pressable
                      key={meal}
                      onPress={() => {
                        setAddModalVisible(false);
                        openMeal(meal);
                      }}
                      style={[
                        idx < MEALS.length - 1 ? styles.kvRow : styles.kvRowLast,
                        { borderBottomColor: palette.separator },
                      ]}
                    >
                      <Text style={[styles.kvLabel, font('500'), { color: palette.primaryText }]}>
                        记录{meal}
                      </Text>
                      <Text style={[styles.kvValue, { color: palette.accent }]}>
                        {mealsStatus?.[meal] ? '已打卡 · 查看' : '去打卡 ›'}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              )}

              {category === 'activity' && (
                <>
                  <Text style={[styles.fieldLabel, font('500'), { color: palette.secondaryText }]}>
                    今日步数（步）
                  </Text>
                  <TextInput
                    style={[styles.textField, { color: palette.primaryText, borderColor: palette.separator }]}
                    keyboardType="number-pad"
                    value={draftInput1}
                    onChangeText={setDraftInput1}
                    placeholder="例如 6428"
                    placeholderTextColor={palette.mutedText}
                  />
                  <Text style={[styles.fieldLabel, font('500'), { color: palette.secondaryText }]}>
                    运动时长（分钟）
                  </Text>
                  <TextInput
                    style={[styles.textField, { color: palette.primaryText, borderColor: palette.separator }]}
                    keyboardType="number-pad"
                    value={draftInput2}
                    onChangeText={setDraftInput2}
                    placeholder="例如 35"
                    placeholderTextColor={palette.mutedText}
                  />
                </>
              )}

              {category === 'sleep' && (
                <>
                  <Text style={[styles.fieldLabel, font('500'), { color: palette.secondaryText }]}>
                    睡眠小时数
                  </Text>
                  <TextInput
                    style={[styles.textField, { color: palette.primaryText, borderColor: palette.separator }]}
                    keyboardType="number-pad"
                    value={draftInput1}
                    onChangeText={setDraftInput1}
                    placeholder="例如 7"
                    placeholderTextColor={palette.mutedText}
                  />
                  <Text style={[styles.fieldLabel, font('500'), { color: palette.secondaryText }]}>
                    附加分钟数（0-59）
                  </Text>
                  <TextInput
                    style={[styles.textField, { color: palette.primaryText, borderColor: palette.separator }]}
                    keyboardType="number-pad"
                    value={draftInput2}
                    onChangeText={setDraftInput2}
                    placeholder="例如 42"
                    placeholderTextColor={palette.mutedText}
                  />
                </>
              )}

              {category === 'body' && (
                <>
                  <Text style={[styles.fieldLabel, font('500'), { color: palette.secondaryText }]}>
                    体重（kg）
                  </Text>
                  <TextInput
                    style={[styles.textField, { color: palette.primaryText, borderColor: palette.separator }]}
                    keyboardType="decimal-pad"
                    value={draftInput1}
                    onChangeText={setDraftInput1}
                    placeholder="例如 62.0"
                    placeholderTextColor={palette.mutedText}
                  />
                  <Text style={[styles.fieldLabel, font('500'), { color: palette.secondaryText }]}>
                    身高（cm）
                  </Text>
                  <TextInput
                    style={[styles.textField, { color: palette.primaryText, borderColor: palette.separator }]}
                    keyboardType="decimal-pad"
                    value={draftInput2}
                    onChangeText={setDraftInput2}
                    placeholder="例如 175"
                    placeholderTextColor={palette.mutedText}
                  />
                </>
              )}

              {category === 'mental' && (
                <>
                  <View style={styles.chipWrap}>
                    {MOOD_OPTIONS.map((m) => {
                      const active = draftMood === m;
                      return (
                        <Pressable
                          key={m}
                          onPress={() => {
                            haptic.selection();
                            setDraftMood(m);
                          }}
                          style={[
                            styles.moodChip,
                            {
                              backgroundColor: active ? spec.soft : palette.pageBg,
                              borderColor: active ? spec.color : palette.separator,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.moodChipText,
                              font(active ? '600' : '400'),
                              { color: active ? spec.color : palette.primaryText },
                            ]}
                          >
                            {m}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                  <TextInput
                    style={[styles.textField, { color: palette.primaryText, borderColor: palette.separator }]}
                    value={draftInput1}
                    onChangeText={setDraftInput1}
                    placeholder="补充一句今日心情笔记（可选）"
                    placeholderTextColor={palette.mutedText}
                  />
                </>
              )}

              {category === 'habits' && (
                <>
                  <Text style={[styles.fieldLabel, font('500'), { color: palette.secondaryText }]}>
                    新习惯名称
                  </Text>
                  <TextInput
                    style={[styles.textField, { color: palette.primaryText, borderColor: palette.separator }]}
                    value={draftInput1}
                    onChangeText={setDraftInput1}
                    placeholder="例如 冥想 10 分钟"
                    placeholderTextColor={palette.mutedText}
                    autoFocus
                  />
                </>
              )}

              {category === 'medication' && (
                <>
                  <Text style={[styles.fieldLabel, font('500'), { color: palette.secondaryText }]}>
                    用药 / 营养剂名称
                  </Text>
                  <TextInput
                    style={[styles.textField, { color: palette.primaryText, borderColor: palette.separator }]}
                    value={draftInput1}
                    onChangeText={setDraftInput1}
                    placeholder="例如 维生素 C"
                    placeholderTextColor={palette.mutedText}
                    autoFocus
                  />
                  <Text style={[styles.fieldLabel, font('500'), { color: palette.secondaryText }]}>
                    计划时间
                  </Text>
                  <TextInput
                    style={[styles.textField, { color: palette.primaryText, borderColor: palette.separator }]}
                    value={draftInput2}
                    onChangeText={setDraftInput2}
                    placeholder="例如 08:00"
                    placeholderTextColor={palette.mutedText}
                  />
                </>
              )}

              {category === 'cycle' && (
                <>
                  <Pressable
                    onPress={() => {
                      haptic.light();
                      setAddModalVisible(false);
                      setFigmaModal('addCycleDate');
                    }}
                    style={[
                      styles.moodChip,
                      {
                        backgroundColor: spec.soft,
                        borderColor: spec.color,
                        alignSelf: 'flex-start',
                        marginBottom: 8,
                      },
                    ]}
                  >
                    <Text style={[styles.moodChipText, font('600'), { color: spec.color }]}>
                      记录经期开始 / 结束日期 →
                    </Text>
                  </Pressable>
                  <Text style={[styles.fieldLabel, font('500'), { color: palette.secondaryText }]}>
                    记录今日症状
                  </Text>
                  <View style={styles.chipWrap}>
                    {CYCLE_SYMPTOMS.map((sym) => {
                      const active = v2.cycleSymptoms.includes(sym);
                      return (
                        <Pressable
                          key={sym}
                          onPress={() => {
                            haptic.selection();
                            updateV2((prev) => {
                              const nextSyms = prev.cycleSymptoms.includes(sym)
                                ? prev.cycleSymptoms.filter((s) => s !== sym)
                                : [...prev.cycleSymptoms, sym];
                              return {
                                ...prev,
                                cycleEnabled: true,
                                cycleSymptoms: nextSyms,
                                cycleLogs: !active
                                  ? [
                                      {
                                        id: `sym_${Date.now()}`,
                                        label: '症状记录',
                                        time: formatNowClock(),
                                        valueText: sym,
                                      },
                                      ...prev.cycleLogs.slice(0, 29),
                                    ]
                                  : prev.cycleLogs,
                              };
                            });
                          }}
                          style={[
                            styles.moodChip,
                            {
                              backgroundColor: active ? spec.soft : palette.pageBg,
                              borderColor: active ? spec.color : palette.separator,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.moodChipText,
                              font(active ? '600' : '400'),
                              { color: active ? spec.color : palette.primaryText },
                            ]}
                          >
                            {sym}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </>
              )}
            </View>
        </View>
      </AppleSpringModal>

      <HealthGoalAndManageModals
        dark={isDark}
        modal={figmaModal}
        onClose={() => setFigmaModal(null)}
        onNavigateModal={setFigmaModal}
        v2={v2}
        updateV2={updateV2}
        maxWater={safeMaxWater}
        updateMaxWater={updateMaxWater}
        selectedHabit={selectedHabit}
        onSelectHabit={setSelectedHabit}
        selectedMedPlan={selectedMedPlan}
        onSelectMedPlan={setSelectedMedPlan}
        onOpenAddHabit={openAddModal}
        onOpenAddMed={openAddModal}
      />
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
    justifyContent: 'space-between',
  },
  circleBtn: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addPillBtn: {
    height: 44,
    paddingHorizontal: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addPillText: {
    fontSize: 15,
    lineHeight: 20,
  },
  wrapper: { width: '100%' },
  pageTitle: {
    marginTop: 4,
    marginBottom: 16,
  },
  chartCard: {
    borderRadius: 22,
    padding: 18,
  },
  rangeTrack: {
    flexDirection: 'row',
    borderRadius: 18,
    padding: 3,
    marginBottom: 18,
  },
  rangeBtn: {
    flex: 1,
    height: 32,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rangeBtnActive: {
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.08,
    shadowRadius: 4,
  },
  rangeLabel: { fontSize: 14 },
  chartSubLabel: {
    fontSize: 14,
    marginBottom: 4,
  },
  heroValueRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 6,
  },
  heroValue: {
    fontSize: 34,
    lineHeight: 40,
  },
  heroUnit: {
    fontSize: 14,
  },
  heroDate: {
    marginTop: 4,
    marginBottom: 18,
  },
  chartOuter: {
    marginTop: 4,
  },
  chartBody: {
    height: 156,
    flexDirection: 'row',
    alignItems: 'stretch',
    position: 'relative',
  },
  gridLinesWrap: {
    ...StyleSheet.absoluteFill,
    right: 42,
    justifyContent: 'space-between',
  },
  gridLine: {
    height: 1,
  },
  barsArea: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-around',
    paddingHorizontal: 4,
  },
  barColumn: {
    flex: 1,
    alignItems: 'center',
    height: '100%',
    justifyContent: 'flex-end',
  },
  barSlot: {
    width: 18,
    height: '100%',
    justifyContent: 'flex-end',
  },
  barFill: {
    width: '100%',
    borderRadius: 6,
  },
  yAxis: {
    width: 42,
    justifyContent: 'space-between',
    alignItems: 'flex-end',
    paddingLeft: 6,
  },
  yAxisSpacer: {
    width: 42,
  },
  xAxis: {
    flexDirection: 'row',
    marginTop: 10,
    paddingHorizontal: 4,
  },
  xAxisItem: {
    flex: 1,
    textAlign: 'center',
  },
  axisText: {
    fontSize: 11,
    lineHeight: 14,
  },
  calHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 14,
  },
  calTitle: { fontSize: 18 },
  calWeekRow: {
    flexDirection: 'row',
    marginBottom: 8,
  },
  calCellText: {
    flex: 1,
    textAlign: 'center',
    fontSize: 12,
  },
  calGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  calCell: {
    width: '14.285%',
    aspectRatio: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  calDayCircle: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  calDayNum: { fontSize: 14 },
  sectionHeading: {
    marginTop: 24,
    marginBottom: 12,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 24,
    marginBottom: 12,
  },
  surfaceCard: {
    borderRadius: 22,
    overflow: 'hidden',
  },
  overviewCard: {
    borderRadius: 22,
    paddingHorizontal: 18,
    overflow: 'hidden',
  },
  kvRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 54,
    borderBottomWidth: 1,
  },
  kvRowLast: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 54,
  },
  kvTitleBold: { fontSize: 16 },
  kvLabel: { fontSize: 16 },
  kvValue: { fontSize: 16 },
  linkText: { fontSize: 14 },
  logRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 14,
    borderBottomWidth: 1,
  },
  logRowLast: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 14,
  },
  logTime: { marginTop: 3 },
  emptyLogRow: {
    paddingVertical: 22,
    alignItems: 'center',
  },
  disclaimer: {
    fontSize: 12,
    lineHeight: 18,
    marginTop: 10,
    paddingHorizontal: 6,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  modalCard: {
    width: '100%',
    maxWidth: 420,
    borderRadius: 22,
    overflow: 'hidden',
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: 1,
  },
  modalTitle: { fontSize: 17 },
  modalBtnText: { fontSize: 16 },
  modalBody: { padding: 18 },
  waterModalContent: { gap: 14 },
  waterSliderWrap: { marginTop: 4 },
  quickGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
    justifyContent: 'center',
  },
  quickWaterPill: {
    width: '46%',
    height: 48,
    borderRadius: 16,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  quickWaterText: { fontSize: 16 },
  modalList: {},
  fieldLabel: { fontSize: 13, marginBottom: 6, marginTop: 8 },
  textField: {
    height: 44,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 14,
    fontSize: 16,
    marginBottom: 8,
  },
  chipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginBottom: 14,
  },
  moodChip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 18,
    borderWidth: 1,
  },
  moodChipText: { fontSize: 14 },
  pressed: Platform.OS === 'ios' ? { opacity: 0.68 } : {},
});
