import React, { useState } from 'react';
import {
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

import { useHealthData } from '../../hooks/useHealthData';
import { useAppTheme } from '../../context/ThemeContext';
import { haptic } from '../../constants/haptics';
import MealListItem from '../../components/MealListItem';
import MealDetailSheet from '../../components/MealDetailSheet';
import WaterProgress from '../../components/WaterProgress';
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
type HealthSegment = 'summary' | 'sharing';

/**
 * 健康中心页面（Figma `05 · 健康中心` — `179:440` / `207:1194` / `183:539` / `216:2245`）：
 * - 顶部 Liquid Glass 返回圆钮 + 居中分段胶囊（摘要 / 共享）+ 右侧设置圆钮；
 * - 「摘要」页呈现真实饮水、三餐、连续打卡概览卡片 + 饮食打卡交互卡 + 水分补充滑动条；
 * - 「共享」页呈现搭子授权健康数据或绑定引导；
 * - 完整保留 FINAL-2 日期异常横幅与 MealDetailSheet 身份/实例隔离参数。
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

  const safeMaxWater = Math.max(1, maxWater || 1800);
  const waterPercent = Math.min(100, Math.round((waterAmount / safeMaxWater) * 100));
  const mealsDoneCount = MEALS.filter((m) => Boolean(mealsStatus?.[m])).length;
  const allMealsDone = mealsDoneCount === MEALS.length;
  const todayComplete = allMealsDone && waterAmount >= safeMaxWater;

  const partnerMeals = partnerData?.mealsStatus || {};
  const partnerMealsDone = MEALS.filter((m) => Boolean(partnerMeals[m])).length;
  const partnerWater = partnerData?.waterAmount ?? 0;

  const metricCardWidth =
    geo.columns === 3 ? '31.5%' : geo.columns === 2 ? '48.2%' : '100%';

  return (
    <View style={[styles.container, { backgroundColor: palette.pageBg }]}>
      <StatusBar style={isDark ? 'light' : 'dark'} />

      {/* 顶部 Liquid Glass 导航栏：返回 + 分段切换 + 设置 */}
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
          <Pressable
            onPress={() => {
              haptic.selection();
              setSegment('summary');
            }}
            accessibilityRole="tab"
            accessibilityState={{ selected: segment === 'summary' }}
            style={[
              styles.segmentBtn,
              segment === 'summary' && { backgroundColor: palette.segmentActiveBg },
            ]}
          >
            <Text
              style={[
                styles.segmentText,
                font(segment === 'summary' ? '600' : '400'),
                {
                  color:
                    segment === 'summary' ? palette.primaryText : palette.secondaryText,
                },
              ]}
            >
              摘要
            </Text>
          </Pressable>

          <Pressable
            onPress={() => {
              haptic.selection();
              setSegment('sharing');
            }}
            accessibilityRole="tab"
            accessibilityState={{ selected: segment === 'sharing' }}
            style={[
              styles.segmentBtn,
              segment === 'sharing' && { backgroundColor: palette.segmentActiveBg },
            ]}
          >
            <Text
              style={[
                styles.segmentText,
                font(segment === 'sharing' ? '600' : '400'),
                {
                  color:
                    segment === 'sharing' ? palette.primaryText : palette.secondaryText,
                },
              ]}
            >
              共享
            </Text>
          </Pressable>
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
                  accessibilityLabel="目标设置"
                  style={({ pressed }) => [styles.editLink, pressed && styles.pressed]}
                >
                  <Text style={[styles.editLinkText, font('500'), { color: palette.accent }]}>
                    目标设置
                  </Text>
                </Pressable>
              </View>

              {/* 顶部摘要指标卡（Phone 单列 / iPad 多列网格） */}
              <View style={[styles.metricGrid, { gap: geo.cardGap }]}>
                {/* 饮水卡片 */}
                <View
                  style={[
                    styles.metricCard,
                    { backgroundColor: palette.cardBg, width: metricCardWidth },
                  ]}
                >
                  <View style={styles.metricTop}>
                    <Text style={[healthType.metricLabel, font('600'), { color: palette.water }]}>
                      饮水
                    </Text>
                    <Text style={[healthType.micro, font('400'), { color: palette.secondaryText }]}>
                      今天
                    </Text>
                  </View>
                  <View style={styles.metricValueRow}>
                    <Text style={[healthType.metricValue, font('700'), { color: palette.primaryText }]}>
                      {waterAmount}
                    </Text>
                    <Text style={[healthType.metricUnit, font('400'), { color: palette.secondaryText }]}>
                      mL
                    </Text>
                  </View>
                  <View style={[styles.miniTrack, { backgroundColor: palette.waterSoft }]}>
                    <View
                      style={[
                        styles.miniFill,
                        { width: `${waterPercent}%`, backgroundColor: palette.water },
                      ]}
                    />
                  </View>
                  <Text
                    style={[
                      healthType.micro,
                      font('400'),
                      styles.metricFooter,
                      { color: palette.secondaryText },
                    ]}
                  >
                    目标 {safeMaxWater} mL · 已完成 {waterPercent}%
                  </Text>
                </View>

                {/* 饮食卡片 */}
                <View
                  style={[
                    styles.metricCard,
                    { backgroundColor: palette.cardBg, width: metricCardWidth },
                  ]}
                >
                  <View style={styles.metricTop}>
                    <Text style={[healthType.metricLabel, font('600'), { color: palette.diet }]}>
                      饮食
                    </Text>
                    <Text style={[healthType.micro, font('400'), { color: palette.secondaryText }]}>
                      今天
                    </Text>
                  </View>
                  <View style={styles.metricValueRow}>
                    <Text style={[healthType.metricValue, font('700'), { color: palette.primaryText }]}>
                      {mealsDoneCount} / {MEALS.length}
                    </Text>
                    <Text style={[healthType.metricUnit, font('400'), { color: palette.secondaryText }]}>
                      餐
                    </Text>
                  </View>
                  <View style={styles.mealPillRow}>
                    {MEALS.map((m) => {
                      const done = Boolean(mealsStatus?.[m]);
                      return (
                        <View
                          key={m}
                          style={[
                            styles.mealPillBar,
                            { backgroundColor: done ? palette.diet : palette.dietSoft },
                          ]}
                        />
                      );
                    })}
                  </View>
                  <Text
                    style={[
                      healthType.micro,
                      font('400'),
                      styles.metricFooter,
                      { color: palette.secondaryText },
                    ]}
                  >
                    {allMealsDone ? '今日三餐已全部打卡' : '点击下方餐次记录饮食'}
                  </Text>
                </View>

                {/* 连续打卡卡片 */}
                <View
                  style={[
                    styles.metricCard,
                    { backgroundColor: palette.cardBg, width: metricCardWidth },
                  ]}
                >
                  <View style={styles.metricTop}>
                    <Text style={[healthType.metricLabel, font('600'), { color: palette.streak }]}>
                      连续打卡
                    </Text>
                    <Text style={[healthType.micro, font('400'), { color: palette.secondaryText }]}>
                      {todayComplete ? '已达成' : '进行中'}
                    </Text>
                  </View>
                  <View style={styles.metricValueRow}>
                    <Text style={[healthType.metricValue, font('700'), { color: palette.primaryText }]}>
                      {streakDays || 0}
                    </Text>
                    <Text style={[healthType.metricUnit, font('400'), { color: palette.secondaryText }]}>
                      天
                    </Text>
                  </View>
                  <View style={[styles.miniTrack, { backgroundColor: palette.streakSoft }]}>
                    <View
                      style={[
                        styles.miniFill,
                        {
                          width: `${Math.min(100, Math.round(((mealsDoneCount + (waterAmount >= safeMaxWater ? 1 : 0)) / 4) * 100))}%`,
                          backgroundColor: palette.streak,
                        },
                      ]}
                    />
                  </View>
                  <Text
                    style={[
                      healthType.micro,
                      font('400'),
                      styles.metricFooter,
                      { color: palette.secondaryText },
                    ]}
                  >
                    {todayComplete ? '今日健康目标全部完成' : '三餐与饮水达标即可延续'}
                  </Text>
                </View>
              </View>

              {/* 饮食记录交互区 */}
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

              {/* 水分补充交互区 */}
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
            </>
          ) : (
            <>
              <View style={styles.titleRow}>
                <View>
                  <Text style={[healthType.pageTitle, font('700'), { color: palette.primaryText }]}>
                    搭子健康
                  </Text>
                  <Text
                    style={[
                      healthType.caption,
                      font('400'),
                      styles.dateLabel,
                      { color: palette.secondaryText },
                    ]}
                  >
                    仅显示对方已授权的健康打卡进度
                  </Text>
                </View>
              </View>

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
                    accessibilityLabel="邀请健康搭子"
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
                  <View style={[styles.metricGrid, { gap: geo.cardGap }]}>
                    <View
                      style={[
                        styles.metricCard,
                        { backgroundColor: palette.cardBg, width: geo.columns >= 2 ? '48.2%' : '100%' },
                      ]}
                    >
                      <View style={styles.metricTop}>
                        <Text style={[healthType.metricLabel, font('600'), { color: palette.water }]}>
                          搭子今日饮水
                        </Text>
                        <Text style={[healthType.micro, font('400'), { color: palette.secondaryText }]}>
                          今天
                        </Text>
                      </View>
                      <View style={styles.metricValueRow}>
                        <Text style={[healthType.metricValue, font('700'), { color: palette.primaryText }]}>
                          {partnerWater}
                        </Text>
                        <Text style={[healthType.metricUnit, font('400'), { color: palette.secondaryText }]}>
                          mL
                        </Text>
                      </View>
                      <Text
                        style={[
                          healthType.micro,
                          font('400'),
                          styles.metricFooter,
                          { color: palette.secondaryText },
                        ]}
                      >
                        实时同步自搭子今日记录
                      </Text>
                    </View>

                    <View
                      style={[
                        styles.metricCard,
                        { backgroundColor: palette.cardBg, width: geo.columns >= 2 ? '48.2%' : '100%' },
                      ]}
                    >
                      <View style={styles.metricTop}>
                        <Text style={[healthType.metricLabel, font('600'), { color: palette.diet }]}>
                          搭子今日饮食
                        </Text>
                        <Text style={[healthType.micro, font('400'), { color: palette.secondaryText }]}>
                          今天
                        </Text>
                      </View>
                      <View style={styles.metricValueRow}>
                        <Text style={[healthType.metricValue, font('700'), { color: palette.primaryText }]}>
                          {partnerMealsDone} / {MEALS.length}
                        </Text>
                        <Text style={[healthType.metricUnit, font('400'), { color: palette.secondaryText }]}>
                          餐
                        </Text>
                      </View>
                      <View style={styles.mealPillRow}>
                        {MEALS.map((m) => (
                          <View
                            key={m}
                            style={[
                              styles.mealPillBar,
                              {
                                backgroundColor: partnerMeals[m]
                                  ? palette.diet
                                  : palette.dietSoft,
                              },
                            ]}
                          />
                        ))}
                      </View>
                      <Text
                        style={[
                          healthType.micro,
                          font('400'),
                          styles.metricFooter,
                          { color: palette.secondaryText },
                        ]}
                      >
                        {partnerMealsDone === MEALS.length ? '搭子今日三餐已打卡完成' : '等待搭子继续打卡'}
                      </Text>
                    </View>
                  </View>

                  <View style={[styles.surfaceCard, styles.managePartnerCard, { backgroundColor: palette.cardBg }]}>
                    <Pressable
                      onPress={() => {
                        haptic.light();
                        router.push('/bind_partner');
                      }}
                      accessibilityRole="button"
                      accessibilityLabel="管理搭子关系"
                      style={({ pressed }) => [styles.manageRow, pressed && styles.pressed]}
                    >
                      <Text style={[healthType.body, font('400'), { color: palette.primaryText }]}>
                        管理搭子关系
                      </Text>
                      <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
                    </Pressable>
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
    minWidth: 196,
  },
  segmentBtn: {
    flex: 1,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 18,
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
    borderRadius: 20,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  metricTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  metricValueRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 6,
    marginTop: 8,
  },
  miniTrack: {
    height: 6,
    borderRadius: 3,
    overflow: 'hidden',
    marginTop: 12,
  },
  miniFill: {
    height: '100%',
    borderRadius: 3,
  },
  mealPillRow: {
    flexDirection: 'row',
    gap: 6,
    marginTop: 12,
  },
  mealPillBar: {
    flex: 1,
    height: 6,
    borderRadius: 3,
  },
  metricFooter: { marginTop: 10 },
  sectionHeading: {
    marginTop: 24,
    marginBottom: 10,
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
  managePartnerCard: {
    marginTop: 16,
    paddingHorizontal: 16,
  },
  manageRow: {
    height: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  shareFooter: {
    marginTop: 14,
    paddingHorizontal: 6,
  },
  pressed: { opacity: 0.7 },
});
