import React, { useState } from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import { useAppTheme } from '../../context/ThemeContext';
import { useHealthData } from '../../hooks/useHealthData';
import SettingsPage, { Group, GroupTitle } from '../../components/settings/SettingsPage';
import SemanticIcon from '../../components/ui/SemanticIcon';
import { useSharedTypography } from '../../components/ui/sharedTypography';
import { profileColors, profileType } from '../../components/profile/profileDesign';

// 🔒 安全审计 #18：首页寄语长度上限（与数据库 profiles_motto_length_check 保持一致）
const MOTTO_MAX = 50;

export default function HealthSettingsScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? profileColors.dark : profileColors.light;
  const font = useSharedTypography();
  const { maxWater, updateMaxWater, motto, updateMotto, mealGuides, updateMealGuide, resetToday } =
    useHealthData()!;

  const [localMotto, setLocalMotto] = useState(motto);
  const [editingMeal, setEditingMeal] = useState<string | null>(null);
  const [tempMealText, setTempMealText] = useState<string | undefined>('');

  const handleAdjustWater = (delta: number) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    updateMaxWater(Math.max(500, Math.min(5000, maxWater + delta)));
  };

  const handleSaveMotto = () => {
    const next = localMotto.trim();
    if (next.length > MOTTO_MAX) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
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
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  };

  const handleResetToday = () => {
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    Alert.alert('重置今日打卡数据', '将清空今天的饮水与三餐打卡记录，此操作不可恢复。', [
      { text: '取消', style: 'cancel' },
      {
        text: '重置',
        style: 'destructive',
        onPress: () => {
          resetToday();
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        },
      },
    ]);
  };

  const isMottoOverLimit = localMotto.trim().length > MOTTO_MAX;

  return (
    <SettingsPage title="健康设置">
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <GroupTitle style={styles.firstTitle}>基础目标</GroupTitle>
        <Group>
          <View style={styles.customRow}>
            <Text style={[profileType.rowTitle, font('400'), { color: palette.primaryText }]}>
              饮水目标
            </Text>
            <View style={styles.stepper}>
              <Pressable
                style={({ pressed }) => [
                  styles.stepBtn,
                  { backgroundColor: palette.pageBg },
                  pressed && styles.pressed,
                ]}
                onPress={() => handleAdjustWater(-100)}
                accessibilityRole="button"
                accessibilityLabel="减少饮水目标 100 毫升"
              >
                <Text style={[styles.stepBtnText, font('600'), { color: palette.accent }]}>−</Text>
              </Pressable>
              <Text style={[styles.stepValue, font('600'), { color: palette.primaryText }]}>
                {maxWater} mL
              </Text>
              <Pressable
                style={({ pressed }) => [
                  styles.stepBtn,
                  { backgroundColor: palette.pageBg },
                  pressed && styles.pressed,
                ]}
                onPress={() => handleAdjustWater(100)}
                accessibilityRole="button"
                accessibilityLabel="增加饮水目标 100 毫升"
              >
                <SemanticIcon name="add" size={16} color={palette.accent} />
              </Pressable>
            </View>
          </View>
        </Group>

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
          {['早餐', '午餐', '晚餐'].map((meal, index) => (
            <View key={meal} style={styles.rowWrap}>
              <Pressable
                style={({ pressed }) => [
                  styles.mealRow,
                  index < 2 && {
                    borderBottomWidth: StyleSheet.hairlineWidth,
                    borderBottomColor: palette.separator,
                  },
                  pressed && styles.pressed,
                ]}
                onPress={() => openMealEditor(meal)}
                accessibilityRole="button"
                accessibilityLabel={`编辑${meal}食谱`}
              >
                <Text style={[profileType.rowTitle, font('400'), { color: palette.primaryText }]}>
                  {meal}
                </Text>
                <View style={styles.rowRight}>
                  <Text style={[profileType.rowValue, font('400'), { color: palette.secondaryText }]}>
                    编辑内容
                  </Text>
                  <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
                </View>
              </Pressable>
            </View>
          ))}
        </Group>

        <Group style={styles.resetGroup}>
          <Pressable
            style={({ pressed }) => [styles.resetRow, pressed && styles.pressed]}
            onPress={handleResetToday}
            accessibilityRole="button"
            accessibilityLabel="重置今日打卡数据"
          >
            <Text style={[profileType.rowTitle, font('500'), { color: palette.danger }]}>
              重置今日打卡数据
            </Text>
          </Pressable>
        </Group>
      </KeyboardAvoidingView>

      <Modal
        visible={Boolean(editingMeal)}
        transparent
        animationType="fade"
        onRequestClose={() => setEditingMeal(null)}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={styles.modalOverlay}
        >
          <View style={[styles.editorCard, { backgroundColor: palette.cardBg }]}>
            <View style={[styles.editorHeader, { borderBottomColor: palette.separator }]}>
              <TouchableOpacity onPress={() => setEditingMeal(null)} style={styles.editorBtn}>
                <Text style={[styles.editorBtnText, { color: palette.secondaryText }]}>取消</Text>
              </TouchableOpacity>
              <Text style={[styles.editorTitle, font('600'), { color: palette.primaryText }]}>
                编辑{editingMeal}
              </Text>
              <TouchableOpacity onPress={saveMealEditor} style={styles.editorBtn}>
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
        </KeyboardAvoidingView>
      </Modal>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  firstTitle: { marginTop: 4 },
  customRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    minHeight: 56,
    paddingHorizontal: 16,
  },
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
  resetGroup: { marginTop: 24 },
  resetRow: {
    minHeight: 56,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: { opacity: 0.68 },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  editorCard: {
    width: '100%',
    maxWidth: 420,
    borderRadius: 22,
    overflow: 'hidden',
  },
  editorHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  editorBtn: { padding: 8 },
  editorBtnText: { fontSize: 16 },
  editorTitle: { fontSize: 17 },
  editorSave: { fontSize: 16 },
  editorInput: { height: 200, fontSize: 16, lineHeight: 24, padding: 16 },
});
