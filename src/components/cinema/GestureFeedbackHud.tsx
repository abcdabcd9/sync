import React, { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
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
 * - 零延迟响应：首帧直接以 opacity=1 立即显现（绝不在每次移动时重启淡入动画）；
 * - 进度条使用原生驱动 scaleY 更新，避免滑动期间高频布局重排；
 * - 使用轻量半透明深色胶囊而非实时重模糊 GlassSurface，避免在 60fps 硬件视频上触发逐帧离屏重采样卡顿。
 */
const GestureFeedbackHud = forwardRef<GestureFeedbackHandle>(function GestureFeedbackHud(_, ref) {
  const type = useSharedTypography();
  const insets = useSafeAreaInsets();
  const [visibleKind, setVisibleKind] = useState<GestureHudKind | null>(null);
  const [percent, setPercent] = useState(0);

  const visibleKindRef = useRef<GestureHudKind | null>(null);
  const percentRef = useRef(-1);
  const hideAnimRef = useRef<Animated.CompositeAnimation | null>(null);

  const opacity = useRef(new Animated.Value(0)).current;
  const fillScale = useRef(new Animated.Value(0)).current;

  useImperativeHandle(ref, () => ({
    show(kind, value) {
      const clamped = Math.max(0, Math.min(1, value));
      // 取消正在进行的淡出动画，瞬间置为完全不透明（0ms 响应，彻底杜绝从暗缓慢变亮）
      if (hideAnimRef.current) {
        hideAnimRef.current.stop();
        hideAnimRef.current = null;
      }
      opacity.setValue(1);
      // 进度条高度直接走原生驱动，无需触发 React 重渲染
      fillScale.setValue(clamped);

      if (visibleKindRef.current !== kind) {
        visibleKindRef.current = kind;
        setVisibleKind(kind);
      }
      const nextPercent = Math.round(clamped * 100);
      if (percentRef.current !== nextPercent) {
        percentRef.current = nextPercent;
        setPercent(nextPercent);
      }
    },
    hide() {
      if (visibleKindRef.current === null) return;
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
          visibleKindRef.current = null;
          percentRef.current = -1;
          setVisibleKind(null);
        }
      });
    },
  }), [opacity, fillScale]);

  if (!visibleKind) return null;

  const isBrightness = visibleKind === 'brightness';
  // 避开横屏左右侧刘海 / 灵动岛安全区（无论左旋或右旋横屏都不遮挡）
  const horizontalPos = isBrightness
    ? { left: Math.max(28, insets.left + 16) }
    : { right: Math.max(28, insets.right + 16) };

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.anchor,
        horizontalPos,
        { opacity },
      ]}
    >
      <View style={styles.pill}>
        <SemanticIcon
          name={isBrightness ? 'brightness' : 'volume'}
          size={18}
          color="#f5f5f7"
        />
        <View style={styles.track}>
          <Animated.View
            style={[
              styles.fill,
              {
                transform: [
                  { translateY: BAR_HEIGHT / 2 },
                  { scaleY: fillScale },
                  { translateY: -BAR_HEIGHT / 2 },
                ],
              },
            ]}
          />
        </View>
        <Text style={[styles.percent, type('600')]}>{percent}%</Text>
      </View>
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
  pill: {
    width: 48,
    paddingVertical: 14,
    borderRadius: 22,
    alignItems: 'center',
    gap: 10,
    backgroundColor: 'rgba(20, 22, 26, 0.78)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.16)',
  },
  track: {
    width: 4,
    height: BAR_HEIGHT,
    borderRadius: 2,
    backgroundColor: 'rgba(255, 255, 255, 0.24)',
    overflow: 'hidden',
  },
  fill: {
    width: '100%',
    height: BAR_HEIGHT,
    borderRadius: 2,
    backgroundColor: '#f5f5f7',
  },
  percent: {
    color: '#f5f5f7',
    fontSize: 11,
    lineHeight: 14,
    fontVariant: ['tabular-nums'],
  },
});

export default GestureFeedbackHud;
