import { useEffect, useState } from 'react';
import { AccessibilityInfo, Animated, Easing } from 'react-native';

/** Retain the actual panel through exit. Start the driver only after it mounts.
 * Do not interpret an unresolved accessibility query as reduced motion. */
export function usePopupPresence(visible: boolean, duration = 220) {
  const [exiting, setExiting] = useState(false);
  const [prevVisible, setPrevVisible] = useState(visible);
  const [reduced, setReduced] = useState<boolean | null>(null);
  const [progress] = useState(() => new Animated.Value(0));

  // 在渲染期跟踪 visible 的上升/下降沿（React 19 官方推荐模式，避免 useEffect 同步 setState）
  if (visible !== prevVisible) {
    setPrevVisible(visible);
    if (visible) {
      if (exiting) setExiting(false);
    } else if (reduced === false) {
      setExiting(true);
    }
  }

  useEffect(() => {
    let alive = true;
    let changed = false;
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', value => {
      changed = true;
      if (alive) setReduced(value);
    });
    AccessibilityInfo.isReduceMotionEnabled().then(value => {
      if (alive && !changed) setReduced(value);
    }, () => { if (alive && !changed) setReduced(false); });
    return () => { alive = false; sub.remove(); };
  }, []);

  const present = reduced !== null && (visible || (exiting && !reduced));

  useEffect(() => {
    if (!present || reduced === null) return;
    if (reduced) {
      progress.setValue(visible ? 1 : 0);
      return;
    }
    let current = true;
    const animation = Animated.timing(progress, {
      toValue: visible ? 1 : 0,
      duration: visible ? duration : Math.round(duration * 0.75),
      easing: visible ? Easing.out(Easing.cubic) : Easing.in(Easing.quad),
      useNativeDriver: true,
      isInteraction: false,
    });
    animation.start(({ finished }) => {
      if (current && finished && !visible) setExiting(false);
    });
    return () => { current = false; animation.stop(); };
  }, [visible, present, reduced, progress, duration]);

  return { present, progress, interactive: visible && present };
}
