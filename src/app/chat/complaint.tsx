import type { ComplaintParams } from '../../types/navigation';
import React, { useEffect, useRef, useState } from 'react';
import { Platform, Alert, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';

import { useAppTheme } from '../../context/ThemeContext';
import { useAuth } from '../../hooks/useAuth';
import { api } from '../../../convex/_generated/api';
import type { Id } from '../../../convex/_generated/dataModel';
import { convexClient } from '../../services/convex';
import { enqueueOutboxOp } from '../../services/offlineOutbox';
import { haptic } from '../../constants/haptics';
import ChatSubPageFrame from '../../components/chat/ChatSubPageFrame';
import { chatColors, chatType } from '../../components/chat/chatDesign';
import SemanticIcon from '../../components/ui/SemanticIcon';
import { useSharedTypography } from '../../components/ui/sharedTypography';

// params: targetId, targetName, scope ('chat' | 'friend')
// 投诉（L3 独立页）
const REASONS = [
  { key: 'harass', label: '骚扰 / 辱骂' },
  { key: 'fraud', label: '欺诈 / 诈骗' },
  { key: 'porn', label: '色情 / 违法内容' },
  { key: 'spam', label: '垃圾广告 / 刷屏' },
  { key: 'other', label: '其他违规行为' },
] as const;

export default function ComplaintScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? chatColors.dark : chatColors.light;
  const font = useSharedTypography();
  const router = useRouter();
  const { user } = useAuth()!; // The chat routes are mounted inside AuthProvider.
  const { targetId, targetName, scope } = useLocalSearchParams<Partial<ComplaintParams>>();

  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const mountedRef = useRef(true);
  useEffect(() => () => {
    mountedRef.current = false;
  }, []);

  const handleSubmit = async () => {
    if (!selected) {
      haptic.warning();
      Alert.alert('请选择原因', '请先选择一条投诉原因。');
      return;
    }
    if (!user?.id || !targetId) {
      haptic.error();
      Alert.alert('无法提交', '缺少投诉对象或登录信息，请返回重试。');
      return;
    }
    const reasonLabel = REASONS.find((r) => r.key === selected)?.label || selected;
    const reasonText = `${scope || 'chat'}:${reasonLabel}`;
    const trimmedDetail = detail.trim() || undefined;

    // 离线优先：断网时直接入队 offlineOutbox，联网后自动提交，零阻塞零报错
    if (!convexClient || !convexClient.connectionState().isWebSocketConnected) {
      enqueueOutboxOp(user.id, {
        kind: 'social.submitComplaint',
        payload: {
          targetUserId: String(targetId),
          reason: reasonText,
          detail: trimmedDetail,
        },
      });
      haptic.success();
      Alert.alert('已记录', '当前处于离线状态，恢复网络后将自动为你提交投诉。', [
        { text: '好的', onPress: () => router.back() },
      ]);
      return;
    }
    haptic.medium();
    setSubmitting(true);
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      await Promise.race([
        convexClient.mutation(api.social.submitComplaint, {
          targetUserId: targetId as Id<'users'>,
          reason: reasonText,
          detail: trimmedDetail,
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('COMPLAINT_TIMEOUT')), 10_000);
        }),
      ]);
      if (!mountedRef.current) return;
      haptic.success();
      Alert.alert('已提交', '感谢你的反馈，我们会在 24 小时内核实处理。', [
        { text: '好的', onPress: () => router.back() },
      ]);
    } catch {
      enqueueOutboxOp(user.id, {
        kind: 'social.submitComplaint',
        payload: {
          targetUserId: String(targetId),
          reason: reasonText,
          detail: trimmedDetail,
        },
      });
      if (!mountedRef.current) return;
      haptic.success();
      Alert.alert('已暂存', '网络波动，已为你暂存投诉，恢复连接后将自动提交。', [
        { text: '好的', onPress: () => router.back() },
      ]);
    } finally {
      if (timer) clearTimeout(timer);
      if (mountedRef.current) setSubmitting(false);
    }
  };

  return (
    <ChatSubPageFrame dark={isDark} title="投诉">
      <Text style={[chatType.sectionTitle, font('700'), styles.sectionHeadingFirst, { color: palette.primaryText }]}>
        {targetName ? `投诉「${targetName}」` : '选择投诉原因'}
      </Text>
      <View style={[styles.groupCard, { backgroundColor: palette.cardBg }]}>
        {REASONS.map((opt, index) => {
          const active = opt.key === selected;
          const isLast = index === REASONS.length - 1;
          return (
            <Pressable
              key={opt.key}
              style={({ pressed }) => [
                styles.row,
                !isLast && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: palette.rowSeparator },
                pressed && styles.pressed,
              ]}
              onPress={() => {
                haptic.selection();
                setSelected(opt.key);
              }}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              accessibilityLabel={opt.label}
            >
              <Text style={[chatType.rowTitle, font('400'), { color: palette.primaryText }]}>
                {opt.label}
              </Text>
              {active ? <SemanticIcon name="check" size={18} color={palette.accent} /> : null}
            </Pressable>
          );
        })}
      </View>

      <Text style={[chatType.sectionTitle, font('700'), styles.sectionHeading, { color: palette.primaryText }]}>
        补充说明（选填）
      </Text>
      <View style={[styles.groupCard, styles.detailCard, { backgroundColor: palette.cardBg }]}>
        <TextInput
          style={[styles.detailInput, font('400'), { color: palette.primaryText }]}
          placeholder="描述具体情况，有助于我们更快处理"
          placeholderTextColor={palette.mutedText}
          value={detail}
          onChangeText={setDetail}
          multiline
          maxLength={300}
          textAlignVertical="top"
        />
        <Text style={[chatType.timestamp, font('400'), styles.counter, { color: palette.mutedText }]}>
          {detail.length}/300
        </Text>
      </View>

      <Pressable
        style={({ pressed }) => [
          styles.submitBtn,
          { backgroundColor: palette.danger, opacity: submitting ? 0.55 : pressed && Platform.OS === 'ios' ? 0.85 : 1 },
        ]}
        onPress={handleSubmit}
        disabled={submitting}
        accessibilityRole="button"
        accessibilityLabel="提交投诉"
      >
        <Text style={[chatType.actionPill, font('600'), styles.submitText]}>
          {submitting ? '提交中...' : '提交投诉'}
        </Text>
      </Pressable>
    </ChatSubPageFrame>
  );
}

const styles = StyleSheet.create({
  sectionHeadingFirst: {
    marginTop: 4,
    marginBottom: 10,
  },
  sectionHeading: {
    marginTop: 20,
    marginBottom: 10,
  },
  groupCard: {
    borderRadius: 18,
    paddingHorizontal: 16,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 56,
    paddingVertical: 12,
  },
  detailCard: {
    paddingVertical: 14,
  },
  detailInput: {
    fontSize: 15,
    minHeight: 96,
    lineHeight: 22,
  },
  counter: {
    textAlign: 'right',
    marginTop: 6,
  },
  submitBtn: {
    height: 50,
    borderRadius: 25,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 24,
  },
  submitText: {
    color: '#ffffff',
  },
  pressed: Platform.OS === 'ios' ? { opacity: 0.68 } : {},
});
