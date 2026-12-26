import React, { useState } from 'react';
import {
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
import { haptic } from '../../constants/haptics';
import SemanticIcon from '../ui/SemanticIcon';
import { useSharedTypography } from '../ui/sharedTypography';
import { healthColors, healthType } from './healthDesign';

export type HealthV2ModuleKey =
  | 'activity'
  | 'sleep'
  | 'body'
  | 'mental'
  | 'habits'
  | 'medication'
  | 'cycle';

export interface HealthV2LocalData {
  steps: number;
  activeMinutes: number;
  sleepHours: number;
  weightKg: string;
  heightCm: string;
  mood: string;
  moodNote: string;
  habitsDone: string[];
  medsTaken: string[];
  cycleStatus: string;
  cycleSymptoms: string[];
}

export const DEFAULT_HEALTH_V2_DATA: HealthV2LocalData = {
  steps: 0,
  activeMinutes: 0,
  sleepHours: 0,
  weightKg: '',
  heightCm: '',
  mood: '平静',
  moodNote: '',
  habitsDone: [],
  medsTaken: [],
  cycleStatus: '未记录',
  cycleSymptoms: [],
};

const MOOD_OPTIONS = ['开心', '平静', '专注', '疲惫', '焦虑', '低落'] as const;
const HABIT_PRESETS = ['早起喝温水', '午间拉伸 10 分钟', '睡前放下手机', '阅读 20 分钟'] as const;
const MED_PRESETS = ['维生素 D', '日常益生菌', '复合维生素'] as const;
const CYCLE_STATUS_OPTIONS = ['未记录', '经期中', '卵泡期', '排卵期', '黄体期'] as const;
const CYCLE_SYMPTOMS = ['无明显不适', '轻微腹痛', '疲劳', '头痛', '情绪波动'] as const;

const MODULE_META: Record<
  HealthV2ModuleKey,
  { title: string; subtitle: string; color: string; soft: string }
> = {
  activity: {
    title: '活动',
    subtitle: '记录今日步数与运动时长（系统步数同步将在后续版本接入）',
    color: '#ff3b30',
    soft: 'rgba(255,59,48,0.14)',
  },
  sleep: {
    title: '睡眠',
    subtitle: '记录昨夜睡眠时长与作息感受',
    color: '#5856d6',
    soft: 'rgba(88,86,214,0.14)',
  },
  body: {
    title: '身体测量',
    subtitle: '记录体重与身高，自动估算 BMI',
    color: '#5ac8fa',
    soft: 'rgba(90,200,250,0.16)',
  },
  mental: {
    title: '心理健康',
    subtitle: '记录此刻心情状态与情绪随笔',
    color: '#34c759',
    soft: 'rgba(52,199,89,0.15)',
  },
  habits: {
    title: '生活习惯',
    subtitle: '今日日常好习惯打卡',
    color: '#ff9500',
    soft: 'rgba(255,149,0,0.15)',
  },
  medication: {
    title: '用药管理',
    subtitle: '记录今日日常营养剂或用药服药状态',
    color: '#af52de',
    soft: 'rgba(175,82,222,0.15)',
  },
  cycle: {
    title: '经期管理',
    subtitle: '记录当前周期状态与身体症状（仅本机私密保存）',
    color: '#ff2d55',
    soft: 'rgba(255,45,85,0.15)',
  },
};

export function getHealthV2ModuleMeta(key: HealthV2ModuleKey) {
  return MODULE_META[key];
}

interface HealthV2ModuleModalProps {
  visible: boolean;
  moduleKey: HealthV2ModuleKey | null;
  dark: boolean;
  data: HealthV2LocalData;
  onUpdate: (updater: (prev: HealthV2LocalData) => HealthV2LocalData) => void;
  onClose: () => void;
}

export default function HealthV2ModuleModal({
  visible,
  moduleKey,
  dark,
  data,
  onUpdate,
  onClose,
}: HealthV2ModuleModalProps) {
  const palette = dark ? healthColors.dark : healthColors.light;
  const font = useSharedTypography();
  const [draftNote, setDraftNote] = useState(data.moodNote);

  if (!moduleKey) return null;
  const meta = MODULE_META[moduleKey];

  const weightNum = parseFloat(data.weightKg);
  const heightNum = parseFloat(data.heightCm);
  const bmi =
    Number.isFinite(weightNum) && Number.isFinite(heightNum) && weightNum > 0 && heightNum > 50
      ? (weightNum / Math.pow(heightNum / 100, 2)).toFixed(1)
      : null;

  const toggleInList = (list: string[], item: string) =>
    list.includes(item) ? list.filter((x) => x !== item) : [...list, item];

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={styles.overlay}
      >
        <View style={[styles.card, { backgroundColor: palette.cardBg }]}>
          <View style={[styles.header, { borderBottomColor: palette.separator }]}>
            <View style={styles.headerLeft}>
              <View style={[styles.colorDot, { backgroundColor: meta.color }]} />
              <Text style={[styles.headerTitle, font('700'), { color: palette.primaryText }]}>
                {meta.title}
              </Text>
            </View>
            <TouchableOpacity
              onPress={() => {
                if (moduleKey === 'mental' && draftNote !== data.moodNote) {
                  onUpdate((prev) => ({ ...prev, moodNote: draftNote.trim() }));
                }
                haptic.light();
                onClose();
              }}
              style={styles.closeBtn}
            >
              <Text style={[styles.doneText, font('600'), { color: palette.accent }]}>完成</Text>
            </TouchableOpacity>
          </View>

          <ScrollView style={styles.body} showsVerticalScrollIndicator={false}>
            <Text style={[healthType.caption, font('400'), styles.subtitle, { color: palette.secondaryText }]}>
              {meta.subtitle}
            </Text>

            {moduleKey === 'activity' && (
              <View>
                <View style={[styles.row, { borderBottomColor: palette.separator }]}>
                  <Text style={[styles.rowLabel, font('500'), { color: palette.primaryText }]}>
                    今日步数
                  </Text>
                  <View style={styles.stepper}>
                    <Pressable
                      style={[styles.stepBtn, { backgroundColor: palette.pageBg }]}
                      onPress={() => {
                        haptic.light();
                        onUpdate((prev) => ({ ...prev, steps: Math.max(0, prev.steps - 500) }));
                      }}
                    >
                      <Text style={[styles.stepText, font('600'), { color: meta.color }]}>−</Text>
                    </Pressable>
                    <Text style={[styles.stepVal, font('700'), { color: palette.primaryText }]}>
                      {data.steps.toLocaleString()} 步
                    </Text>
                    <Pressable
                      style={[styles.stepBtn, { backgroundColor: palette.pageBg }]}
                      onPress={() => {
                        haptic.light();
                        onUpdate((prev) => ({ ...prev, steps: prev.steps + 500 }));
                      }}
                    >
                      <SemanticIcon name="add" size={16} color={meta.color} />
                    </Pressable>
                  </View>
                </View>

                <View style={styles.rowLast}>
                  <Text style={[styles.rowLabel, font('500'), { color: palette.primaryText }]}>
                    活动时长
                  </Text>
                  <View style={styles.stepper}>
                    <Pressable
                      style={[styles.stepBtn, { backgroundColor: palette.pageBg }]}
                      onPress={() => {
                        haptic.light();
                        onUpdate((prev) => ({
                          ...prev,
                          activeMinutes: Math.max(0, prev.activeMinutes - 10),
                        }));
                      }}
                    >
                      <Text style={[styles.stepText, font('600'), { color: meta.color }]}>−</Text>
                    </Pressable>
                    <Text style={[styles.stepVal, font('700'), { color: palette.primaryText }]}>
                      {data.activeMinutes} 分钟
                    </Text>
                    <Pressable
                      style={[styles.stepBtn, { backgroundColor: palette.pageBg }]}
                      onPress={() => {
                        haptic.light();
                        onUpdate((prev) => ({ ...prev, activeMinutes: prev.activeMinutes + 10 }));
                      }}
                    >
                      <SemanticIcon name="add" size={16} color={meta.color} />
                    </Pressable>
                  </View>
                </View>
              </View>
            )}

            {moduleKey === 'sleep' && (
              <View style={styles.rowLast}>
                <Text style={[styles.rowLabel, font('500'), { color: palette.primaryText }]}>
                  睡眠时长
                </Text>
                <View style={styles.stepper}>
                  <Pressable
                    style={[styles.stepBtn, { backgroundColor: palette.pageBg }]}
                    onPress={() => {
                      haptic.light();
                      onUpdate((prev) => ({
                        ...prev,
                        sleepHours: Math.max(0, Number((prev.sleepHours - 0.5).toFixed(1))),
                      }));
                    }}
                  >
                    <Text style={[styles.stepText, font('600'), { color: meta.color }]}>−</Text>
                  </Pressable>
                  <Text style={[styles.stepVal, font('700'), { color: palette.primaryText }]}>
                    {data.sleepHours} 小时
                  </Text>
                  <Pressable
                    style={[styles.stepBtn, { backgroundColor: palette.pageBg }]}
                    onPress={() => {
                      haptic.light();
                      onUpdate((prev) => ({
                        ...prev,
                        sleepHours: Math.min(18, Number((prev.sleepHours + 0.5).toFixed(1))),
                      }));
                    }}
                  >
                    <SemanticIcon name="add" size={16} color={meta.color} />
                  </Pressable>
                </View>
              </View>
            )}

            {moduleKey === 'body' && (
              <View>
                <View style={[styles.row, { borderBottomColor: palette.separator }]}>
                  <Text style={[styles.rowLabel, font('500'), { color: palette.primaryText }]}>
                    体重 (kg)
                  </Text>
                  <TextInput
                    style={[styles.numInput, { color: palette.primaryText, borderColor: palette.separator }]}
                    keyboardType="decimal-pad"
                    placeholder="如 62.5"
                    placeholderTextColor={palette.mutedText}
                    value={data.weightKg}
                    onChangeText={(v) => onUpdate((prev) => ({ ...prev, weightKg: v }))}
                  />
                </View>
                <View style={[styles.row, { borderBottomColor: palette.separator }]}>
                  <Text style={[styles.rowLabel, font('500'), { color: palette.primaryText }]}>
                    身高 (cm)
                  </Text>
                  <TextInput
                    style={[styles.numInput, { color: palette.primaryText, borderColor: palette.separator }]}
                    keyboardType="decimal-pad"
                    placeholder="如 172"
                    placeholderTextColor={palette.mutedText}
                    value={data.heightCm}
                    onChangeText={(v) => onUpdate((prev) => ({ ...prev, heightCm: v }))}
                  />
                </View>
                <View style={styles.rowLast}>
                  <Text style={[styles.rowLabel, font('500'), { color: palette.primaryText }]}>
                    估算 BMI
                  </Text>
                  <Text style={[styles.stepVal, font('700'), { color: meta.color }]}>
                    {bmi || '待填写'}
                  </Text>
                </View>
              </View>
            )}

            {moduleKey === 'mental' && (
              <View>
                <View style={styles.chipWrap}>
                  {MOOD_OPTIONS.map((m) => {
                    const active = data.mood === m;
                    return (
                      <Pressable
                        key={m}
                        onPress={() => {
                          haptic.selection();
                          onUpdate((prev) => ({ ...prev, mood: m }));
                        }}
                        style={[
                          styles.chip,
                          {
                            backgroundColor: active ? meta.soft : palette.pageBg,
                            borderColor: active ? meta.color : palette.separator,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.chipText,
                            font(active ? '600' : '400'),
                            { color: active ? meta.color : palette.primaryText },
                          ]}
                        >
                          {m}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
                <TextInput
                  style={[
                    styles.noteInput,
                    {
                      color: palette.primaryText,
                      backgroundColor: palette.pageBg,
                      borderColor: palette.separator,
                    },
                  ]}
                  multiline
                  placeholder="记下今天的心情或一件小事..."
                  placeholderTextColor={palette.mutedText}
                  value={draftNote}
                  onChangeText={setDraftNote}
                  onBlur={() => onUpdate((prev) => ({ ...prev, moodNote: draftNote.trim() }))}
                  textAlignVertical="top"
                />
              </View>
            )}

            {moduleKey === 'habits' && (
              <View>
                {HABIT_PRESETS.map((item, idx) => {
                  const checked = data.habitsDone.includes(item);
                  return (
                    <Pressable
                      key={item}
                      onPress={() => {
                        haptic.selection();
                        onUpdate((prev) => ({
                          ...prev,
                          habitsDone: toggleInList(prev.habitsDone, item),
                        }));
                      }}
                      style={[
                        idx < HABIT_PRESETS.length - 1 ? styles.row : styles.rowLast,
                        { borderBottomColor: palette.separator },
                      ]}
                    >
                      <Text style={[styles.rowLabel, font('400'), { color: palette.primaryText }]}>
                        {item}
                      </Text>
                      <View
                        style={[
                          styles.checkBadge,
                          {
                            backgroundColor: checked ? meta.color : 'transparent',
                            borderColor: checked ? meta.color : palette.separator,
                          },
                        ]}
                      >
                        {checked ? <SemanticIcon name="check" size={14} color="#ffffff" /> : null}
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            )}

            {moduleKey === 'medication' && (
              <View>
                {MED_PRESETS.map((item, idx) => {
                  const taken = data.medsTaken.includes(item);
                  return (
                    <Pressable
                      key={item}
                      onPress={() => {
                        haptic.selection();
                        onUpdate((prev) => ({
                          ...prev,
                          medsTaken: toggleInList(prev.medsTaken, item),
                        }));
                      }}
                      style={[
                        idx < MED_PRESETS.length - 1 ? styles.row : styles.rowLast,
                        { borderBottomColor: palette.separator },
                      ]}
                    >
                      <Text style={[styles.rowLabel, font('400'), { color: palette.primaryText }]}>
                        {item}
                      </Text>
                      <Text
                        style={[
                          styles.statusTag,
                          font('600'),
                          { color: taken ? meta.color : palette.secondaryText },
                        ]}
                      >
                        {taken ? '已服用 ✓' : '点击标记'}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            )}

            {moduleKey === 'cycle' && (
              <View>
                <Text style={[styles.subSectionLabel, font('600'), { color: palette.primaryText }]}>
                  周期阶段
                </Text>
                <View style={styles.chipWrap}>
                  {CYCLE_STATUS_OPTIONS.map((opt) => {
                    const active = data.cycleStatus === opt;
                    return (
                      <Pressable
                        key={opt}
                        onPress={() => {
                          haptic.selection();
                          onUpdate((prev) => ({ ...prev, cycleStatus: opt }));
                        }}
                        style={[
                          styles.chip,
                          {
                            backgroundColor: active ? meta.soft : palette.pageBg,
                            borderColor: active ? meta.color : palette.separator,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.chipText,
                            font(active ? '600' : '400'),
                            { color: active ? meta.color : palette.primaryText },
                          ]}
                        >
                          {opt}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>

                <Text style={[styles.subSectionLabel, font('600'), { color: palette.primaryText }]}>
                  今日症状
                </Text>
                <View style={styles.chipWrap}>
                  {CYCLE_SYMPTOMS.map((sym) => {
                    const active = data.cycleSymptoms.includes(sym);
                    return (
                      <Pressable
                        key={sym}
                        onPress={() => {
                          haptic.selection();
                          onUpdate((prev) => ({
                            ...prev,
                            cycleSymptoms: toggleInList(prev.cycleSymptoms, sym),
                          }));
                        }}
                        style={[
                          styles.chip,
                          {
                            backgroundColor: active ? meta.soft : palette.pageBg,
                            borderColor: active ? meta.color : palette.separator,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.chipText,
                            font(active ? '600' : '400'),
                            { color: active ? meta.color : palette.primaryText },
                          ]}
                        >
                          {sym}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            )}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  card: {
    width: '100%',
    maxWidth: 460,
    maxHeight: '82%',
    borderRadius: 22,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: 1,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  colorDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  headerTitle: {
    fontSize: 18,
  },
  closeBtn: {
    padding: 4,
  },
  doneText: {
    fontSize: 16,
  },
  body: {
    paddingHorizontal: 18,
    paddingBottom: 20,
  },
  subtitle: {
    marginTop: 12,
    marginBottom: 14,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 56,
    borderBottomWidth: 1,
  },
  rowLast: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 56,
  },
  rowLabel: {
    fontSize: 16,
  },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  stepBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepText: {
    fontSize: 18,
    lineHeight: 20,
  },
  stepVal: {
    fontSize: 16,
    minWidth: 84,
    textAlign: 'center',
  },
  numInput: {
    minWidth: 110,
    height: 38,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 12,
    fontSize: 15,
    textAlign: 'right',
  },
  chipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginBottom: 16,
  },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 18,
    borderWidth: 1,
  },
  chipText: {
    fontSize: 14,
  },
  noteInput: {
    minHeight: 96,
    borderRadius: 14,
    borderWidth: 1,
    padding: 12,
    fontSize: 15,
    lineHeight: 22,
    marginBottom: 16,
  },
  checkBadge: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  statusTag: {
    fontSize: 14,
  },
  subSectionLabel: {
    fontSize: 14,
    marginBottom: 8,
  },
});
