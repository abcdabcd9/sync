import React, { useEffect, useRef, useState } from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { haptic } from '../../constants/haptics';
import {
  formatNowClock,
  type HabitItem,
  type HealthV2StoreData,
  type MedPlanItem,
  type SharedGoalItem,
} from '../../hooks/health/useHealthV2Store';
import FigmaSwitch from '../ui/FigmaSwitch';
import GlassSurface from '../ui/GlassSurface';
import SemanticIcon from '../ui/SemanticIcon';
import { useSharedTypography } from '../ui/sharedTypography';
import { healthColors, healthType } from './healthDesign';

export type HealthModalKind =
  | null
  | 'waterGoal'
  | 'sleepGoal'
  | 'activityGoal'
  | 'dietGoal'
  | 'editBody'
  | 'manageHabits'
  | 'editHabit'
  | 'manageMeds'
  | 'editMedPlan'
  | 'recordMedStatus'
  | 'addCycleDate'
  | 'sharedGoals'
  | 'createSharedGoal';

interface HealthGoalAndManageModalsProps {
  dark: boolean;
  modal: HealthModalKind;
  onClose: () => void;
  onNavigateModal: (next: HealthModalKind) => void;
  v2: HealthV2StoreData;
  updateV2: (updater: (prev: HealthV2StoreData) => HealthV2StoreData) => void;
  maxWater?: number;
  updateMaxWater?: (ml: number) => void;
  waterPercent?: number;
  partnerWaterPercent?: number;
  partnerName?: string;
  selectedHabit?: HabitItem | null;
  onSelectHabit?: (h: HabitItem | null) => void;
  selectedMedPlan?: MedPlanItem | null;
  onSelectMedPlan?: (m: MedPlanItem | null) => void;
  onOpenAddHabit?: () => void;
  onOpenAddMed?: () => void;
}

const WATER_PRESETS = [1500, 2000, 2500, 3000] as const;
const SLEEP_PRESETS = [7, 8, 9] as const;
const SHARED_GOAL_TYPES: readonly SharedGoalItem['type'][] = ['饮水', '活动', '睡眠', '饮食', '习惯'];
const CYCLE_FLOW_OPTIONS = ['少量', '中等', '较多'] as const;
const HABIT_FREQ_OPTIONS = ['每天', '工作日', '每周 3 次'] as const;

/**
 * 健康中心 V2.0 专属目标设置、管理与共同目标全套页面（严格还原 Figma `05 · 健康中心`）：
 * - 196:756 饮水目标设置 / 196:1006 睡眠目标设置 / 196:1051 活动目标设置 / 196:1135 饮食目标设置
 * - 196:1094 编辑身体数据 / 202:984 管理习惯 / 202:1028 编辑习惯
 * - 202:1129 管理用药计划 / 202:1168 记录用药状态 / 202:1219 添加经期记录
 * - 203:1328 共同目标 / 203:1368 创建共同目标
 */
export default function HealthGoalAndManageModals({
  dark,
  modal,
  onClose,
  onNavigateModal,
  v2,
  updateV2,
  maxWater = 2000,
  updateMaxWater,
  waterPercent = 0,
  partnerWaterPercent = 0,
  partnerName = '我的搭子',
  selectedHabit,
  onSelectHabit,
  selectedMedPlan,
  onSelectMedPlan,
  onOpenAddHabit,
  onOpenAddMed,
}: HealthGoalAndManageModalsProps) {
  const palette = dark ? healthColors.dark : healthColors.light;
  const font = useSharedTypography();
  const insets = useSafeAreaInsets();

  // 各类表单草稿
  const [waterGoalStr, setWaterGoalStr] = useState(String(maxWater));
  const [sleepGoalStr, setSleepGoalStr] = useState(String(v2.sleepGoalHours));
  const [stepGoalStr, setStepGoalStr] = useState(String(v2.stepGoal));
  const [distGoalStr, setDistGoalStr] = useState(String(v2.distanceGoalKm));
  const [minGoalStr, setMinGoalStr] = useState(String(v2.activeMinutesGoal));

  const [mealsEnabled, setMealsEnabled] = useState(v2.dietMealsEnabled);
  const [nutrition, setNutrition] = useState(v2.dietNutritionGoals);

  const [heightStr, setHeightStr] = useState(v2.heightCm);
  const [weightStr, setWeightStr] = useState(v2.weightKg);

  // 编辑习惯草稿
  const [habitTitle, setHabitTitle] = useState('');
  const [habitFreq, setHabitFreq] = useState('每天');
  const [habitTargetCount, setHabitTargetCount] = useState('1');
  const [habitReminderOn, setHabitReminderOn] = useState(false);
  const [habitReminderTime, setHabitReminderTime] = useState('20:00');

  // 编辑用药计划 & 记录用药状态草稿
  const [medName, setMedName] = useState('');
  const [medTime, setMedTime] = useState('08:00');
  const [medRecordStatus, setMedRecordStatus] = useState<'taken' | 'skipped'>('taken');
  const [medRecordDate, setMedRecordDate] = useState('');
  const [medRecordTime, setMedRecordTime] = useState('');
  const [medRecordNote, setMedRecordNote] = useState('');

  // 添加经期记录草稿
  const [cycleType, setCycleType] = useState<'start' | 'end'>('start');
  const [cycleDateStr, setCycleDateStr] = useState('');
  const [cycleFlow, setCycleFlow] = useState<string>('中等');
  const [cycleNote, setCycleNote] = useState('');

  // 创建共同目标草稿
  const [sgTitle, setSgTitle] = useState('每日饮水');
  const [sgType, setSgType] = useState<SharedGoalItem['type']>('饮水');
  const [sgMyTarget, setSgMyTarget] = useState('2,000 mL');
  const [sgSharedReminder, setSgSharedReminder] = useState(true);

  const latestPropsRef = useRef({ maxWater, v2, selectedHabit, selectedMedPlan });
  useEffect(() => {
    latestPropsRef.current = { maxWater, v2, selectedHabit, selectedMedPlan };
  });

  const selectedHabitId = selectedHabit?.id ?? null;
  const selectedMedPlanId = selectedMedPlan?.id ?? null;

  useEffect(() => {
    if (!modal) return;
    const now = new Date();
    const todayDateLabel = `${now.getMonth() + 1}月${now.getDate()}日`;
    const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const timer = setTimeout(() => {
      const { maxWater: curMaxWater, v2: curV2, selectedHabit: curHabit, selectedMedPlan: curMed } =
        latestPropsRef.current;
      if (modal === 'waterGoal') setWaterGoalStr(String(curMaxWater));
      if (modal === 'sleepGoal') setSleepGoalStr(String(curV2.sleepGoalHours));
      if (modal === 'activityGoal') {
        setStepGoalStr(String(curV2.stepGoal));
        setDistGoalStr(String(curV2.distanceGoalKm));
        setMinGoalStr(String(curV2.activeMinutesGoal));
      }
      if (modal === 'dietGoal') {
        setMealsEnabled(curV2.dietMealsEnabled);
        setNutrition(curV2.dietNutritionGoals);
      }
      if (modal === 'editBody') {
        setHeightStr(curV2.heightCm);
        setWeightStr(curV2.weightKg);
      }
      if (modal === 'editHabit' && curHabit) {
        setHabitTitle(curHabit.title);
        setHabitFreq(curHabit.frequency || '每天');
        setHabitTargetCount(String(curHabit.targetCount ?? 1));
        setHabitReminderOn(Boolean(curHabit.reminderEnabled));
        setHabitReminderTime(curHabit.reminderTime || '20:00');
      }
      if (modal === 'editMedPlan' && curMed) {
        setMedName(curMed.name);
        setMedTime(curMed.time);
      }
      if (modal === 'recordMedStatus' && curMed) {
        setMedRecordStatus(curMed.status === 'skipped' ? 'skipped' : 'taken');
        setMedRecordDate(todayDateLabel);
        setMedRecordTime(curMed.time || hhmm);
        setMedRecordNote(curMed.note || '');
      }
      if (modal === 'addCycleDate') {
        setCycleType('start');
        setCycleDateStr(todayDateLabel);
        setCycleFlow('中等');
        setCycleNote('');
      }
      if (modal === 'createSharedGoal') {
        setSgTitle('每日饮水');
        setSgType('饮水');
        setSgMyTarget(`${curMaxWater.toLocaleString()} mL`);
        setSgSharedReminder(true);
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [modal, selectedHabitId, selectedMedPlanId]);

  if (!modal) return null;

  const isSubView =
    modal === 'editHabit' ||
    modal === 'editMedPlan' ||
    modal === 'createSharedGoal';

  const handleBack = () => {
    haptic.light();
    if (modal === 'editHabit') {
      onNavigateModal('manageHabits');
      return;
    }
    if (modal === 'editMedPlan') {
      onNavigateModal('manageMeds');
      return;
    }
    if (modal === 'createSharedGoal') {
      onNavigateModal('sharedGoals');
      return;
    }
    onClose();
  };

  const hasSaveBtn =
    modal === 'waterGoal' ||
    modal === 'sleepGoal' ||
    modal === 'activityGoal' ||
    modal === 'dietGoal' ||
    modal === 'editBody' ||
    modal === 'editHabit' ||
    modal === 'editMedPlan' ||
    modal === 'recordMedStatus' ||
    modal === 'addCycleDate' ||
    modal === 'createSharedGoal';

  const handleSave = () => {
    if (modal === 'waterGoal') {
      const val = Math.max(500, Math.min(6000, parseInt(waterGoalStr.replace(/[^0-9]/g, ''), 10) || maxWater));
      updateMaxWater?.(val);
      haptic.success();
      onClose();
      return;
    }
    if (modal === 'sleepGoal') {
      const val = Math.max(4, Math.min(14, parseFloat(sleepGoalStr) || 8));
      updateV2((prev) => ({ ...prev, sleepGoalHours: Number(val.toFixed(1)) }));
      haptic.success();
      onClose();
      return;
    }
    if (modal === 'activityGoal') {
      const steps = Math.max(1000, Math.min(50000, parseInt(stepGoalStr, 10) || v2.stepGoal));
      const dist = Math.max(0.5, Math.min(50, parseFloat(distGoalStr) || v2.distanceGoalKm));
      const mins = Math.max(10, Math.min(360, parseInt(minGoalStr, 10) || v2.activeMinutesGoal));
      updateV2((prev) => ({
        ...prev,
        stepGoal: steps,
        distanceGoalKm: Number(dist.toFixed(1)),
        activeMinutesGoal: mins,
      }));
      haptic.success();
      onClose();
      return;
    }
    if (modal === 'dietGoal') {
      updateV2((prev) => ({
        ...prev,
        dietMealsEnabled: mealsEnabled,
        dietNutritionGoals: nutrition,
      }));
      haptic.success();
      onClose();
      return;
    }
    if (modal === 'editBody') {
      const h = heightStr.trim();
      const w = weightStr.trim();
      updateV2((prev) => ({
        ...prev,
        heightCm: h,
        weightKg: w,
        bodyLogs:
          w && w !== prev.weightKg
            ? [
                { id: `b_${Date.now()}`, label: '体重', time: formatNowClock(), valueText: `${w} kg` },
                ...prev.bodyLogs.slice(0, 29),
              ]
            : prev.bodyLogs,
      }));
      haptic.success();
      onClose();
      return;
    }
    if (modal === 'editHabit' && selectedHabit) {
      const title = habitTitle.trim();
      if (!title) {
        Alert.alert('请输入习惯名称');
        return;
      }
      const cnt = Math.max(1, parseInt(habitTargetCount, 10) || 1);
      updateV2((prev) => ({
        ...prev,
        habits: prev.habits.map((h) =>
          h.id === selectedHabit.id
            ? {
                ...h,
                title,
                frequency: habitFreq,
                targetCount: cnt,
                reminderEnabled: habitReminderOn,
                reminderTime: habitReminderTime.trim() || '20:00',
              }
            : h,
        ),
      }));
      haptic.success();
      onNavigateModal('manageHabits');
      return;
    }
    if (modal === 'editMedPlan' && selectedMedPlan) {
      const name = medName.trim();
      if (!name) {
        Alert.alert('请输入用药名称');
        return;
      }
      updateV2((prev) => ({
        ...prev,
        medsEnabled: true,
        medPlans: prev.medPlans.map((m) =>
          m.id === selectedMedPlan.id ? { ...m, name, time: medTime.trim() || '08:00' } : m,
        ),
      }));
      haptic.success();
      onNavigateModal('manageMeds');
      return;
    }
    if (modal === 'recordMedStatus' && selectedMedPlan) {
      const isTaken = medRecordStatus === 'taken';
      const noteText = medRecordNote.trim();
      updateV2((prev) => ({
        ...prev,
        medsEnabled: true,
        medPlans: prev.medPlans.map((m) =>
          m.id === selectedMedPlan.id
            ? { ...m, taken: isTaken, status: medRecordStatus, note: noteText }
            : m,
        ),
        medLogs: [
          {
            id: `ml_${Date.now()}`,
            label: `${selectedMedPlan.name}${noteText ? ` · ${noteText}` : ''}`,
            time: `${medRecordDate} ${medRecordTime}`.trim() || formatNowClock(),
            valueText: isTaken ? '已服用' : '已跳过',
          },
          ...prev.medLogs.slice(0, 29),
        ],
      }));
      haptic.success();
      onClose();
      return;
    }
    if (modal === 'addCycleDate') {
      const dateLbl = cycleDateStr.trim() || '今天';
      const nowDay = new Date().getDate();
      const dayMatch = dateLbl.match(/(\d+)\s*日/);
      const dayNum = dayMatch?.[1] ? Math.max(1, Math.min(31, parseInt(dayMatch[1], 10))) : nowDay;
      const isStart = cycleType === 'start';
      const valueText = isStart
        ? `经期开始 · ${cycleFlow}`
        : `经期结束${cycleNote.trim() ? ` · ${cycleNote.trim()}` : ''}`;
      updateV2((prev) => {
        const days = prev.cycleDaysInMonth.includes(dayNum)
          ? prev.cycleDaysInMonth
          : [...prev.cycleDaysInMonth, dayNum].sort((a, b) => a - b);
        return {
          ...prev,
          cycleEnabled: true,
          cycleStartLabel: isStart ? dateLbl : prev.cycleStartLabel === '未记录' ? dateLbl : prev.cycleStartLabel,
          cycleDaysLogged: Math.max(prev.cycleDaysLogged, days.length),
          cycleDaysInMonth: days,
          cycleStatus: isStart ? '经期中' : '已结束',
          cycleLogs: [
            {
              id: `cy_${Date.now()}`,
              label: `${dateLbl} ${isStart ? '经期开始' : '经期结束'}`,
              time: formatNowClock(),
              valueText: cycleNote.trim() ? `${valueText} (${cycleNote.trim()})` : valueText,
            },
            ...prev.cycleLogs.slice(0, 29),
          ],
        };
      });
      haptic.success();
      onClose();
      return;
    }
    if (modal === 'createSharedGoal') {
      const title = sgTitle.trim() || `每日${sgType}`;
      const targetText = sgMyTarget.trim() || '按计划完成';
      const entry: SharedGoalItem = {
        id: `sg_${Date.now()}`,
        title,
        type: sgType,
        myTargetText: targetText,
        partnerTargetText: '由对方确认',
        sharedReminder: sgSharedReminder,
        status: 'pending',
        myPct: sgType === '饮水' ? waterPercent : 0,
        partnerPct: 0,
      };
      updateV2((prev) => ({
        ...prev,
        sharedGoals: [entry, ...prev.sharedGoals],
      }));
      haptic.success();
      Alert.alert('已发送共同目标邀请', `「${title}」已保存，对方同意后开始共同记录。`);
      onNavigateModal('sharedGoals');
    }
  };

  const titleMeta: Record<Exclude<HealthModalKind, null>, { title: string; subtitle: string }> = {
    waterGoal: { title: '饮水目标设置', subtitle: '设置每日饮水目标' },
    sleepGoal: { title: '睡眠目标设置', subtitle: '设置每日计划睡眠时长' },
    activityGoal: { title: '活动目标设置', subtitle: '设置个人每日活动目标' },
    dietGoal: { title: '饮食目标设置', subtitle: '设置每日饮食记录目标' },
    editBody: { title: '编辑身体数据', subtitle: '身高与体重用于计算 BMI' },
    manageHabits: { title: '管理习惯', subtitle: '调整习惯顺序、目标与启用状态' },
    editHabit: { title: '编辑习惯', subtitle: '修改现有习惯的目标和提醒' },
    manageMeds: { title: '管理用药计划', subtitle: '查看与调整已设置的用药计划' },
    editMedPlan: { title: '编辑用药计划', subtitle: '修改药品名称、计划时间或状态' },
    recordMedStatus: { title: '记录用药状态', subtitle: '记录本次计划的实际执行情况' },
    addCycleDate: { title: '添加经期记录', subtitle: '记录实际发生的经期日期' },
    sharedGoals: { title: '共同目标', subtitle: '与搭子共同记录目标进度' },
    createSharedGoal: { title: '创建共同目标', subtitle: '邀请搭子一起完成健康目标' },
  };

  const liveBmi = (() => {
    const w = parseFloat(weightStr);
    const h = parseFloat(heightStr);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return '--';
    return (w / ((h / 100) * (h / 100))).toFixed(1);
  })();

  const activeMeds = v2.medPlans.filter((m) => m.enabled !== false);
  const disabledMeds = v2.medPlans.filter((m) => m.enabled === false);

  return (
    <Modal
      visible
      transparent={false}
      animationType="slide"
      statusBarTranslucent
      navigationBarTranslucent
      supportedOrientations={['portrait', 'portrait-upside-down', 'landscape', 'landscape-left', 'landscape-right']}
      onRequestClose={handleBack}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={[styles.page, { backgroundColor: palette.pageBg }]}
      >
        {/* 顶部悬浮导航栏：左侧返回圆钮 + 右侧保存胶囊 */}
        <View style={[styles.topBar, { paddingTop: Math.max(insets.top + 8, 16) }]}>
          <Pressable
            onPress={handleBack}
            accessibilityRole="button"
            accessibilityLabel={isSubView ? '返回上一级' : '关闭'}
            style={({ pressed }) => [pressed && styles.pressed]}
          >
            <GlassSurface dark={dark} radius={22} style={styles.backBtn}>
              <SemanticIcon name="chevronBack" size={20} color={palette.primaryText} />
            </GlassSurface>
          </Pressable>

          {hasSaveBtn ? (
            <Pressable
              onPress={handleSave}
              accessibilityRole="button"
              accessibilityLabel="保存"
              style={({ pressed }) => [pressed && styles.pressed]}
            >
              <GlassSurface dark={dark} radius={22} style={styles.savePill}>
                <Text style={[styles.saveText, font('600'), { color: palette.accent }]}>保存</Text>
              </GlassSurface>
            </Pressable>
          ) : (
            <View style={styles.topSpacer} />
          )}
        </View>

        <ScrollView
          contentContainerStyle={[
            styles.scrollContent,
            { paddingBottom: Math.max(insets.bottom + 36, 48) },
          ]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <Text style={[healthType.pageTitle, font('700'), { color: palette.primaryText }]}>
            {titleMeta[modal].title}
          </Text>
          <Text style={[healthType.caption, font('400'), styles.subtitle, { color: palette.secondaryText }]}>
            {titleMeta[modal].subtitle}
          </Text>

          {/* 1. 饮水目标设置 (Figma 196:756) */}
          {modal === 'waterGoal' && (
            <>
              <Text style={[styles.sectionLabel, font('600'), { color: palette.secondaryText }]}>每日目标</Text>
              <View style={[styles.card, { backgroundColor: palette.cardBg }]}>
                <View style={styles.inputUnitRow}>
                  <TextInput
                    style={[styles.bigNumberInput, font('700'), { color: palette.primaryText }]}
                    keyboardType="number-pad"
                    value={waterGoalStr}
                    onChangeText={setWaterGoalStr}
                    placeholder="2000"
                    placeholderTextColor={palette.mutedText}
                  />
                  <Text style={[styles.unitText, font('500'), { color: palette.secondaryText }]}>mL</Text>
                </View>
              </View>

              <Text style={[styles.sectionLabel, font('600'), { color: palette.secondaryText }]}>快捷选择</Text>
              <View style={styles.presetGrid}>
                {WATER_PRESETS.map((ml) => {
                  const active = parseInt(waterGoalStr, 10) === ml;
                  return (
                    <Pressable
                      key={ml}
                      onPress={() => {
                        haptic.selection();
                        setWaterGoalStr(String(ml));
                      }}
                      style={[
                        styles.presetChip,
                        {
                          backgroundColor: active ? palette.waterSoft : palette.cardBg,
                          borderColor: active ? palette.water : palette.separator,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.presetChipText,
                          font(active ? '600' : '500'),
                          { color: active ? palette.water : palette.primaryText },
                        ]}
                      >
                        {ml.toLocaleString()} mL
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              <Text style={[styles.footerNote, font('400'), { color: palette.secondaryText }]}>
                目标用于记录完成进度。根据个人需求自行调整。
              </Text>
            </>
          )}

          {/* 2. 睡眠目标设置 (Figma 196:1006) */}
          {modal === 'sleepGoal' && (
            <>
              <Text style={[styles.sectionLabel, font('600'), { color: palette.secondaryText }]}>睡眠目标</Text>
              <View style={[styles.card, { backgroundColor: palette.cardBg }]}>
                <View style={styles.inputUnitRow}>
                  <TextInput
                    style={[styles.bigNumberInput, font('700'), { color: palette.primaryText }]}
                    keyboardType="decimal-pad"
                    value={sleepGoalStr}
                    onChangeText={setSleepGoalStr}
                    placeholder="8"
                    placeholderTextColor={palette.mutedText}
                  />
                  <Text style={[styles.unitText, font('500'), { color: palette.secondaryText }]}>小时</Text>
                </View>
              </View>

              <Text style={[styles.sectionLabel, font('600'), { color: palette.secondaryText }]}>快捷选择</Text>
              <View style={styles.presetGrid}>
                {SLEEP_PRESETS.map((hr) => {
                  const active = parseFloat(sleepGoalStr) === hr;
                  return (
                    <Pressable
                      key={hr}
                      onPress={() => {
                        haptic.selection();
                        setSleepGoalStr(String(hr));
                      }}
                      style={[
                        styles.presetChip,
                        {
                          backgroundColor: active ? palette.waterSoft : palette.cardBg,
                          borderColor: active ? palette.accent : palette.separator,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.presetChipText,
                          font(active ? '600' : '500'),
                          { color: active ? palette.accent : palette.primaryText },
                        ]}
                      >
                        {hr} 小时
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              <Text style={[styles.footerNote, font('400'), { color: palette.secondaryText }]}>
                目标用于记录个人睡眠进度。你可以随时修改目标。
              </Text>
            </>
          )}

          {/* 3. 活动目标设置 (Figma 196:1051) */}
          {modal === 'activityGoal' && (
            <>
              <Text style={[styles.sectionLabel, font('600'), { color: palette.secondaryText }]}>每日目标</Text>
              <View style={[styles.card, { backgroundColor: palette.cardBg }]}>
                <View style={[styles.kvInputRow, { borderBottomColor: palette.separator }]}>
                  <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>步数</Text>
                  <View style={styles.inlineRight}>
                    <TextInput
                      style={[styles.inlineInput, font('500'), { color: palette.primaryText }]}
                      keyboardType="number-pad"
                      value={stepGoalStr}
                      onChangeText={setStepGoalStr}
                      placeholder="10000"
                      placeholderTextColor={palette.mutedText}
                    />
                    <Text style={[styles.inlineUnit, font('400'), { color: palette.secondaryText }]}>步</Text>
                  </View>
                </View>
                <View style={[styles.kvInputRow, { borderBottomColor: palette.separator }]}>
                  <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>步行距离</Text>
                  <View style={styles.inlineRight}>
                    <TextInput
                      style={[styles.inlineInput, font('500'), { color: palette.primaryText }]}
                      keyboardType="decimal-pad"
                      value={distGoalStr}
                      onChangeText={setDistGoalStr}
                      placeholder="5.0"
                      placeholderTextColor={palette.mutedText}
                    />
                    <Text style={[styles.inlineUnit, font('400'), { color: palette.secondaryText }]}>km</Text>
                  </View>
                </View>
                <View style={styles.kvInputRowLast}>
                  <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>运动时长</Text>
                  <View style={styles.inlineRight}>
                    <TextInput
                      style={[styles.inlineInput, font('500'), { color: palette.primaryText }]}
                      keyboardType="number-pad"
                      value={minGoalStr}
                      onChangeText={setMinGoalStr}
                      placeholder="50"
                      placeholderTextColor={palette.mutedText}
                    />
                    <Text style={[styles.inlineUnit, font('400'), { color: palette.secondaryText }]}>分钟</Text>
                  </View>
                </View>
              </View>
              <Text style={[styles.footerNote, font('400'), { color: palette.secondaryText }]}>
                目标用于个人活动进度统计。可根据实际情况调整。
              </Text>
            </>
          )}

          {/* 4. 饮食目标设置 (Figma 196:1135) */}
          {modal === 'dietGoal' && (
            <>
              <Text style={[styles.sectionLabel, font('600'), { color: palette.secondaryText }]}>每日餐次</Text>
              <View style={[styles.card, { backgroundColor: palette.cardBg }]}>
                {(['早餐', '午餐', '晚餐'] as const).map((meal, idx) => (
                  <View
                    key={meal}
                    style={[
                      idx < 2 ? styles.kvInputRow : styles.kvInputRowLast,
                      { borderBottomColor: palette.separator },
                    ]}
                  >
                    <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>{meal}</Text>
                    <FigmaSwitch
                      value={Boolean(mealsEnabled[meal])}
                      onValueChange={(next) => {
                        haptic.selection();
                        setMealsEnabled((prev) => ({ ...prev, [meal]: next }));
                      }}
                      accessibilityLabel={`${meal}启用开关`}
                    />
                  </View>
                ))}
              </View>

              <Text style={[styles.sectionLabel, font('600'), { color: palette.secondaryText }]}>
                营养目标（选填）
              </Text>
              <View style={[styles.card, { backgroundColor: palette.cardBg }]}>
                {(
                  [
                    { key: 'calories', label: '热量', placeholder: '例如 2000 kcal' },
                    { key: 'protein', label: '蛋白质', placeholder: '例如 80 g' },
                    { key: 'carbs', label: '碳水化合物', placeholder: '例如 250 g' },
                    { key: 'fat', label: '脂肪', placeholder: '例如 60 g' },
                  ] as const
                ).map((item, idx) => (
                  <View
                    key={item.key}
                    style={[
                      idx < 3 ? styles.kvInputRow : styles.kvInputRowLast,
                      { borderBottomColor: palette.separator },
                    ]}
                  >
                    <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>
                      {item.label}
                    </Text>
                    <TextInput
                      style={[styles.inlineInputWide, font('400'), { color: palette.primaryText }]}
                      value={nutrition[item.key]}
                      onChangeText={(txt) => setNutrition((prev) => ({ ...prev, [item.key]: txt }))}
                      placeholder="未设置"
                      placeholderTextColor={palette.mutedText}
                    />
                  </View>
                ))}
              </View>
            </>
          )}

          {/* 5. 编辑身体数据 (Figma 196:1094) */}
          {modal === 'editBody' && (
            <>
              <Text style={[styles.sectionLabel, font('600'), { color: palette.secondaryText }]}>身体数据</Text>
              <View style={[styles.card, { backgroundColor: palette.cardBg }]}>
                <View style={[styles.kvInputRow, { borderBottomColor: palette.separator }]}>
                  <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>身高</Text>
                  <View style={styles.inlineRight}>
                    <TextInput
                      style={[styles.inlineInput, font('500'), { color: palette.primaryText }]}
                      keyboardType="decimal-pad"
                      value={heightStr}
                      onChangeText={setHeightStr}
                      placeholder="175"
                      placeholderTextColor={palette.mutedText}
                    />
                    <Text style={[styles.inlineUnit, font('400'), { color: palette.secondaryText }]}>cm</Text>
                  </View>
                </View>
                <View style={[styles.kvInputRow, { borderBottomColor: palette.separator }]}>
                  <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>体重</Text>
                  <View style={styles.inlineRight}>
                    <TextInput
                      style={[styles.inlineInput, font('500'), { color: palette.primaryText }]}
                      keyboardType="decimal-pad"
                      value={weightStr}
                      onChangeText={setWeightStr}
                      placeholder="62.0"
                      placeholderTextColor={palette.mutedText}
                    />
                    <Text style={[styles.inlineUnit, font('400'), { color: palette.secondaryText }]}>kg</Text>
                  </View>
                </View>
                <View style={styles.kvInputRowLast}>
                  <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>BMI</Text>
                  <Text style={[styles.kvValue, font('600'), { color: palette.accent }]}>{liveBmi}</Text>
                </View>
              </View>
              <Text style={[styles.footerNote, font('400'), { color: palette.secondaryText }]}>
                BMI 根据身高和体重计算，不作为医疗诊断。
              </Text>
            </>
          )}

          {/* 6. 管理习惯 (Figma 202:984) */}
          {modal === 'manageHabits' && (
            <>
              <Text style={[styles.sectionLabel, font('600'), { color: palette.secondaryText }]}>我的习惯</Text>
              <View style={[styles.card, { backgroundColor: palette.cardBg }]}>
                {v2.habits.map((h, idx) => (
                  <Pressable
                    key={h.id}
                    onPress={() => {
                      haptic.light();
                      onSelectHabit?.(h);
                      onNavigateModal('editHabit');
                    }}
                    style={({ pressed }) => [
                      idx < v2.habits.length - 1 ? styles.kvInputRow : styles.kvInputRowLast,
                      { borderBottomColor: palette.separator },
                      pressed && styles.pressed,
                    ]}
                  >
                    <View style={styles.rowTextCol}>
                      <Text style={[styles.kvLabel, font('500'), { color: palette.primaryText }]}>
                        {h.title}
                      </Text>
                      <Text style={[healthType.micro, font('400'), { color: palette.secondaryText }]}>
                        {h.frequency || '每天'} · 目标 {h.targetCount ?? 1} 次
                      </Text>
                    </View>
                    <View style={styles.inlineRight}>
                      <Text
                        style={[
                          styles.statusTag,
                          font('500'),
                          { color: h.enabled !== false ? palette.accent : palette.mutedText },
                        ]}
                      >
                        {h.enabled !== false ? '已启用' : '已停用'}
                      </Text>
                      <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
                    </View>
                  </Pressable>
                ))}
              </View>

              <Pressable
                onPress={() => {
                  haptic.light();
                  onClose();
                  onOpenAddHabit?.();
                }}
                style={({ pressed }) => [
                  styles.primaryBtn,
                  { backgroundColor: palette.accent },
                  pressed && styles.pressed,
                ]}
              >
                <Text style={[styles.primaryBtnText, font('600')]}>添加习惯</Text>
              </Pressable>
              <Text style={[styles.footerNote, font('400'), { color: palette.secondaryText }]}>
                点击习惯进入编辑，可停用或删除。
              </Text>
            </>
          )}

          {/* 7. 编辑习惯 (Figma 202:1028) */}
          {modal === 'editHabit' && selectedHabit && (
            <>
              <Text style={[styles.sectionLabel, font('600'), { color: palette.secondaryText }]}>习惯信息</Text>
              <View style={[styles.card, { backgroundColor: palette.cardBg }]}>
                <View style={[styles.kvInputRow, { borderBottomColor: palette.separator }]}>
                  <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>习惯名称</Text>
                  <TextInput
                    style={[styles.inlineInputWide, font('500'), { color: palette.primaryText }]}
                    value={habitTitle}
                    onChangeText={setHabitTitle}
                    placeholder="输入习惯名称"
                    placeholderTextColor={palette.mutedText}
                  />
                </View>
                <View style={[styles.kvInputRow, { borderBottomColor: palette.separator }]}>
                  <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>频率</Text>
                  <View style={styles.chipRow}>
                    {HABIT_FREQ_OPTIONS.map((f) => {
                      const active = habitFreq === f;
                      return (
                        <Pressable
                          key={f}
                          onPress={() => {
                            haptic.selection();
                            setHabitFreq(f);
                          }}
                          style={[
                            styles.miniChip,
                            {
                              backgroundColor: active ? palette.waterSoft : palette.pageBg,
                              borderColor: active ? palette.accent : palette.separator,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.miniChipText,
                              font(active ? '600' : '400'),
                              { color: active ? palette.accent : palette.primaryText },
                            ]}
                          >
                            {f}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
                <View style={styles.kvInputRowLast}>
                  <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>目标次数</Text>
                  <View style={styles.inlineRight}>
                    <TextInput
                      style={[styles.inlineInput, font('500'), { color: palette.primaryText }]}
                      keyboardType="number-pad"
                      value={habitTargetCount}
                      onChangeText={setHabitTargetCount}
                    />
                    <Text style={[styles.inlineUnit, font('400'), { color: palette.secondaryText }]}>次</Text>
                  </View>
                </View>
              </View>

              <Text style={[styles.sectionLabel, font('600'), { color: palette.secondaryText }]}>提醒</Text>
              <View style={[styles.card, { backgroundColor: palette.cardBg }]}>
                <View style={[styles.kvInputRow, { borderBottomColor: palette.separator }]}>
                  <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>提醒</Text>
                  <FigmaSwitch
                    value={habitReminderOn}
                    onValueChange={(v) => {
                      haptic.selection();
                      setHabitReminderOn(v);
                    }}
                    accessibilityLabel="习惯提醒开关"
                  />
                </View>
                <View style={styles.kvInputRowLast}>
                  <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>提醒时间</Text>
                  <TextInput
                    style={[styles.inlineInput, font('500'), { color: palette.primaryText }]}
                    value={habitReminderTime}
                    onChangeText={setHabitReminderTime}
                    placeholder="20:00"
                    placeholderTextColor={palette.mutedText}
                  />
                </View>
              </View>

              <View style={[styles.card, styles.dangerCard, { backgroundColor: palette.cardBg }]}>
                <TouchableOpacity
                  activeOpacity={Platform.OS === 'android' ? 1 : 0.65}
                  style={[styles.actionRow, { borderBottomColor: palette.separator }]}
                  onPress={() => {
                    haptic.selection();
                    const nextEnabled = selectedHabit.enabled === false;
                    updateV2((prev) => ({
                      ...prev,
                      habits: prev.habits.map((h) =>
                        h.id === selectedHabit.id ? { ...h, enabled: nextEnabled } : h,
                      ),
                    }));
                    onNavigateModal('manageHabits');
                  }}
                >
                  <Text style={[styles.actionRowText, font('500'), { color: palette.primaryText }]}>
                    {selectedHabit.enabled === false ? '重新启用习惯' : '停用习惯'}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  activeOpacity={Platform.OS === 'android' ? 1 : 0.65}
                  style={styles.actionRowLast}
                  onPress={() => {
                    Alert.alert('删除习惯', `确定删除「${selectedHabit.title}」吗？`, [
                      { text: '取消', style: 'cancel' },
                      {
                        text: '删除',
                        style: 'destructive',
                        onPress: () => {
                          haptic.warning();
                          updateV2((prev) => ({
                            ...prev,
                            habits: prev.habits.filter((h) => h.id !== selectedHabit.id),
                          }));
                          onNavigateModal('manageHabits');
                        },
                      },
                    ]);
                  }}
                >
                  <Text style={[styles.actionRowText, font('500'), { color: '#ff3b30' }]}>删除习惯</Text>
                </TouchableOpacity>
              </View>
            </>
          )}

          {/* 8. 管理用药计划 (Figma 202:1129) */}
          {modal === 'manageMeds' && (
            <>
              <Text style={[styles.sectionLabel, font('600'), { color: palette.secondaryText }]}>当前计划</Text>
              <View style={[styles.card, { backgroundColor: palette.cardBg }]}>
                {activeMeds.length === 0 ? (
                  <View style={styles.emptyBox}>
                    <Text style={[healthType.caption, font('400'), { color: palette.secondaryText }]}>
                      暂无进行中的用药计划
                    </Text>
                  </View>
                ) : (
                  activeMeds.map((m, idx) => (
                    <View
                      key={m.id}
                      style={[
                        idx < activeMeds.length - 1 ? styles.kvInputRow : styles.kvInputRowLast,
                        { borderBottomColor: palette.separator },
                      ]}
                    >
                      <View style={styles.rowTextCol}>
                        <Text style={[styles.kvLabel, font('500'), { color: palette.primaryText }]}>
                          {m.name}
                        </Text>
                        <Text style={[healthType.micro, font('400'), { color: palette.secondaryText }]}>
                          每天 {m.time}
                        </Text>
                      </View>
                      <Pressable
                        onPress={() => {
                          haptic.light();
                          onSelectMedPlan?.(m);
                          onNavigateModal('editMedPlan');
                        }}
                        style={({ pressed }) => [styles.inlineLinkBtn, pressed && styles.pressed]}
                      >
                        <Text style={[styles.inlineLinkText, font('500'), { color: palette.accent }]}>编辑</Text>
                      </Pressable>
                    </View>
                  ))
                )}
              </View>

              <Pressable
                onPress={() => {
                  haptic.light();
                  onClose();
                  onOpenAddMed?.();
                }}
                style={({ pressed }) => [
                  styles.primaryBtn,
                  { backgroundColor: palette.accent },
                  pressed && styles.pressed,
                ]}
              >
                <Text style={[styles.primaryBtnText, font('600')]}>添加用药计划</Text>
              </Pressable>

              <Text style={[styles.sectionLabel, font('600'), { color: palette.secondaryText }]}>已停用计划</Text>
              <View style={[styles.card, { backgroundColor: palette.cardBg }]}>
                {disabledMeds.length === 0 ? (
                  <View style={styles.emptyBox}>
                    <Text style={[healthType.caption, font('400'), { color: palette.secondaryText }]}>
                      暂无已停用计划
                    </Text>
                  </View>
                ) : (
                  disabledMeds.map((m, idx) => (
                    <View
                      key={m.id}
                      style={[
                        idx < disabledMeds.length - 1 ? styles.kvInputRow : styles.kvInputRowLast,
                        { borderBottomColor: palette.separator },
                      ]}
                    >
                      <View style={styles.rowTextCol}>
                        <Text style={[styles.kvLabel, font('400'), { color: palette.secondaryText }]}>
                          {m.name}
                        </Text>
                        <Text style={[healthType.micro, font('400'), { color: palette.mutedText }]}>
                          每天 {m.time} · 已停用
                        </Text>
                      </View>
                      <Pressable
                        onPress={() => {
                          haptic.light();
                          onSelectMedPlan?.(m);
                          onNavigateModal('editMedPlan');
                        }}
                        style={({ pressed }) => [styles.inlineLinkBtn, pressed && styles.pressed]}
                      >
                        <Text style={[styles.inlineLinkText, font('500'), { color: palette.accent }]}>编辑</Text>
                      </Pressable>
                    </View>
                  ))
                )}
              </View>
            </>
          )}

          {/* 8b. 编辑用药计划 */}
          {modal === 'editMedPlan' && selectedMedPlan && (
            <>
              <Text style={[styles.sectionLabel, font('600'), { color: palette.secondaryText }]}>计划信息</Text>
              <View style={[styles.card, { backgroundColor: palette.cardBg }]}>
                <View style={[styles.kvInputRow, { borderBottomColor: palette.separator }]}>
                  <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>药品名称</Text>
                  <TextInput
                    style={[styles.inlineInputWide, font('500'), { color: palette.primaryText }]}
                    value={medName}
                    onChangeText={setMedName}
                    placeholder="例如 维生素 D"
                    placeholderTextColor={palette.mutedText}
                  />
                </View>
                <View style={styles.kvInputRowLast}>
                  <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>计划时间</Text>
                  <TextInput
                    style={[styles.inlineInput, font('500'), { color: palette.primaryText }]}
                    value={medTime}
                    onChangeText={setMedTime}
                    placeholder="08:00"
                    placeholderTextColor={palette.mutedText}
                  />
                </View>
              </View>

              <View style={[styles.card, styles.dangerCard, { backgroundColor: palette.cardBg }]}>
                <TouchableOpacity
                  activeOpacity={Platform.OS === 'android' ? 1 : 0.65}
                  style={[styles.actionRow, { borderBottomColor: palette.separator }]}
                  onPress={() => {
                    haptic.selection();
                    const nextEnabled = selectedMedPlan.enabled === false;
                    updateV2((prev) => ({
                      ...prev,
                      medPlans: prev.medPlans.map((m) =>
                        m.id === selectedMedPlan.id ? { ...m, enabled: nextEnabled } : m,
                      ),
                    }));
                    onNavigateModal('manageMeds');
                  }}
                >
                  <Text style={[styles.actionRowText, font('500'), { color: palette.primaryText }]}>
                    {selectedMedPlan.enabled === false ? '重新启用计划' : '停用计划'}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  activeOpacity={Platform.OS === 'android' ? 1 : 0.65}
                  style={styles.actionRowLast}
                  onPress={() => {
                    Alert.alert('删除用药计划', `确定删除「${selectedMedPlan.name}」吗？`, [
                      { text: '取消', style: 'cancel' },
                      {
                        text: '删除',
                        style: 'destructive',
                        onPress: () => {
                          haptic.warning();
                          updateV2((prev) => ({
                            ...prev,
                            medPlans: prev.medPlans.filter((m) => m.id !== selectedMedPlan.id),
                          }));
                          onNavigateModal('manageMeds');
                        },
                      },
                    ]);
                  }}
                >
                  <Text style={[styles.actionRowText, font('500'), { color: '#ff3b30' }]}>删除计划</Text>
                </TouchableOpacity>
              </View>
            </>
          )}

          {/* 9. 记录用药状态 (Figma 202:1168) */}
          {modal === 'recordMedStatus' && selectedMedPlan && (
            <>
              <Text style={[styles.sectionLabel, font('600'), { color: palette.secondaryText }]}>计划信息</Text>
              <View style={[styles.card, { backgroundColor: palette.cardBg }]}>
                <View style={[styles.kvInputRow, { borderBottomColor: palette.separator }]}>
                  <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>计划</Text>
                  <Text style={[styles.kvValue, font('500'), { color: palette.primaryText }]}>
                    {selectedMedPlan.name}
                  </Text>
                </View>
                <View style={styles.kvInputRowLast}>
                  <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>计划时间</Text>
                  <Text style={[styles.kvValue, font('400'), { color: palette.secondaryText }]}>
                    {selectedMedPlan.time}
                  </Text>
                </View>
              </View>

              <Text style={[styles.sectionLabel, font('600'), { color: palette.secondaryText }]}>服用状态</Text>
              <View style={styles.segmentPair}>
                {(
                  [
                    { key: 'taken', label: '已服用' },
                    { key: 'skipped', label: '已跳过' },
                  ] as const
                ).map((opt) => {
                  const active = medRecordStatus === opt.key;
                  return (
                    <Pressable
                      key={opt.key}
                      onPress={() => {
                        haptic.selection();
                        setMedRecordStatus(opt.key);
                      }}
                      style={[
                        styles.segmentBtn,
                        {
                          backgroundColor: active ? palette.waterSoft : palette.cardBg,
                          borderColor: active ? palette.accent : palette.separator,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.segmentBtnText,
                          font(active ? '600' : '500'),
                          { color: active ? palette.accent : palette.primaryText },
                        ]}
                      >
                        {opt.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <Text style={[styles.sectionLabel, font('600'), { color: palette.secondaryText }]}>实际记录时间</Text>
              <View style={[styles.card, { backgroundColor: palette.cardBg }]}>
                <View style={[styles.kvInputRow, { borderBottomColor: palette.separator }]}>
                  <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>日期</Text>
                  <TextInput
                    style={[styles.inlineInputWide, font('400'), { color: palette.primaryText }]}
                    value={medRecordDate}
                    onChangeText={setMedRecordDate}
                    placeholder="12月5日"
                    placeholderTextColor={palette.mutedText}
                  />
                </View>
                <View style={styles.kvInputRowLast}>
                  <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>时间</Text>
                  <TextInput
                    style={[styles.inlineInput, font('400'), { color: palette.primaryText }]}
                    value={medRecordTime}
                    onChangeText={setMedRecordTime}
                    placeholder="20:00"
                    placeholderTextColor={palette.mutedText}
                  />
                </View>
              </View>

              <Text style={[styles.sectionLabel, font('600'), { color: palette.secondaryText }]}>备注（选填）</Text>
              <View style={[styles.card, { backgroundColor: palette.cardBg }]}>
                <TextInput
                  style={[styles.noteInput, font('400'), { color: palette.primaryText }]}
                  value={medRecordNote}
                  onChangeText={setMedRecordNote}
                  placeholder="添加备注"
                  placeholderTextColor={palette.mutedText}
                />
              </View>
            </>
          )}

          {/* 10. 添加经期记录 (Figma 202:1219) */}
          {modal === 'addCycleDate' && (
            <>
              <Text style={[styles.sectionLabel, font('600'), { color: palette.secondaryText }]}>记录类型</Text>
              <View style={styles.segmentPair}>
                {(
                  [
                    { key: 'start', label: '经期开始' },
                    { key: 'end', label: '经期结束' },
                  ] as const
                ).map((opt) => {
                  const active = cycleType === opt.key;
                  return (
                    <Pressable
                      key={opt.key}
                      onPress={() => {
                        haptic.selection();
                        setCycleType(opt.key);
                      }}
                      style={[
                        styles.segmentBtn,
                        {
                          backgroundColor: active ? 'rgba(255,45,85,0.14)' : palette.cardBg,
                          borderColor: active ? '#ff2d55' : palette.separator,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.segmentBtnText,
                          font(active ? '600' : '500'),
                          { color: active ? '#ff2d55' : palette.primaryText },
                        ]}
                      >
                        {opt.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <Text style={[styles.sectionLabel, font('600'), { color: palette.secondaryText }]}>日期</Text>
              <View style={[styles.card, { backgroundColor: palette.cardBg }]}>
                <View style={styles.kvInputRowLast}>
                  <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>记录日期</Text>
                  <TextInput
                    style={[styles.inlineInputWide, font('500'), { color: palette.primaryText }]}
                    value={cycleDateStr}
                    onChangeText={setCycleDateStr}
                    placeholder="12月5日"
                    placeholderTextColor={palette.mutedText}
                  />
                </View>
              </View>

              <Text style={[styles.sectionLabel, font('600'), { color: palette.secondaryText }]}>经量（选填）</Text>
              <View style={styles.presetGrid}>
                {CYCLE_FLOW_OPTIONS.map((flow) => {
                  const active = cycleFlow === flow;
                  return (
                    <Pressable
                      key={flow}
                      onPress={() => {
                        haptic.selection();
                        setCycleFlow(flow);
                      }}
                      style={[
                        styles.presetChip,
                        {
                          backgroundColor: active ? 'rgba(255,45,85,0.14)' : palette.cardBg,
                          borderColor: active ? '#ff2d55' : palette.separator,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.presetChipText,
                          font(active ? '600' : '500'),
                          { color: active ? '#ff2d55' : palette.primaryText },
                        ]}
                      >
                        {flow}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <Text style={[styles.sectionLabel, font('600'), { color: palette.secondaryText }]}>备注（选填）</Text>
              <View style={[styles.card, { backgroundColor: palette.cardBg }]}>
                <TextInput
                  style={[styles.noteInput, font('400'), { color: palette.primaryText }]}
                  value={cycleNote}
                  onChangeText={setCycleNote}
                  placeholder="添加备注"
                  placeholderTextColor={palette.mutedText}
                />
              </View>
            </>
          )}

          {/* 11. 共同目标列表 (Figma 203:1328) */}
          {modal === 'sharedGoals' && (
            <>
              <Text style={[styles.sectionLabel, font('600'), { color: palette.secondaryText }]}>
                进行中的目标
              </Text>

              {/* 默认内置共同饮水目标 */}
              <View style={[styles.goalCard, { backgroundColor: palette.cardBg }]}>
                <View style={styles.goalHeader}>
                  <Text style={[styles.kvLabel, font('600'), { color: palette.primaryText }]}>
                    每日饮水目标
                  </Text>
                  <Text style={[styles.statusTag, font('500'), { color: palette.accent }]}>进行中</Text>
                </View>
                <View style={styles.barRow}>
                  <Text style={[styles.barLabel, font('400'), { color: palette.secondaryText }]}>我</Text>
                  <View style={[styles.barTrack, { backgroundColor: palette.trackBg }]}>
                    <View style={[styles.barFill, { width: `${waterPercent}%`, backgroundColor: palette.water }]} />
                  </View>
                  <Text style={[styles.barPct, font('500'), { color: palette.secondaryText }]}>{waterPercent}%</Text>
                </View>
                <View style={styles.barRow}>
                  <Text style={[styles.barLabel, font('400'), { color: palette.secondaryText }]}>搭子</Text>
                  <View style={[styles.barTrack, { backgroundColor: palette.trackBg }]}>
                    <View style={[styles.barFill, { width: `${partnerWaterPercent}%`, backgroundColor: palette.streak }]} />
                  </View>
                  <Text style={[styles.barPct, font('500'), { color: palette.secondaryText }]}>{partnerWaterPercent}%</Text>
                </View>
              </View>

              {/* 用户创建的共同目标 */}
              {v2.sharedGoals.map((goal) => (
                <View key={goal.id} style={[styles.goalCard, { backgroundColor: palette.cardBg }]}>
                  <View style={styles.goalHeader}>
                    <View>
                      <Text style={[styles.kvLabel, font('600'), { color: palette.primaryText }]}>
                        {goal.title}
                      </Text>
                      <Text style={[healthType.micro, font('400'), { color: palette.secondaryText }]}>
                        {goal.type} · 我的目标 {goal.myTargetText}
                      </Text>
                    </View>
                    <TouchableOpacity
                      activeOpacity={Platform.OS === 'android' ? 1 : 0.65}
                      onPress={() => {
                        Alert.alert('移除共同目标', `确定移除「${goal.title}」吗？`, [
                          { text: '取消', style: 'cancel' },
                          {
                            text: '移除',
                            style: 'destructive',
                            onPress: () => {
                              updateV2((prev) => ({
                                ...prev,
                                sharedGoals: prev.sharedGoals.filter((g) => g.id !== goal.id),
                              }));
                            },
                          },
                        ]);
                      }}
                    >
                      <Text style={[styles.statusTag, font('500'), { color: palette.secondaryText }]}>
                        {goal.status === 'pending' ? '等待同意' : '移除'}
                      </Text>
                    </TouchableOpacity>
                  </View>
                  <View style={styles.barRow}>
                    <Text style={[styles.barLabel, font('400'), { color: palette.secondaryText }]}>我</Text>
                    <View style={[styles.barTrack, { backgroundColor: palette.trackBg }]}>
                      <View style={[styles.barFill, { width: `${goal.myPct}%`, backgroundColor: palette.water }]} />
                    </View>
                    <Text style={[styles.barPct, font('500'), { color: palette.secondaryText }]}>{goal.myPct}%</Text>
                  </View>
                  <View style={styles.barRow}>
                    <Text style={[styles.barLabel, font('400'), { color: palette.secondaryText }]}>搭子</Text>
                    <View style={[styles.barTrack, { backgroundColor: palette.trackBg }]}>
                      <View style={[styles.barFill, { width: `${goal.partnerPct}%`, backgroundColor: palette.streak }]} />
                    </View>
                    <Text style={[styles.barPct, font('500'), { color: palette.secondaryText }]}>{goal.partnerPct}%</Text>
                  </View>
                </View>
              ))}

              <Pressable
                onPress={() => {
                  haptic.light();
                  onNavigateModal('createSharedGoal');
                }}
                style={({ pressed }) => [
                  styles.primaryBtn,
                  { backgroundColor: palette.accent },
                  pressed && styles.pressed,
                ]}
              >
                <Text style={[styles.primaryBtnText, font('600')]}>创建共同目标</Text>
              </Pressable>

              <Text style={[styles.footerNote, font('400'), { color: palette.secondaryText }]}>
                共同目标需要双方同意后才会生效。
              </Text>
            </>
          )}

          {/* 12. 创建共同目标 (Figma 203:1368) */}
          {modal === 'createSharedGoal' && (
            <>
              <Text style={[styles.sectionLabel, font('600'), { color: palette.secondaryText }]}>目标信息</Text>
              <View style={[styles.card, { backgroundColor: palette.cardBg }]}>
                <View style={[styles.kvInputRow, { borderBottomColor: palette.separator }]}>
                  <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>目标名称</Text>
                  <TextInput
                    style={[styles.inlineInputWide, font('500'), { color: palette.primaryText }]}
                    value={sgTitle}
                    onChangeText={setSgTitle}
                    placeholder="每日饮水"
                    placeholderTextColor={palette.mutedText}
                  />
                </View>
                <View style={[styles.kvInputRow, { borderBottomColor: palette.separator }]}>
                  <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>目标类型</Text>
                  <View style={styles.chipRow}>
                    {SHARED_GOAL_TYPES.map((t) => {
                      const active = sgType === t;
                      return (
                        <Pressable
                          key={t}
                          onPress={() => {
                            haptic.selection();
                            setSgType(t);
                            if (t === '饮水') setSgMyTarget(`${maxWater.toLocaleString()} mL`);
                            else if (t === '活动') setSgMyTarget(`${v2.stepGoal.toLocaleString()} 步`);
                            else if (t === '睡眠') setSgMyTarget(`${v2.sleepGoalHours} 小时`);
                            else if (t === '饮食') setSgMyTarget('每日 3 餐');
                            else setSgMyTarget('每日 1 次');
                          }}
                          style={[
                            styles.miniChip,
                            {
                              backgroundColor: active ? palette.waterSoft : palette.pageBg,
                              borderColor: active ? palette.accent : palette.separator,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.miniChipText,
                              font(active ? '600' : '400'),
                              { color: active ? palette.accent : palette.primaryText },
                            ]}
                          >
                            {t}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
                <View style={[styles.kvInputRow, { borderBottomColor: palette.separator }]}>
                  <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>我的每日目标</Text>
                  <TextInput
                    style={[styles.inlineInputWide, font('500'), { color: palette.primaryText }]}
                    value={sgMyTarget}
                    onChangeText={setSgMyTarget}
                    placeholder="2,000 mL"
                    placeholderTextColor={palette.mutedText}
                  />
                </View>
                <View style={styles.kvInputRowLast}>
                  <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>搭子的目标</Text>
                  <Text style={[styles.kvValue, font('400'), { color: palette.secondaryText }]}>由对方确认</Text>
                </View>
              </View>

              <Text style={[styles.sectionLabel, font('600'), { color: palette.secondaryText }]}>邀请与提醒</Text>
              <View style={[styles.card, { backgroundColor: palette.cardBg }]}>
                <View style={[styles.kvInputRow, { borderBottomColor: palette.separator }]}>
                  <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>邀请对象</Text>
                  <Text style={[styles.kvValue, font('500'), { color: palette.primaryText }]}>{partnerName}</Text>
                </View>
                <View style={styles.kvInputRowLast}>
                  <Text style={[styles.kvLabel, font('400'), { color: palette.primaryText }]}>共同提醒</Text>
                  <FigmaSwitch
                    value={sgSharedReminder}
                    onValueChange={(v) => {
                      haptic.selection();
                      setSgSharedReminder(v);
                    }}
                    accessibilityLabel="共同提醒开关"
                  />
                </View>
              </View>

              <Text style={[styles.footerNote, font('400'), { color: palette.secondaryText }]}>
                保存后发送邀请，对方同意后开始记录。
              </Text>
            </>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingBottom: 10,
  },
  backBtn: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  savePill: {
    height: 44,
    paddingHorizontal: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveText: { fontSize: 16 },
  topSpacer: { width: 44, height: 44 },
  scrollContent: {
    paddingHorizontal: 20,
    paddingTop: 4,
  },
  subtitle: { marginTop: 4, marginBottom: 18 },
  sectionLabel: {
    fontSize: 13,
    lineHeight: 18,
    marginTop: 14,
    marginBottom: 8,
    paddingLeft: 4,
  },
  card: {
    borderRadius: 18,
    overflow: 'hidden',
  },
  dangerCard: {
    marginTop: 18,
  },
  inputUnitRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'center',
    paddingVertical: 22,
    paddingHorizontal: 18,
    gap: 8,
  },
  bigNumberInput: {
    fontSize: 38,
    minWidth: 100,
    textAlign: 'center',
  },
  unitText: { fontSize: 18 },
  presetGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  presetChip: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 14,
    borderWidth: 1,
  },
  presetChipText: { fontSize: 15 },
  kvInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    minHeight: 52,
    borderBottomWidth: 1,
    gap: 12,
  },
  kvInputRowLast: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    minHeight: 52,
    gap: 12,
  },
  kvLabel: { fontSize: 16 },
  kvValue: { fontSize: 15 },
  inlineRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  inlineInput: {
    fontSize: 16,
    minWidth: 72,
    textAlign: 'right',
    paddingVertical: 2,
  },
  inlineInputWide: {
    fontSize: 15,
    flex: 1,
    textAlign: 'right',
    paddingVertical: 2,
  },
  inlineUnit: { fontSize: 14 },
  rowTextCol: { flex: 1, gap: 2 },
  statusTag: { fontSize: 14 },
  inlineLinkBtn: { paddingHorizontal: 8, paddingVertical: 4 },
  inlineLinkText: { fontSize: 15 },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: 6,
    flex: 1,
  },
  miniChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 10,
    borderWidth: 1,
  },
  miniChipText: { fontSize: 13 },
  actionRow: {
    paddingVertical: 15,
    alignItems: 'center',
    borderBottomWidth: 1,
  },
  actionRowLast: {
    paddingVertical: 15,
    alignItems: 'center',
  },
  actionRowText: { fontSize: 16 },
  primaryBtn: {
    marginTop: 16,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnText: { color: '#ffffff', fontSize: 16 },
  segmentPair: {
    flexDirection: 'row',
    gap: 12,
  },
  segmentBtn: {
    flex: 1,
    height: 46,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentBtnText: { fontSize: 15 },
  noteInput: {
    fontSize: 15,
    paddingHorizontal: 16,
    paddingVertical: 14,
    minHeight: 52,
  },
  goalCard: {
    borderRadius: 18,
    padding: 16,
    marginBottom: 12,
    gap: 10,
  },
  goalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 2,
  },
  barRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  barLabel: { width: 32, fontSize: 13 },
  barTrack: {
    flex: 1,
    height: 8,
    borderRadius: 4,
    overflow: 'hidden',
  },
  barFill: {
    height: '100%',
    borderRadius: 4,
  },
  barPct: { width: 38, textAlign: 'right', fontSize: 13 },
  emptyBox: {
    paddingVertical: 20,
    alignItems: 'center',
  },
  footerNote: {
    marginTop: 10,
    paddingHorizontal: 4,
    fontSize: 13,
    lineHeight: 19,
  },
  pressed: Platform.OS === 'ios' ? { opacity: 0.7 } : {},
});
