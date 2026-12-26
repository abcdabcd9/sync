import React, { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';
import SemanticIcon from '../ui/SemanticIcon';
import { useSharedTypography } from '../ui/sharedTypography';

export interface SpeedBadgeHandle {
  show: (label?: string) => void;
  hide: () => void;
}

export interface SpeedBadgeHudProps {
  topOffset: number;
}

/**
 * 零重渲染长按 2× 倍速顶部提示胶囊（命令式 ref 驱动，与 GestureFeedbackHud 同架构）。
 * 触发与松手时完全不触发外层 CinemaScreen 的 React 重渲染，避免与 iOS AVPlayer 变速帧叠加卡顿。
 */
const SpeedBadgeHud = forwardRef<SpeedBadgeHandle, SpeedBadgeHudProps>(
  function SpeedBadgeHud({ topOffset }, ref) {
    const type = useSharedTypography();
    const [visible, setVisible] = useState(false);
    const [label, setLabel] = useState('2.0× 倍速播放中');
    const visibleRef = useRef(false);
    const hideAnimRef = useRef<Animated.CompositeAnimation | null>(null);
    const opacity = useRef(new Animated.Value(0)).current;

    useImperativeHandle(
      ref,
      () => ({
        show(nextLabel = '2.0× 倍速播放中') {
          if (hideAnimRef.current) {
            hideAnimRef.current.stop();
            hideAnimRef.current = null;
          }
          opacity.setValue(1);
          setLabel((prev) => (prev === nextLabel ? prev : nextLabel));
          if (!visibleRef.current) {
            visibleRef.current = true;
            setVisible(true);
          }
        },
        hide() {
          if (!visibleRef.current) return;
          if (hideAnimRef.current) {
            hideAnimRef.current.stop();
            hideAnimRef.current = null;
          }
          const anim = Animated.timing(opacity, {
            toValue: 0,
            duration: 120,
            useNativeDriver: true,
            isInteraction: false,
          });
          hideAnimRef.current = anim;
          anim.start(({ finished }) => {
            if (finished && hideAnimRef.current === anim) {
              hideAnimRef.current = null;
              visibleRef.current = false;
              setVisible(false);
            }
          });
        },
      }),
      [opacity],
    );

    if (!visible) return null;

    return (
      <Animated.View
        pointerEvents="none"
        style={[styles.host, { top: topOffset, opacity }]}
      >
        <View style={styles.pill}>
          <SemanticIcon name="fastForward" size={14} color="#409cff" />
          <Text style={[styles.text, type('600')]}>{label}</Text>
        </View>
      </Animated.View>
    );
  },
);

const styles = StyleSheet.create({
  host: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
    zIndex: 34,
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(20, 22, 26, 0.78)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.16)',
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 18,
  },
  text: {
    color: '#f5f5f7',
    fontSize: 13,
    lineHeight: 17,
    letterSpacing: 0.2,
  },
});

export default SpeedBadgeHud;
