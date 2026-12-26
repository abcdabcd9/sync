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

export interface GestureFeedbackHudProps {
  /** 紧凑模式（用于非全屏小窗口画幅内，自适应高度且无需横屏刘海安全区缩进） */
  compact?: boolean;
}

const FULL_BAR_HEIGHT = 124;
const COMPACT_BAR_HEIGHT = 76;

/**
 * 播放器手势调节 HUD（左侧亮度 / 右侧音量，全屏与非全屏小窗口共用），纯展示不拦截触摸。
 * - 零延迟响应：首帧直接以 opacity=1 立即显现（绝不在每次移动时重启淡入动画）；
 * - 进度条使用原生驱动 scaleY 更新，避免滑动期间高频布局重排；
 * - 使用轻量半透明深色胶囊而非实时重模糊 GlassSurface，避免在 60fps 硬件视频上触发逐帧离屏重采样卡顿。
 */
const GestureFeedbackHud = forwardRef<GestureFeedbackHandle, GestureFeedbackHudProps>(
  function GestureFeedbackHud({ compact = false }, ref) {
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
  const barHeight = compact ? COMPACT_BAR_HEIGHT : FULL_BAR_HEIGHT;
  // 全屏模式避开横屏左右侧刘海 / 灵动岛安全区；小窗口模式位于画幅内部直接留 12px 边距
  const horizontalPos = compact
    ? (isBrightness ? { left: 12 } : { right: 12 })
    : (isBrightness ? { left: Math.max(28, insets.left + 16) } : { right: Math.max(28, insets.right + 16) });

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.anchor,
        compact ? styles.anchorCompact : styles.anchorFull,
        horizontalPos,
        { opacity },
      ]}
    >
      <View style={[styles.pill, compact && styles.pillCompact]}>
        <SemanticIcon
          name={isBrightness ? 'brightness' : 'volume'}
          size={compact ? 15 : 18}
          color="#f5f5f7"
        />
        <View style={[styles.track, { height: barHeight }]}>
          <Animated.View
            style={[
              styles.fill,
              {
                height: barHeight,
                transform: [
                  { translateY: barHeight / 2 },
                  { scaleY: fillScale },
                  { translateY: -barHeight / 2 },
                ],
              },
            ]}
          />
        </View>
        <Text style={[styles.percent, compact && styles.percentCompact, type('600')]}>
          {percent}%
        </Text>
      </View>
    </Animated.View>
  );
});

const styles = StyleSheet.create({
  anchor: {
    position: 'absolute',
    top: '50%',
    zIndex: 35,
  },
  anchorFull: {
    marginTop: -96,
  },
  anchorCompact: {
    marginTop: -64,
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
  pillCompact: {
    width: 40,
    paddingVertical: 10,
    borderRadius: 18,
    gap: 7,
  },
  track: {
    width: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(255, 255, 255, 0.24)',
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
    fontVariant: ['tabular-nums'],
  },
  percentCompact: {
    fontSize: 10,
    lineHeight: 13,
  },
});

export default GestureFeedbackHud;
