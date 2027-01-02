import React, { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Animated,
  Easing,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useReduceMotionPreference } from './GlassSurface';

export type AppleSpringModalVariant = 'dialog' | 'sheet';

export interface AppleSpringModalProps {
  visible: boolean;
  onClose: () => void;
  children: ReactNode;
  /** 'dialog'：居中果冻缩放弹起/缩回收起；'sheet'：底部顺滑弹性上滑/下滑收起 */
  variant?: AppleSpringModalVariant;
  /** 是否包裹 KeyboardAvoidingView（适合含输入框的弹窗） */
  avoidKeyboard?: boolean;
  /** 遮罩背景色，默认 rgba(0,0,0,0.38) */
  backdropColor?: string;
  /** 内容外层样式 */
  contentStyle?: StyleProp<ViewStyle>;
  /** 原生 Modal 完全退场卸载后的回调（用于 iOS 上安全连续拉起下一个 Modal 或系统相册） */
  onDismissed?: () => void;
}

/**
 * 全局苹果果冻弹性弹窗容器：
 * - 打开时遮罩柔和渐显，卡片按苹果弹簧物理曲线缩放/上滑进场；
 * - 关闭时先完整播放缩回/下滑退场动画后再卸载 Modal，彻底消除系统 fade 硬闪消失感；
 * - 全程原生线程驱动（useNativeDriver: true），60/120fps 零掉帧。
 */
const ALL_MODAL_ORIENTATIONS: (
  | 'portrait'
  | 'portrait-upside-down'
  | 'landscape'
  | 'landscape-left'
  | 'landscape-right'
)[] = ['portrait', 'portrait-upside-down', 'landscape', 'landscape-left', 'landscape-right'];

export default function AppleSpringModal({
  visible,
  onClose,
  children,
  variant = 'dialog',
  avoidKeyboard = false,
  backdropColor = 'rgba(0,0,0,0.38)',
  contentStyle,
  onDismissed,
}: AppleSpringModalProps) {
  const reduceMotion = useReduceMotionPreference();
  const [mounted, setMounted] = useState(visible);
  // 控制原生 Modal 的 visible 属性：退场动画结束后先置 false 触发 UIKit 真正 dismiss + onDismiss，
  // 彻底根治 iOS 18/26（含 iPhone 17 Pro）与 iPad 上连续弹出第二个 Modal/相册被 UIKit 静默丢弃的问题。
  const [nativeVisible, setNativeVisible] = useState(visible);
  const [backdropOpacity] = useState(() => new Animated.Value(0));
  const [cardOpacity] = useState(() => new Animated.Value(0));
  const [cardScale] = useState(() => new Animated.Value(variant === 'dialog' ? 0.9 : 1));
  const [cardTranslateY] = useState(() => new Animated.Value(variant === 'sheet' ? 240 : 18));

  const onDismissedRef = useRef(onDismissed);
  useEffect(() => {
    onDismissedRef.current = onDismissed;
  }, [onDismissed]);

  const dismissedSentRef = useRef(false);
  const dismissFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const finalizeAfterNativeDismiss = useCallback(() => {
    if (dismissFallbackTimerRef.current) {
      clearTimeout(dismissFallbackTimerRef.current);
      dismissFallbackTimerRef.current = null;
    }
    if (dismissedSentRef.current) return;
    dismissedSentRef.current = true;
    setMounted(false);
    // UIKit onDismiss 触发后再留 1 帧让 React 卸载旧 Modal 节点，确保后续相册/裁剪弹窗 100% 正常呈现
    setTimeout(() => {
      onDismissedRef.current?.();
    }, Platform.OS === 'ios' ? 40 : 16);
  }, []);

  useEffect(() => () => {
    if (dismissFallbackTimerRef.current) {
      clearTimeout(dismissFallbackTimerRef.current);
      dismissFallbackTimerRef.current = null;
    }
  }, []);

  const [prevVisible, setPrevVisible] = useState(visible);
  if (visible !== prevVisible) {
    setPrevVisible(visible);
    if (visible) {
      setMounted(true);
      setNativeVisible(true);
    }
  }

  useEffect(() => {
    if (visible) {
      dismissedSentRef.current = false;
      if (dismissFallbackTimerRef.current) {
        clearTimeout(dismissFallbackTimerRef.current);
        dismissFallbackTimerRef.current = null;
      }
      if (reduceMotion) {
        backdropOpacity.setValue(1);
        cardOpacity.setValue(1);
        cardScale.setValue(1);
        cardTranslateY.setValue(0);
        return undefined;
      }
      backdropOpacity.stopAnimation();
      cardOpacity.stopAnimation();
      cardScale.stopAnimation();
      cardTranslateY.stopAnimation();

      backdropOpacity.setValue(0);
      cardOpacity.setValue(0);
      cardScale.setValue(variant === 'dialog' ? 0.9 : 1);
      cardTranslateY.setValue(variant === 'sheet' ? 240 : 20);

      Animated.parallel([
        Animated.timing(backdropOpacity, {
          toValue: 1,
          duration: 210,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
        Animated.timing(cardOpacity, {
          toValue: 1,
          duration: 180,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
        Animated.spring(cardScale, {
          toValue: 1,
          damping: 17,
          stiffness: 260,
          mass: 0.82,
          useNativeDriver: true,
        }),
        Animated.spring(cardTranslateY, {
          toValue: 0,
          damping: variant === 'sheet' ? 21 : 18,
          stiffness: variant === 'sheet' ? 250 : 260,
          mass: 0.85,
          useNativeDriver: true,
        }),
      ]).start();
      return undefined;
    }

    if (!mounted) return undefined;
    let alive = true;
    const finishUnmount = () => {
      if (!alive) return;
      // 先将原生 Modal 的 visible 设为 false，让 iOS UIKit 完整走完 dismiss 并触发 onDismiss；
      // 同步设置安全兜底定时器，防止 Android 或极少数 iOS 场景下 onDismiss 未回调
      setNativeVisible(false);
      if (dismissFallbackTimerRef.current) clearTimeout(dismissFallbackTimerRef.current);
      dismissFallbackTimerRef.current = setTimeout(() => {
        finalizeAfterNativeDismiss();
      }, Platform.OS === 'ios' ? 360 : 32);
    };

    if (reduceMotion) {
      const t = setTimeout(finishUnmount, 0);
      return () => {
        alive = false;
        clearTimeout(t);
      };
    }

    Animated.parallel([
      Animated.timing(backdropOpacity, {
        toValue: 0,
        duration: 170,
        easing: Easing.in(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(cardOpacity, {
        toValue: 0,
        duration: 150,
        easing: Easing.in(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(cardScale, {
        toValue: variant === 'dialog' ? 0.92 : 1,
        duration: 165,
        easing: Easing.in(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(cardTranslateY, {
        toValue: variant === 'sheet' ? 220 : 14,
        duration: 170,
        easing: Easing.in(Easing.cubic),
        useNativeDriver: true,
      }),
    ]).start(() => {
      finishUnmount();
    });

    return () => {
      alive = false;
    };
  }, [visible, mounted, variant, reduceMotion, backdropOpacity, cardOpacity, cardScale, cardTranslateY, finalizeAfterNativeDismiss]);

  if (!mounted) return null;

  const body = (
    <>
      <Animated.View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          { backgroundColor: backdropColor, opacity: backdropOpacity },
        ]}
      />
      <Pressable
        pointerEvents={visible ? 'auto' : 'none'}
        style={[
          styles.backdropHit,
          variant === 'sheet' ? styles.sheetAlign : styles.dialogAlign,
        ]}
        onPress={onClose}
      >
        <Animated.View
          style={[
            styles.cardWrap,
            variant === 'sheet' ? styles.sheetWrap : styles.dialogWrap,
            contentStyle,
            {
              opacity: cardOpacity,
              transform: [{ translateY: cardTranslateY }, { scale: cardScale }],
            },
          ]}
        >
          <Pressable onPress={() => {}}>{children}</Pressable>
        </Animated.View>
      </Pressable>
    </>
  );

  return (
    <Modal
      visible={nativeVisible}
      transparent
      presentationStyle="overFullScreen"
      supportedOrientations={ALL_MODAL_ORIENTATIONS}
      animationType="none"
      statusBarTranslucent
      navigationBarTranslucent
      onDismiss={finalizeAfterNativeDismiss}
      onRequestClose={onClose}
    >
      {avoidKeyboard ? (
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={styles.flex}
        >
          {body}
        </KeyboardAvoidingView>
      ) : (
        body
      )}
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  backdropHit: {
    flex: 1,
  },
  dialogAlign: {
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 24,
  },
  sheetAlign: {
    justifyContent: 'flex-end',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingBottom: 24,
  },
  cardWrap: {
    width: '100%',
  },
  dialogWrap: {
    maxWidth: 380,
  },
  sheetWrap: {
    maxWidth: 460,
  },
});
