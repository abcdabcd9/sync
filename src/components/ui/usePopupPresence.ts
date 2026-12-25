import { useEffect, useState } from 'react';
import { AccessibilityInfo, Animated, Easing } from 'react-native';

/** Retain the actual panel through exit. Start the driver only after it mounts.
 * Do not interpret an unresolved accessibility query as reduced motion. */
export function usePopupPresence(visible: boolean, duration = 220) {
  const [present, setPresent] = useState(false);
  const [reduced, setReduced] = useState<boolean | null>(null);
  const [progress] = useState(() => new Animated.Value(0));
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
  useEffect(() => {
    if (visible && !present && reduced !== null) {
      progress.setValue(reduced ? 1 : 0);
      setPresent(true);
    }
  }, [visible, present, reduced, progress]);
  useEffect(() => {
    if (!present || reduced === null) return;
    if (reduced) {
      progress.setValue(visible ? 1 : 0);
      if (!visible) setPresent(false);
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
      if (current && finished && !visible) setPresent(false);
    });
    return () => { current = false; animation.stop(); };
  }, [visible, present, reduced, progress, duration]);
  return { present, progress, interactive: visible && present };
}
