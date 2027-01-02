import React, { useEffect, useState } from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Clipboard from 'expo-clipboard';
import { useAppTheme } from '../../context/ThemeContext';
import { useHealthData } from '../../hooks/useHealthData';
import { useHealthV2Store } from '../../hooks/health/useHealthV2Store';
import { getHealthPrefsSync, setHealthPrefsSync } from '../../hooks/health/useHealthPrefsStore';
import { useAuth } from '../../hooks/useAuth';
import { useQuery } from 'convex/react';
import { api } from '../../../convex/_generated/api';
import type { Id } from '../../../convex/_generated/dataModel';
import { enqueueOutboxOp, useOutboxPartnerAuthOverlay } from '../../services/offlineOutbox';
import { haptic } from '../../constants/haptics';
import SettingsPage, { Group, GroupTitle } from '../../components/settings/SettingsPage';
import FigmaSwitch from '../../components/ui/FigmaSwitch';
import AppleSpringModal from '../../components/ui/AppleSpringModal';
import SemanticIcon from '../../components/ui/SemanticIcon';
import { useSharedTypography } from '../../components/ui/sharedTypography';
import { profileColors, profileType } from '../../components/profile/profileDesign';

// 🔒 安全审计 #18：首页寄语长度上限（与数据库 profiles_motto_length_check 保持一致）
const MOTTO_MAX = 50;

type HealthSubModal =
  | null
  | 'summaryItems'
  | 'dailyGoals'
  | 'reminders'
  | 'dataSources'
  | 'sharingPerms'
  | 'dataManage';

interface HealthPrefsState {
  summaryItems: Record<string, boolean>;
  reminders: Record<string, boolean>;
  sharingPerms: Record<string, boolean>;
  stepGoal: number;
  sleepGoalHours: number;
}

const DEFAULT_HEALTH_PREFS: HealthPrefsState = {
  summaryItems: {
    water: true,
    diet: true,
    activity: true,
    sleep: true,
    body: true,
    mental: true,
    habits: true,
    medication: true,
    cycle: true,
  },
  reminders: {
    water: true,
    meals: true,
    sleep: false,
    activity: false,
    medication: false,
  },
  sharingPerms: {
    water: false,
    diet: false,
    activity: false,
    sleep: false,
    body: false,
    mental: false,
    habits: false,
    medication: false,
    cycle: false,
  },
  stepGoal: 8000,
  sleepGoalHours: 8,
};

const HEALTH_MODULE_LABELS: readonly { key: string; label: string; desc: string }[] = [
  { key: 'water', label: '饮水', desc: '每日饮水量与进度' },
  { key: 'diet', label: '饮食', desc: '早/午/晚餐打卡与食谱' },
  { key: 'activity', label: '活动', desc: '每日步数与运动时长' },
  { key: 'sleep', label: '睡眠', desc: '睡眠时长与入睡记录' },
  { key: 'body', label: '身体测量', desc: '体重、身高与体脂记录' },
  { key: 'mental', label: '心理健康', desc: '每日心情与情绪笔记' },
  { key: 'habits', label: '生活习惯', desc: '日常好习惯养成打卡' },
  { key: 'medication', label: '用药管理', desc: '用药计划与服药记录' },
  { key: 'cycle', label: '经期管理', desc: '周期记录与症状追踪' },
];

const REMINDER_ITEMS: readonly { key: string; label: string; desc: string }[] = [
  { key: 'water', label: '饮水提醒', desc: '定时提醒补充水分' },
  { key: 'meals', label: '三餐打卡提醒', desc: '早午晚餐时间温和提醒' },
  { key: 'sleep', label: '就寝提醒', desc: '每晚按设定作息准备休息' },
  { key: 'activity', label: '活动提醒', desc: '久坐与日常步数目标提醒' },
  { key: 'medication', label: '用药提醒', desc: '按计划提醒按时服药' },
];

export default function HealthSettingsScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? profileColors.dark : profileColors.light;
  const font = useSharedTypography();
  const { user, isConvexAuthenticated } = useAuth()!;
  const { waterAmount, maxWater, updateMaxWater, motto, updateMotto, mealsStatus, mealGuides, updateMealGuide, streakDays, resetToday, partnerId } =
    useHealthData()!;
  const { data: v2Data, updateData: updateV2 } = useHealthV2Store(user?.id);
  const cloudAuth = useQuery(
    api.health.getMyAuthorization,
    user && isConvexAuthenticated && partnerId ? { granteeId: partnerId as Id<'users'> } : 'skip',
  );
  const authOverlay = useOutboxPartnerAuthOverlay(user?.id, partnerId);

  const prefsKey = `@health_v2_prefs_${user?.id || 'guest'}`;
  const [prefsState, setPrefsState] = useState<{ key: string; data: HealthPrefsState }>(() => {
    const preloaded = getHealthPrefsSync(user?.id);
    return {
      key: prefsKey,
      data: {
        ...DEFAULT_HEALTH_PREFS,
        ...(preloaded as unknown as Partial<HealthPrefsState>),
        summaryItems: {
          ...DEFAULT_HEALTH_PREFS.summaryItems,
          ...((preloaded.summaryItems as Record<string, boolean> | undefined) || {}),
        },
        reminders: {
          ...DEFAULT_HEALTH_PREFS.reminders,
          ...((preloaded.reminders as Record<string, boolean> | undefined) || {}),
        },
        sharingPerms: {
          ...DEFAULT_HEALTH_PREFS.sharingPerms,
          ...(preloaded.sharingPerms || {}),
        },
      },
    };
  });
  const prefs = prefsState.key === prefsKey ? prefsState.data : DEFAULT_HEALTH_PREFS;
  const setPrefs = React.useCallback(
    (updater: HealthPrefsState | ((prev: HealthPrefsState) => HealthPrefsState)) => {
      setPrefsState((prev) => {
        const base = prev.key === prefsKey ? prev.data : DEFAULT_HEALTH_PREFS;
        const next = typeof updater === 'function' ? updater(base) : updater;
        if (user?.id) {
          setHealthPrefsSync(user.id, next as unknown as Record<string, unknown>);
        }
        return { key: prefsKey, data: next };
      });
    },
    [prefsKey, user],
  );
  const [activeSubModal, setActiveSubModal] = useState<HealthSubModal>(null);

  const [localMotto, setLocalMotto] = useState(motto);
  const [prevMotto, setPrevMotto] = useState(motto);
  if (motto !== prevMotto) {
    setPrevMotto(motto);
    setLocalMotto(motto);
  }
  const [editingMeal, setEditingMeal] = useState<string | null>(null);
  const [tempMealText, setTempMealText] = useState<string | undefined>('');

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        setActiveSubModal(null);
        setEditingMeal(null);
      }
    });
    (async () => {
      try {
        const raw = await AsyncStorage.getItem(prefsKey);
        if (cancelled) return;
        if (raw) {
          const parsed = JSON.parse(raw) as Partial<HealthPrefsState>;
          setPrefs({
            ...DEFAULT_HEALTH_PREFS,
            ...parsed,
            summaryItems: { ...DEFAULT_HEALTH_PREFS.summaryItems, ...(parsed.summaryItems || {}) },
            reminders: { ...DEFAULT_HEALTH_PREFS.reminders, ...(parsed.reminders || {}) },
            sharingPerms: { ...DEFAULT_HEALTH_PREFS.sharingPerms, ...(parsed.sharingPerms || {}) },
          });
        } else {
          // 切换到新账号且无本地偏好时必须复位默认态，防止残留上一账号开关状态
          setPrefs(DEFAULT_HEALTH_PREFS);
        }
      } catch {
        // 忽略本地偏好读取异常
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [prefsKey, setPrefs]);

  const effectiveSharingMap = React.useMemo<Record<string, boolean>>(() => {
    const result: Record<string, boolean> = {};
    for (const mod of HEALTH_MODULE_LABELS) {
      if (authOverlay && partnerId) {
        result[mod.key] = authOverlay.active && authOverlay.allowedCategories.includes(mod.key);
      } else if (cloudAuth && partnerId) {
        result[mod.key] = cloudAuth.active && cloudAuth.allowedCategories.includes(mod.key);
      } else {
        result[mod.key] = Boolean(prefs.sharingPerms[mod.key]);
      }
    }
    return result;
  }, [authOverlay, cloudAuth, partnerId, prefs.sharingPerms]);

  const updatePrefs = (updater: (prev: HealthPrefsState) => HealthPrefsState) => {
    setPrefs((prev) => {
      const next = updater(prev);
      AsyncStorage.setItem(prefsKey, JSON.stringify(next)).catch(() => {});
      return next;
    });
  };

  const handleAdjustWater = (delta: number) => {
    haptic.light();
    updateMaxWater(Math.max(500, Math.min(5000, maxWater + delta)));
  };

  const handleSaveMotto = () => {
    const next = localMotto.trim();
    if (next.length > MOTTO_MAX) {
      haptic.error();
      Alert.alert('寄语过长', `首页寄语最多 ${MOTTO_MAX} 个字符，当前 ${next.length} 个。`);
      setLocalMotto(motto);
      return;
    }
    if (next !== motto) updateMotto(next || '今日概览');
  };

  const openMealEditor = (meal: string) => {
    setTempMealText(mealGuides[meal]);
    setEditingMeal(meal);
  };

  const saveMealEditor = () => {
    updateMealGuide(editingMeal!, tempMealText!);
    setEditingMeal(null);
    haptic.success();
  };

  const handleResetToday = () => {
    haptic.warning();
    Alert.alert('重置今日打卡数据', '将清空今天的饮水与三餐打卡记录，此操作不可恢复。', [
      { text: '取消', style: 'cancel' },
      {
        text: '重置',
        style: 'destructive',
        onPress: () => {
          resetToday();
          haptic.success();
        },
      },
    ]);
  };

  const isMottoOverLimit = localMotto.trim().length > MOTTO_MAX;
  const enabledSummaryCount = Object.values(prefs.summaryItems).filter(Boolean).length;
  const enabledReminderCount = Object.values(prefs.reminders).filter(Boolean).length;
  const enabledSharingCount = Object.values(effectiveSharingMap).filter(Boolean).length;

  const personalEntries: readonly {
    key: Exclude<HealthSubModal, null>;
    title: string;
    value: string;
  }[] = [
    { key: 'summaryItems', title: '摘要显示项目', value: `${enabledSummaryCount} 项` },
    { key: 'dailyGoals', title: '每日目标', value: `${maxWater} mL` },
    { key: 'reminders', title: '提醒设置', value: `${enabledReminderCount} 项已开` },
  ];

  const privacyEntries: readonly {
    key: Exclude<HealthSubModal, null>;
    title: string;
    value: string;
  }[] = [
    { key: 'dataSources', title: '数据来源', value: '本机记录' },
    { key: 'sharingPerms', title: '共享权限', value: `${enabledSharingCount} 项已授权` },
    { key: 'dataManage', title: '健康数据管理', value: '' },
  ];

  const renderNavRow = (
    title: string,
    value: string,
    onPress: () => void,
    isLast: boolean,
  ) => (
    <View key={title} style={styles.rowWrap}>
      <Pressable
        style={({ pressed }) => [
          styles.mealRow,
          !isLast && {
            borderBottomWidth: 1,
            borderBottomColor: palette.separator,
          },
          pressed && styles.pressed,
        ]}
        onPress={() => {
          haptic.light();
          onPress();
        }}
        accessibilityRole="button"
        accessibilityLabel={value ? `${title}，${value}` : title}
      >
        <Text style={[profileType.rowTitle, font('400'), { color: palette.primaryText }]}>
          {title}
        </Text>
        <View style={styles.rowRight}>
          {value ? (
            <Text style={[profileType.rowValue, font('400'), { color: palette.secondaryText }]}>
              {value}
            </Text>
          ) : null}
          <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
        </View>
      </Pressable>
    </View>
  );

  const subModalTitle: Record<Exclude<HealthSubModal, null>, string> = {
    summaryItems: '摘要显示项目',
    dailyGoals: '每日目标',
    reminders: '提醒设置',
    dataSources: '数据来源',
    sharingPerms: '共享权限',
    dataManage: '健康数据管理',
  };

  return (
    <SettingsPage
      title="健康设置"
      subtitle="管理健康功能、提醒和数据"
      footer="健康数据由你管理，默认不向他人共享。"
    >
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        {/* Figma P2.10 个人设置 */}
        <GroupTitle style={styles.firstTitle}>个人设置</GroupTitle>
        <Group>
          {personalEntries.map((item, idx) =>
            renderNavRow(
              item.title,
              item.value,
              () => setActiveSubModal(item.key),
              idx === personalEntries.length - 1,
            ),
          )}
        </Group>

        {/* Figma P2.10 数据与隐私 */}
        <GroupTitle>数据与隐私</GroupTitle>
        <Group>
          {privacyEntries.map((item, idx) =>
            renderNavRow(
              item.title,
              item.value,
              () => setActiveSubModal(item.key),
              idx === privacyEntries.length - 1,
            ),
          )}
        </Group>

        {/* 既有快捷配置：首页寄语与自定义食谱 */}
        <GroupTitle>个人签名与首页寄语</GroupTitle>
        <Group>
          <View style={styles.mottoHeader}>
            <Text style={[profileType.rowTitle, font('400'), { color: palette.primaryText }]}>
              首页寄语
            </Text>
            <Text
              style={[
                profileType.tileSubtitle,
                font('400'),
                { color: isMottoOverLimit ? palette.danger : palette.secondaryText },
              ]}
            >
              {localMotto.trim().length}/{MOTTO_MAX}
            </Text>
          </View>
          <View style={styles.inputRow}>
            <TextInput
              style={[styles.input, font('500'), { color: palette.accent }]}
              value={localMotto}
              onChangeText={setLocalMotto}
              onBlur={handleSaveMotto}
              onSubmitEditing={handleSaveMotto}
              returnKeyType="done"
              maxLength={MOTTO_MAX}
              placeholder="输入首页短句..."
              placeholderTextColor={palette.mutedText}
            />
          </View>
        </Group>

        <GroupTitle>自定义食谱</GroupTitle>
        <Group>
          {['早餐', '午餐', '晚餐'].map((meal, index) =>
            renderNavRow(meal, '编辑内容', () => openMealEditor(meal), index === 2),
          )}
        </Group>
      </KeyboardAvoidingView>

      {/* Figma 健康设置 6 项二级详情弹性弹窗 */}
      <AppleSpringModal
        visible={activeSubModal !== null}
        variant="dialog"
        onClose={() => setActiveSubModal(null)}
      >
        <View style={[styles.editorCard, { backgroundColor: palette.cardBg }]}>
          <View style={[styles.editorHeader, { borderBottomColor: palette.separator }]}>
            <Text style={[styles.editorTitle, font('700'), { color: palette.primaryText }]}>
              {activeSubModal ? subModalTitle[activeSubModal] : ''}
            </Text>
            <TouchableOpacity activeOpacity={Platform.OS === 'android' ? 1 : 0.65} onPress={() => setActiveSubModal(null)} style={styles.editorBtn}>
              <Text style={[styles.editorSave, font('600'), { color: palette.accent }]}>完成</Text>
            </TouchableOpacity>
          </View>

          <ScrollView style={styles.subModalScroll} showsVerticalScrollIndicator={false}>
              {activeSubModal === 'summaryItems' &&
                HEALTH_MODULE_LABELS.map((m, idx) => (
                  <View
                    key={m.key}
                    style={[
                      styles.subSwitchRow,
                      idx < HEALTH_MODULE_LABELS.length - 1 && {
                        borderBottomWidth: 1,
                        borderBottomColor: palette.separator,
                      },
                    ]}
                  >
                    <View style={styles.subTextCol}>
                      <Text style={[profileType.rowTitle, font('400'), { color: palette.primaryText }]}>
                        {m.label}
                      </Text>
                      <Text style={[profileType.tileSubtitle, font('400'), { color: palette.secondaryText }]}>
                        {m.desc}
                      </Text>
                    </View>
                    <FigmaSwitch
                      value={Boolean(prefs.summaryItems[m.key])}
                      onValueChange={(v) => {
                        haptic.selection();
                        updatePrefs((prev) => ({
                          ...prev,
                          summaryItems: { ...prev.summaryItems, [m.key]: v },
                        }));
                      }}
                      activeColor={palette.success}
                      inactiveColor={isDark ? '#3a3b40' : '#e4e4e9'}
                      accessibilityLabel={m.label}
                    />
                  </View>
                ))}

              {activeSubModal === 'dailyGoals' && (
                <View>
                  <View
                    style={[
                      styles.subStepperRow,
                      { borderBottomWidth: 1, borderBottomColor: palette.separator },
                    ]}
                  >
                    <Text style={[profileType.rowTitle, font('400'), { color: palette.primaryText }]}>
                      每日饮水
                    </Text>
                    <View style={styles.stepper}>
                      <Pressable
                        style={[styles.stepBtn, { backgroundColor: palette.pageBg }]}
                        onPress={() => handleAdjustWater(-100)}
                      >
                        <Text style={[styles.stepBtnText, font('600'), { color: palette.accent }]}>−</Text>
                      </Pressable>
                      <Text style={[styles.stepValue, font('600'), { color: palette.primaryText }]}>
                        {maxWater} mL
                      </Text>
                      <Pressable
                        style={[styles.stepBtn, { backgroundColor: palette.pageBg }]}
                        onPress={() => handleAdjustWater(100)}
                      >
                        <SemanticIcon name="add" size={16} color={palette.accent} />
                      </Pressable>
                    </View>
                  </View>

                  <View
                    style={[
                      styles.subStepperRow,
                      { borderBottomWidth: 1, borderBottomColor: palette.separator },
                    ]}
                  >
                    <Text style={[profileType.rowTitle, font('400'), { color: palette.primaryText }]}>
                      每日步数
                    </Text>
                    <View style={styles.stepper}>
                      <Pressable
                        style={[styles.stepBtn, { backgroundColor: palette.pageBg }]}
                        onPress={() => {
                          haptic.light();
                          const nextStep = Math.max(2000, v2Data.stepGoal - 1000);
                          updateV2((curr) => ({ ...curr, stepGoal: nextStep }));
                          updatePrefs((prev) => ({ ...prev, stepGoal: nextStep }));
                        }}
                      >
                        <Text style={[styles.stepBtnText, font('600'), { color: palette.accent }]}>−</Text>
                      </Pressable>
                      <Text style={[styles.stepValue, font('600'), { color: palette.primaryText }]}>
                        {v2Data.stepGoal} 步
                      </Text>
                      <Pressable
                        style={[styles.stepBtn, { backgroundColor: palette.pageBg }]}
                        onPress={() => {
                          haptic.light();
                          const nextStep = Math.min(30000, v2Data.stepGoal + 1000);
                          updateV2((curr) => ({ ...curr, stepGoal: nextStep }));
                          updatePrefs((prev) => ({ ...prev, stepGoal: nextStep }));
                        }}
                      >
                        <SemanticIcon name="add" size={16} color={palette.accent} />
                      </Pressable>
                    </View>
                  </View>

                  <View style={styles.subStepperRow}>
                    <Text style={[profileType.rowTitle, font('400'), { color: palette.primaryText }]}>
                      睡眠目标
                    </Text>
                    <View style={styles.stepper}>
                      <Pressable
                        style={[styles.stepBtn, { backgroundColor: palette.pageBg }]}
                        onPress={() => {
                          haptic.light();
                          const nextSleep = Math.max(5, v2Data.sleepGoalHours - 0.5);
                          updateV2((curr) => ({ ...curr, sleepGoalHours: nextSleep }));
                          updatePrefs((prev) => ({ ...prev, sleepGoalHours: nextSleep }));
                        }}
                      >
                        <Text style={[styles.stepBtnText, font('600'), { color: palette.accent }]}>−</Text>
                      </Pressable>
                      <Text style={[styles.stepValue, font('600'), { color: palette.primaryText }]}>
                        {v2Data.sleepGoalHours} 小时
                      </Text>
                      <Pressable
                        style={[styles.stepBtn, { backgroundColor: palette.pageBg }]}
                        onPress={() => {
                          haptic.light();
                          const nextSleep = Math.min(12, v2Data.sleepGoalHours + 0.5);
                          updateV2((curr) => ({ ...curr, sleepGoalHours: nextSleep }));
                          updatePrefs((prev) => ({ ...prev, sleepGoalHours: nextSleep }));
                        }}
                      >
                        <SemanticIcon name="add" size={16} color={palette.accent} />
                      </Pressable>
                    </View>
                  </View>
                </View>
              )}

              {activeSubModal === 'reminders' &&
                REMINDER_ITEMS.map((item, idx) => (
                  <View
                    key={item.key}
                    style={[
                      styles.subSwitchRow,
                      idx < REMINDER_ITEMS.length - 1 && {
                        borderBottomWidth: 1,
                        borderBottomColor: palette.separator,
                      },
                    ]}
                  >
                    <View style={styles.subTextCol}>
                      <Text style={[profileType.rowTitle, font('400'), { color: palette.primaryText }]}>
                        {item.label}
                      </Text>
                      <Text style={[profileType.tileSubtitle, font('400'), { color: palette.secondaryText }]}>
                        {item.desc}
                      </Text>
                    </View>
                    <FigmaSwitch
                      value={Boolean(prefs.reminders[item.key])}
                      onValueChange={(v) => {
                        haptic.selection();
                        updatePrefs((prev) => ({
                          ...prev,
                          reminders: { ...prev.reminders, [item.key]: v },
                        }));
                      }}
                      activeColor={palette.success}
                      inactiveColor={isDark ? '#3a3b40' : '#e4e4e9'}
                      accessibilityLabel={item.label}
                    />
                  </View>
                ))}

              {activeSubModal === 'dataSources' && (
                <View style={styles.subInfoBox}>
                  <View
                    style={[
                      styles.subSwitchRow,
                      { borderBottomWidth: 1, borderBottomColor: palette.separator },
                    ]}
                  >
                    <View style={styles.subTextCol}>
                      <Text style={[profileType.rowTitle, font('500'), { color: palette.primaryText }]}>
                        Sync 本机手动记录
                      </Text>
                      <Text style={[profileType.tileSubtitle, font('400'), { color: palette.secondaryText }]}>
                        当前启用 · 支持饮水、三餐及各类健康记录
                      </Text>
                    </View>
                    <Text style={[profileType.rowValue, font('600'), { color: palette.accent }]}>
                      已连接
                    </Text>
                  </View>
                  <View
                    style={[
                      styles.subSwitchRow,
                      { borderBottomWidth: 1, borderBottomColor: palette.separator },
                    ]}
                  >
                    <View style={styles.subTextCol}>
                      <Text style={[profileType.rowTitle, font('400'), { color: palette.primaryText }]}>
                        Apple 健康（HealthKit）
                      </Text>
                      <Text style={[profileType.tileSubtitle, font('400'), { color: palette.secondaryText }]}>
                        系统级步数与睡眠同步（开发中）
                      </Text>
                    </View>
                    <Text style={[profileType.rowValue, font('400'), { color: palette.secondaryText }]}>
                      敬请期待
                    </Text>
                  </View>
                  <View style={styles.subSwitchRow}>
                    <View style={styles.subTextCol}>
                      <Text style={[profileType.rowTitle, font('400'), { color: palette.primaryText }]}>
                        Android Health Connect
                      </Text>
                      <Text style={[profileType.tileSubtitle, font('400'), { color: palette.secondaryText }]}>
                        安卓系统健康平台同步（开发中）
                      </Text>
                    </View>
                    <Text style={[profileType.rowValue, font('400'), { color: palette.secondaryText }]}>
                      敬请期待
                    </Text>
                  </View>
                </View>
              )}

              {activeSubModal === 'sharingPerms' &&
                HEALTH_MODULE_LABELS.map((m, idx) => (
                  <View
                    key={m.key}
                    style={[
                      styles.subSwitchRow,
                      idx < HEALTH_MODULE_LABELS.length - 1 && {
                        borderBottomWidth: 1,
                        borderBottomColor: palette.separator,
                      },
                    ]}
                  >
                    <View style={styles.subTextCol}>
                      <Text style={[profileType.rowTitle, font('400'), { color: palette.primaryText }]}>
                        {m.label}
                      </Text>
                      <Text style={[profileType.tileSubtitle, font('400'), { color: palette.secondaryText }]}>
                        允许健康搭子查看你的{m.label}状态
                      </Text>
                    </View>
                    <FigmaSwitch
                      value={Boolean(effectiveSharingMap[m.key])}
                      onValueChange={(v) => {
                        haptic.selection();
                        const nextPerms: Record<string, boolean> = {
                          ...effectiveSharingMap,
                          [m.key]: v,
                        };
                        updatePrefs((prev) => ({
                          ...prev,
                          sharingPerms: nextPerms,
                        }));
                        if (partnerId && user?.id) {
                          const allowedCategories = Object.entries(nextPerms)
                            .filter(([, enabled]) => Boolean(enabled))
                            .map(([k]) => k);
                          enqueueOutboxOp(user.id, {
                            kind: 'health.setPartnerAuthorization',
                            payload: {
                              granteeId: partnerId,
                              active: allowedCategories.length > 0,
                              allowedCategories,
                            },
                          });
                        }
                      }}
                      activeColor={palette.success}
                      inactiveColor={isDark ? '#3a3b40' : '#e4e4e9'}
                      accessibilityLabel={m.label}
                    />
                  </View>
                ))}

              {activeSubModal === 'dataManage' && (
                <View>
                  <Pressable
                    style={({ pressed }) => [
                      styles.subActionRow,
                      { borderBottomWidth: 1, borderBottomColor: palette.separator },
                      pressed && styles.pressed,
                    ]}
                    onPress={async () => {
                      haptic.light();
                      const payload = {
                        exportedAt: new Date().toISOString(),
                        water: { todayMl: waterAmount, goalMl: maxWater },
                        meals: mealsStatus,
                        streakDays,
                        activity: {
                          steps: v2Data.steps,
                          stepGoal: v2Data.stepGoal,
                          distanceKm: v2Data.distanceKm,
                          activeMinutes: v2Data.activeMinutes,
                        },
                        sleep: {
                          hours: v2Data.sleepHours,
                          minutes: v2Data.sleepMinutes,
                          goalHours: v2Data.sleepGoalHours,
                          bedTime: v2Data.bedTime,
                          wakeTime: v2Data.wakeTime,
                        },
                        body: { heightCm: v2Data.heightCm, weightKg: v2Data.weightKg },
                        mental: { latestMood: v2Data.mood, note: v2Data.moodNote },
                        habits: v2Data.habits,
                        medPlans: v2Data.medPlans,
                        cycle: {
                          startLabel: v2Data.cycleStartLabel,
                          daysLogged: v2Data.cycleDaysLogged,
                          symptoms: v2Data.cycleSymptoms,
                        },
                        sharedGoals: v2Data.sharedGoals,
                      };
                      const serialized = JSON.stringify(payload, null, 2);
                      try {
                        await Share.share({
                          title: 'Sync 健康数据导出',
                          message: serialized,
                        });
                      } catch {
                        await Clipboard.setStringAsync(serialized);
                        Alert.alert('已复制到剪贴板', '健康数据 JSON 已复制到剪贴板，可粘贴保存。');
                      }
                    }}
                  >
                    <Text style={[profileType.rowTitle, font('400'), { color: palette.primaryText }]}>
                      导出健康数据
                    </Text>
                    <Text style={[profileType.rowValue, font('500'), { color: palette.accent }]}>
                      导出 JSON
                    </Text>
                  </Pressable>
                  <Pressable
                    style={({ pressed }) => [styles.subActionRow, pressed && styles.pressed]}
                    onPress={() => {
                      setActiveSubModal(null);
                      handleResetToday();
                    }}
                  >
                    <Text style={[profileType.rowTitle, font('500'), { color: palette.danger }]}>
                      重置今日打卡数据
                    </Text>
                  </Pressable>
                </View>
              )}
            </ScrollView>
        </View>
      </AppleSpringModal>

      <AppleSpringModal
        visible={Boolean(editingMeal)}
        variant="dialog"
        avoidKeyboard
        onClose={() => setEditingMeal(null)}
      >
        <View style={[styles.editorCard, { backgroundColor: palette.cardBg }]}>
          <View style={[styles.editorHeader, { borderBottomColor: palette.separator }]}>
            <TouchableOpacity activeOpacity={Platform.OS === 'android' ? 1 : 0.65} onPress={() => setEditingMeal(null)} style={styles.editorBtn}>
              <Text style={[styles.editorBtnText, { color: palette.secondaryText }]}>取消</Text>
            </TouchableOpacity>
            <Text style={[styles.editorTitle, font('600'), { color: palette.primaryText }]}>
              编辑{editingMeal}
            </Text>
            <TouchableOpacity activeOpacity={Platform.OS === 'android' ? 1 : 0.65} onPress={saveMealEditor} style={styles.editorBtn}>
              <Text style={[styles.editorSave, font('600'), { color: palette.accent }]}>保存</Text>
            </TouchableOpacity>
          </View>
          <TextInput
            style={[styles.editorInput, { color: palette.primaryText }]}
            value={tempMealText}
            onChangeText={setTempMealText}
            multiline
            autoFocus
            placeholder={`编辑${editingMeal}内容...\n首行将作为高亮标题显示`}
            placeholderTextColor={palette.mutedText}
            textAlignVertical="top"
          />
        </View>
      </AppleSpringModal>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  firstTitle: { marginTop: 4 },
  mottoHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 6,
  },
  rowWrap: { paddingHorizontal: 16 },
  mealRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    minHeight: 56,
  },
  rowRight: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  stepBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    justifyContent: 'center',
    alignItems: 'center',
  },
  stepBtnText: { fontSize: 18, lineHeight: 20 },
  stepValue: { fontSize: 16, minWidth: 82, textAlign: 'center' },
  inputRow: { paddingHorizontal: 16, paddingBottom: 16 },
  input: { fontSize: 16, padding: 0 },
  pressed: Platform.OS === 'ios' ? { opacity: 0.68 } : {},
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  editorCard: {
    width: '100%',
    maxWidth: 460,
    maxHeight: '82%',
    borderRadius: 22,
    overflow: 'hidden',
  },
  editorHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
  },
  editorBtn: { padding: 4 },
  editorBtnText: { fontSize: 16 },
  editorTitle: { fontSize: 17 },
  editorSave: { fontSize: 16 },
  editorInput: { height: 200, fontSize: 16, lineHeight: 24, padding: 16 },
  subModalScroll: { paddingHorizontal: 16 },
  subSwitchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 62,
    paddingVertical: 10,
    gap: 12,
  },
  subStepperRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 62,
    paddingVertical: 10,
  },
  subTextCol: { flex: 1, gap: 2 },
  subInfoBox: { paddingVertical: 4 },
  subActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 56,
    paddingVertical: 12,
  },
});
