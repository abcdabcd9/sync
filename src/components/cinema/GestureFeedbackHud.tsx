import React, { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';
import GlassSurface from '../ui/GlassSurface';
import SemanticIcon from '../ui/SemanticIcon';
import { useSharedTypography } from '../ui/sharedTypography';

export type GestureHudKind = 'brightness' | 'volume';

export interface GestureFeedbackHandle {
  show: (kind: GestureHudKind, value: number) => void;
  hide: () => void;
}

const BAR_HEIGHT = 124;

/**
 * 全屏手势调节 HUD（左侧亮度 / 右侧音量），纯展示不拦截触摸。
 */
const GestureFeedbackHud = forwardRef<GestureFeedbackHandle>(function GestureFeedbackHud(_, ref) {
  const type = useSharedTypography();
  const [state, setState] = useState<{ kind: GestureHudKind; value: number } | null>(null);
  const opacity = useRef(new Animated.Value(0)).current;

  useImperativeHandle(ref, () => ({
    show(kind, value) {
      const clamped = Math.max(0, Math.min(1, value));
      setState({ kind, value: clamped });
      Animated.timing(opacity, {
        toValue: 1,
        duration: 110,
        useNativeDriver: true,
      }).start();
    },
    hide() {
      Animated.timing(opacity, {
        toValue: 0,
        duration: 180,
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (finished) setState(null);
      });
    },
  }), [opacity]);

  if (!state) return null;

  const percent = Math.round(state.value * 100);
  const isBrightness = state.kind === 'brightness';

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.anchor,
        isBrightness ? styles.anchorLeft : styles.anchorRight,
        { opacity },
      ]}
    >
      <GlassSurface dark radius={22} style={styles.pill}>
        <SemanticIcon
          name={isBrightness ? 'brightness' : 'volume'}
          size={18}
          color="#f5f5f7"
        />
        <View style={styles.track}>
          <View style={[styles.fill, { height: Math.round(BAR_HEIGHT * state.value) }]} />
        </View>
        <Text style={[styles.percent, type('600')]}>{percent}%</Text>
      </GlassSurface>
    </Animated.View>
  );
});

const styles = StyleSheet.create({
  anchor: {
    position: 'absolute',
    top: '50%',
    marginTop: -96,
    zIndex: 35,
  },
  anchorLeft: { left: 32 },
  anchorRight: { right: 32 },
  pill: {
    width: 48,
    paddingVertical: 14,
    alignItems: 'center',
    gap: 10,
  },
  track: {
    width: 4,
    height: BAR_HEIGHT,
    borderRadius: 2,
    backgroundColor: 'rgba(255,255,255,0.24)',
    justifyContent: 'flex-end',
    overflow: 'hidden',
  },
  fill: {
    width: '100%',
    borderRadius: 2,
    backgroundColor: '#f5f5f7',
  },
  percent: {
    color: '#f5f5f7',
    fontSize: 11,
    lineHeight: 14,
  },
});

export default GestureFeedbackHud;
