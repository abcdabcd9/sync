import type { GestureResponderEvent } from 'react-native';
import React, { useRef, useEffect, useMemo, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  Animated,
  Modal,
  TextInput,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import { useAppTheme } from '../context/ThemeContext';
import { haptic } from '../constants/haptics';
import SemanticIcon from './ui/SemanticIcon';
import { useSharedTypography } from './ui/sharedTypography';
import { healthColors } from './health/healthDesign';

const GOAL_STEP_ML = 100;
const GOAL_MIN_ML = 100;
const GOAL_MAX_ML = 5000;

export interface WaterProgressProps {
  waterAmount: number;
  maxWater: number;
  onSetWater: (amount: number) => void;
  setScrollEnabled: (enabled: boolean) => void;
  onMaxWaterChange?: (amount: number) => void;
}

export default function WaterProgress({
  waterAmount,
  maxWater,
  onSetWater,
  setScrollEnabled,
  onMaxWaterChange,
}: WaterProgressProps) {
  const { isDark } = useAppTheme();
  const palette = isDark ? healthColors.dark : healthColors.light;
  const font = useSharedTypography();
  const safeMaxWater = Math.max(1, maxWater || 1800);
  const ratio = Math.min(1, Math.max(0, waterAmount / safeMaxWater));
  const done = waterAmount >= safeMaxWater;

  const [animatedRatio] = useState(() => new Animated.Value(ratio));
  const [knobOpacity] = useState(() => new Animated.Value(1));
  const isDraggingRef = useRef(false);

  useEffect(() => {
    if (isDraggingRef.current) {
      Animated.timing(animatedRatio, { toValue: ratio, duration: 0, useNativeDriver: false }).start();
    } else {
      Animated.spring(animatedRatio, { toValue: ratio, friction: 7, tension: 50, useNativeDriver: false }).start();
    }
  }, [ratio, animatedRatio]);

  const animatedPercentage = useMemo(
    () =>
      animatedRatio.interpolate({
        inputRange: [0, 1],
        outputRange: ['0%', '100%'],
        extrapolate: 'clamp',
      }),
    [animatedRatio],
  );

  const trackWidthRef = useRef(0);
  const initialTouchXRef = useRef(0);
  const initialPageXRef = useRef(0);
  const maxWaterRef = useRef(safeMaxWater);
  useEffect(() => {
    maxWaterRef.current = safeMaxWater;
  }, [safeMaxWater]);

  const actionsRef = useRef({ onSetWater, onMaxWaterChange });
  useEffect(() => {
    actionsRef.current = { onSetWater, onMaxWaterChange };
  }, [onSetWater, onMaxWaterChange]);

  const handleTrackGrant = (evt: GestureResponderEvent) => {
    isDraggingRef.current = true;
    setScrollEnabled(false);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    Animated.timing(knobOpacity, { toValue: 0.45, duration: 100, useNativeDriver: false }).start();
    initialTouchXRef.current = evt.nativeEvent.locationX;
    initialPageXRef.current = evt.nativeEvent.pageX;
    if (trackWidthRef.current > 0) {
      const nextRatio = Math.min(1, Math.max(0, initialTouchXRef.current / trackWidthRef.current));
      actionsRef.current.onSetWater(Math.round(nextRatio * maxWaterRef.current));
    }
  };

  const handleTrackMove = (evt: GestureResponderEvent) => {
    if (trackWidthRef.current > 0) {
      const dx = evt.nativeEvent.pageX - initialPageXRef.current;
      const currentX = initialTouchXRef.current + dx;
      const nextRatio = Math.min(1, Math.max(0, currentX / trackWidthRef.current));
      actionsRef.current.onSetWater(Math.round(nextRatio * maxWaterRef.current));
    }
  };

  const handleTrackRelease = () => {
    isDraggingRef.current = false;
    setScrollEnabled(true);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    Animated.timing(knobOpacity, { toValue: 1, duration: 150, useNativeDriver: false }).start();
  };

  const handleTrackTerminate = () => {
    isDraggingRef.current = false;
    setScrollEnabled(true);
    Animated.timing(knobOpacity, { toValue: 1, duration: 150, useNativeDriver: false }).start();
  };

  const changeGoal = (direction: -1 | 1) => {
    const next = Math.max(
      GOAL_MIN_ML,
      Math.min(GOAL_MAX_ML, maxWaterRef.current + direction * GOAL_STEP_ML),
    );
    if (next === maxWaterRef.current) return;
    maxWaterRef.current = next;
    haptic.light();
    actionsRef.current.onMaxWaterChange?.(next);
  };

  const [inputVisible, setInputVisible] = useState(false);
  const [inputText, setInputText] = useState('');

  const openInput = () => {
    haptic.light();
    setInputText(String(waterAmount));
    setInputVisible(true);
  };

  const closeInput = () => setInputVisible(false);

  const submitInput = () => {
    const parsed = parseInt(inputText, 10);
    if (!Number.isFinite(parsed)) {
      closeInput();
      return;
    }
    actionsRef.current.onSetWater(parsed);
    haptic.success();
    closeInput();
  };

  const prevDoneRef = useRef(done);
  useEffect(() => {
    if (done && !prevDoneRef.current) haptic.selection();
    prevDoneRef.current = done;
  }, [done]);

  const activeColor = done ? palette.streak : palette.water;

  return (
    <View style={[styles.card, { backgroundColor: palette.cardBg }]}>
      <View style={styles.header}>
        <View>
          <Pressable
            style={({ pressed }) => [styles.amountRow, pressed && styles.pressed]}
            onPress={openInput}
            accessibilityRole="button"
            accessibilityLabel={`当前饮水 ${waterAmount} 毫升，点击可手动输入`}
          >
            <Text style={[styles.amount, font('700'), { color: palette.primaryText }]}>
              {waterAmount}
            </Text>
            <Text style={[styles.unit, font('500'), { color: palette.secondaryText }]}>mL</Text>
          </Pressable>
          <Text style={[styles.subtitle, font('400'), { color: palette.secondaryText }]}>
            每日目标 {maxWater} mL（点击数值精确输入）
          </Text>
        </View>

        <View style={styles.actions}>
          <Pressable
            style={({ pressed }) => [
              styles.button,
              { backgroundColor: palette.trackBg },
              pressed && styles.pressed,
            ]}
            onPress={() => changeGoal(-1)}
            accessibilityRole="button"
            accessibilityLabel="目标水量减少 100 毫升"
          >
            <Text style={[styles.minusSign, font('600'), { color: palette.water }]}>−</Text>
          </Pressable>
          <Pressable
            style={({ pressed }) => [
              styles.button,
              { backgroundColor: palette.trackBg },
              pressed && styles.pressed,
            ]}
            onPress={() => changeGoal(1)}
            accessibilityRole="button"
            accessibilityLabel="目标水量增加 100 毫升"
          >
            <SemanticIcon name="add" size={18} color={palette.water} />
          </Pressable>
        </View>
      </View>

      <View style={styles.trackContainer}>
        <View
          style={[styles.track, { backgroundColor: palette.trackBg }]}
          onLayout={(e) => {
            trackWidthRef.current = e.nativeEvent.layout.width;
          }}
          pointerEvents="none"
        >
          <Animated.View
            style={[styles.fill, { width: animatedPercentage, backgroundColor: activeColor }]}
          />
          <Animated.View
            style={[
              styles.knob,
              {
                left: animatedPercentage,
                backgroundColor: palette.cardBg,
                borderColor: activeColor,
                opacity: knobOpacity,
              },
            ]}
          />
        </View>
        <View
          style={styles.trackHitbox}
          onStartShouldSetResponder={() => true}
          onMoveShouldSetResponder={() => true}
          onResponderGrant={handleTrackGrant}
          onResponderMove={handleTrackMove}
          onResponderRelease={handleTrackRelease}
          onResponderTerminate={handleTrackTerminate}
        />
      </View>

      <Modal
        visible={inputVisible}
        transparent
        animationType="fade"
        statusBarTranslucent
        navigationBarTranslucent
        supportedOrientations={['portrait', 'portrait-upside-down', 'landscape', 'landscape-left', 'landscape-right']}
        onRequestClose={closeInput}
      >
        <KeyboardAvoidingView
          style={styles.modalOverlay}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <View style={[styles.modalCard, { backgroundColor: palette.cardBg }]}>
            <Text style={[styles.modalTitle, font('600'), { color: palette.primaryText }]}>
              设置饮水量
            </Text>
            <Text style={[styles.modalHint, font('400'), { color: palette.secondaryText }]}>
              范围 0 ~ {safeMaxWater} mL
            </Text>
            <View style={[styles.modalInputRow, { backgroundColor: palette.pageBg }]}>
              <TextInput
                style={[styles.modalInput, font('700'), { color: palette.primaryText }]}
                value={inputText}
                onChangeText={(t) => setInputText(t.replace(/[^0-9]/g, ''))}
                keyboardType="number-pad"
                maxLength={5}
                autoFocus
                selectTextOnFocus
                returnKeyType="done"
                onSubmitEditing={submitInput}
                placeholder="0"
                placeholderTextColor={palette.mutedText}
              />
              <Text style={[styles.modalUnit, font('500'), { color: palette.secondaryText }]}>mL</Text>
            </View>
            <View style={styles.modalActions}>
              <Pressable
                style={({ pressed }) => [
                  styles.modalBtn,
                  { backgroundColor: palette.pageBg },
                  pressed && styles.pressed,
                ]}
                onPress={closeInput}
              >
                <Text style={[styles.modalBtnText, font('600'), { color: palette.secondaryText }]}>
                  取消
                </Text>
              </Pressable>
              <Pressable
                style={({ pressed }) => [
                  styles.modalBtn,
                  { backgroundColor: palette.accent },
                  pressed && styles.pressed,
                ]}
                onPress={submitInput}
              >
                <Text style={[styles.modalBtnText, font('600'), { color: '#ffffff' }]}>确定</Text>
              </Pressable>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 20, padding: 18 },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: 22,
    gap: 12,
  },
  amountRow: { flexDirection: 'row', alignItems: 'flex-end', minWidth: 120 },
  amount: { fontSize: 30, lineHeight: 36, paddingRight: 4 },
  unit: { fontSize: 16, marginBottom: 4 },
  subtitle: { fontSize: 12, marginTop: 4 },
  actions: { flexDirection: 'row', gap: 8 },
  button: {
    width: 38,
    height: 38,
    borderRadius: 19,
    justifyContent: 'center',
    alignItems: 'center',
  },
  minusSign: { fontSize: 20, lineHeight: 22 },
  trackContainer: { position: 'relative', paddingVertical: 16, marginVertical: -16, justifyContent: 'center' },
  track: { height: 12, borderRadius: 6, justifyContent: 'center' },
  trackHitbox: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0 },
  fill: { height: '100%', borderRadius: 6 },
  knob: { position: 'absolute', width: 24, height: 24, borderRadius: 12, borderWidth: 4, marginLeft: -12 },
  pressed: Platform.OS === 'ios' ? { opacity: 0.7 } : {},
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 32,
  },
  modalCard: {
    width: '100%',
    maxWidth: 320,
    borderRadius: 22,
    padding: 20,
  },
  modalTitle: { fontSize: 17, marginBottom: 4 },
  modalHint: { fontSize: 12, marginBottom: 14 },
  modalInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 14,
    paddingHorizontal: 14,
    height: 52,
  },
  modalInput: { flex: 1, fontSize: 24, padding: 0 },
  modalUnit: { fontSize: 15, marginLeft: 6 },
  modalActions: { flexDirection: 'row', gap: 10, marginTop: 18 },
  modalBtn: { flex: 1, height: 44, borderRadius: 14, justifyContent: 'center', alignItems: 'center' },
  modalBtnText: { fontSize: 15 },
});
