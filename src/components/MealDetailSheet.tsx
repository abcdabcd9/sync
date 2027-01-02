import React, { useEffect, useRef, useState } from 'react';
import { Modal, View, Text, StyleSheet, TouchableOpacity, Pressable, Animated, Platform } from 'react-native';
import { useAppTheme } from '../context/ThemeContext';
import { useHealthData } from '../hooks/useHealthData';
import { SPRING, DURATION } from '../constants/motion';
import { haptic } from '../constants/haptics';
import { healthColors } from './health/healthDesign';

interface MealDetailSheetProps {
  meal: string | null;
  sessionOwnerKey: string;
  selectionId: number | null;
  checked?: boolean;
  onClose: () => void;
  onConfirm: () => void;
  onUndo: () => void;
}

type MealSelection = Pick<MealDetailSheetProps, 'meal' | 'selectionId'>;
type ClosingSelection = Omit<MealSelection, 'meal'> & { sessionOwnerKey: string | null };

export default function MealDetailSheet({
  meal,
  // 🛡️ FINAL-03 / FINAL-04：sessionOwnerKey 是「当前认证身份」（userId::authEpoch），
  //    由 Provider 的 currentOwnerKey 提供，**不**随 selectedMeal 变 null。
  //    旧实现误把 selectedMealOwnerKey（选中态所属身份，关闭后为 null）当作当前身份，
  //    导致正常关闭被误判为「身份失效」→ 退出动画被截断（FINAL-03）；
  //    切号后 selectedMeal 仍保留旧对象 → ownerKey 仍是旧身份 → 旧弹窗继续可见（FINAL-04）。
  sessionOwnerKey,
  // 🛡️ 当前选择实例 id：同账号连续打开同一餐次时 sessionOwnerKey 不变，
  //    必须靠 selectionId 区分不同实例，否则旧关闭动画会误关新实例。
  selectionId,
  checked,
  onClose,
  onConfirm,
  onUndo,
}: MealDetailSheetProps) {
  const { isDark } = useAppTheme();
  const palette = isDark ? healthColors.dark : healthColors.light;
  const { mealGuides } = useHealthData()!; // This sheet is rendered below HealthProvider.
  
  const [isVisible, setIsVisible] = useState(false);
  const [internalMeal, setInternalMeal] = useState<string | null>(null);

  const [scaleAnim] = useState(() => new Animated.Value(0.9));
  const [opacityAnim] = useState(() => new Animated.Value(0));

  // 🛡️ Round 4A 收尾 / R4A-02（修复 2）：打开会话令牌。
  //    每次「打开」自增，关闭动画的完成回调捕获启动时的令牌；
  //    回调执行时若令牌已变（期间发生了新的打开 / 身份切换），则整体丢弃，
  //    绝不关闭新弹窗、绝不改写新会话内部状态。
  //    注意：不能用餐次字符串判断身份——不同会话可以打开同一餐次。
  const openTokenRef = useRef(0);

  // 🛡️ Round 4A 最终封版 / FINAL-03 + FINAL-04：**合法用户主动关闭**标记（state，非 ref）。
  //    问题：撤销打卡 / 确认打卡 会先调用 onUndo/onConfirm，Provider 侧同步把
  //    selectedMeal 置 null → meal 变 null → modalVisible 立刻 false，退出动画被截断。
  //    解决：handleClose 启动退出动画时记录「本次关闭所属的**当前认证身份** + 选择实例」，
  //    动画完成回调里复位。渲染期派生改为：
  //      (isVisible && !!meal) ||
  //      (closing !== null && closing.sessionOwnerKey === sessionOwnerKey &&
  //       closing.selectionId === selectionId)
  //      - 合法关闭：sessionOwnerKey 不变（它是当前身份，不随 meal 变 null）→ 动画期间保持可见；
  //      - 身份失效：切号 / 登出 → sessionOwnerKey 变化 → 当帧即隐藏（FINAL-04）；
  //      - 同账号重开同一餐次：sessionOwnerKey 不变但 selectionId 变化 → 旧动画失效。
  //    ⚠️ 关键：绝不能再用 selectedMealOwnerKey 判断——它在关闭后就是 null，
  //       会把「合法关闭」误判为「身份失效」（FINAL-03 的根因）。
  //    ⚠️ 必须用 state 而非 ref：ref 在渲染期读取会被 react-hooks/refs 判定为违规，
  //       且 ref 变更不触发重渲染，无法保证 Modal 在动画期间保持可见。
  const [trackedOpen, setTrackedOpen] = useState<MealSelection>({ meal: null, selectionId: null });
  const [closing, setClosing] = useState<ClosingSelection | null>(null);

  // 渲染期同步「新打开」与「身份/实例失效」状态，避免 effect 内同步 setState 造成级联渲染：
  // - 新打开（meal 非空且与上次打开不同）：当帧即置 isVisible=true、清掉旧 closing、更新展示餐次；
  // - 身份失效（meal 变 null 且 closing 与当前身份/实例不匹配）：当帧即隐藏并清空餐次。
  const closingMatchesCurrent =
    closing !== null &&
    closing.sessionOwnerKey === sessionOwnerKey &&
    (selectionId == null || closing.selectionId === selectionId);

  if (meal && (trackedOpen.meal !== meal || trackedOpen.selectionId !== selectionId)) {
    setTrackedOpen({ meal, selectionId });
    if (closing !== null) setClosing(null);
    if (internalMeal !== meal) setInternalMeal(meal);
    if (!isVisible) setIsVisible(true);
  } else if (!meal && (trackedOpen.meal !== null || trackedOpen.selectionId !== null)) {
    setTrackedOpen({ meal: null, selectionId: null });
    if (!closingMatchesCurrent) {
      if (isVisible) setIsVisible(false);
      if (internalMeal !== null) setInternalMeal(null);
    }
  } else if (!meal && !closingMatchesCurrent && (isVisible || internalMeal !== null)) {
    if (isVisible) setIsVisible(false);
    if (internalMeal !== null) setInternalMeal(null);
  }

  const modalVisible = (isVisible && !!meal) || closingMatchesCurrent;

  const lastOpenRef = useRef<MealSelection>({ meal: null, selectionId: null });

  // 副作用仅负责推进 openTokenRef 与启动入场动画（不再在 effect 内同步 setState）
  useEffect(() => {
    if (meal) {
      const prev = lastOpenRef.current;
      const isNewOpen = prev.meal !== meal || prev.selectionId !== selectionId;
      if (!isNewOpen) return;
      lastOpenRef.current = { meal, selectionId };
      openTokenRef.current += 1;
      Animated.parallel([
        Animated.spring(scaleAnim, { ...SPRING.bouncy, toValue: 1, useNativeDriver: true }),
        Animated.timing(opacityAnim, { toValue: 1, duration: DURATION.fast, useNativeDriver: true })
      ]).start();
      return;
    }
    lastOpenRef.current = { meal: null, selectionId: null };
    if (!closingMatchesCurrent) {
      openTokenRef.current += 1;
    }
  }, [meal, selectionId, scaleAnim, opacityAnim, closingMatchesCurrent]);

  const handleClose = () => {
    // 捕获本次关闭所属的会话令牌
    const tokenAtClose = openTokenRef.current;
    // 标记「本次是合法用户主动关闭」并记录所属**当前认证身份** + 选择实例 →
    // 退出动画期间即使 meal 已 null 也保持可见；
    // 但身份切换（sessionOwnerKey 变化）或新实例（selectionId 变化）时该标记自动失效。
    setClosing({ sessionOwnerKey: sessionOwnerKey ?? null, selectionId: selectionId ?? null });
    Animated.parallel([
      // 强制统一：全部使用 useNativeDriver: true，绝不越界
      Animated.spring(scaleAnim, { ...SPRING.bouncy, toValue: 0.9, useNativeDriver: true }),
      Animated.timing(opacityAnim, { toValue: 0, duration: DURATION.fast, useNativeDriver: true })
    ]).start(({ finished }) => {
      // 🛡️ 修复 2：动画被新打开动画取代（finished=false）或期间令牌已变，
      //    说明这是「旧会话的迟到回调」，必须整体丢弃。
      if (!finished) return;
      if (tokenAtClose !== openTokenRef.current) return;
      setClosing(null);
      setIsVisible(false);
      onClose();
    });
  };

  const handleAction = () => {
    if (checked) {
      haptic.warning();
      onUndo();
    } else {
      haptic.success();
      onConfirm();
    }
    handleClose();
  };

  const guideText = internalMeal && mealGuides ? mealGuides[internalMeal] : '';
  const lines = guideText ? guideText.split('\n').filter(line => line.trim() !== '') : [];
  const rule = lines.length > 0 ? lines[0] : '暂无饮食建议';
  const bullets = lines.slice(1);

  return (
    <Modal
      visible={modalVisible}
      transparent
      animationType="none"
      statusBarTranslucent
      navigationBarTranslucent
      supportedOrientations={['portrait', 'portrait-upside-down', 'landscape', 'landscape-left', 'landscape-right']}
      onRequestClose={handleClose}
    >
      {/* 巧妙修复：直接对带有深色背景的父容器应用 opacity 动画，完美兼容 Native Driver */}
      <Animated.View style={[styles.overlay, { opacity: opacityAnim }]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={handleClose} />
        
        <Animated.View 
          style={[
            styles.card, 
            { backgroundColor: palette.cardBg, transform: [{ scale: scaleAnim }] }
          ]} 
        >
          <Pressable onPress={(e) => e.stopPropagation()}>
            <Text style={[styles.title, { color: palette.primaryText }]}>{internalMeal} 饮食建议</Text>
            
            <View style={[styles.guideBox, { backgroundColor: palette.pageBg }]}>
              <Text style={[styles.rule, { color: palette.accent }]}>{rule}</Text>
              
              {bullets.length > 0 ? bullets.map((line, index) => (
                <Text key={index} style={[styles.line, { color: palette.primaryText }]}>{line}</Text>
              )) : (
                <Text style={[styles.line, { color: palette.secondaryText, textAlign: 'center' }]}>
                  请前往“我的 - 偏好设置”定制专属食谱
                </Text>
              )}
            </View>

            <TouchableOpacity
              activeOpacity={Platform.OS === 'android' ? 1 : 0.75}
              style={[styles.actionBtn, { backgroundColor: checked ? palette.pageBg : palette.accent }]}
              onPress={handleAction}
            >
              <Text style={[styles.actionText, { color: checked ? palette.accent : '#FFFFFF' }]}>
                {checked ? '撤销打卡' : '确认打卡'}
              </Text>
            </TouchableOpacity>
          </Pressable>
        </Animated.View>
        
      </Animated.View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { 
    flex: 1, 
    backgroundColor: 'rgba(0,0,0,0.45)', // 静态背景色移至此处
    justifyContent: 'center', 
    alignItems: 'center', 
    padding: 24 
  },
  card: { 
    width: '100%', 
    maxWidth: 400,
    borderRadius: 24, 
    padding: 24, 
    ...Platform.select({
      ios: {
        shadowColor: '#000', 
        shadowOffset: { width: 0, height: 12 }, 
        shadowOpacity: 0.2, 
        shadowRadius: 24, 
      },
      android: {
        elevation: 0, 
      }
    })
  },
  title: { fontSize: 22, fontWeight: '700', letterSpacing: 0.35, marginBottom: 20, textAlign: 'center' },
  guideBox: { padding: 16, borderRadius: 12, marginBottom: 24 },
  rule: { fontSize: 16, fontWeight: '600', marginBottom: 12 },
  line: { fontSize: 14, lineHeight: 24, letterSpacing: -0.24, marginBottom: 4 },
  actionBtn: { height: 50, borderRadius: 14, justifyContent: 'center', alignItems: 'center' },
  actionText: { fontSize: 17, fontWeight: '600', letterSpacing: -0.41 },
});