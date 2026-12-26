import { useEffect, useState } from 'react';
import { Animated, Easing } from 'react-native';
import { useReduceMotionPreference } from './GlassSurface';

/**
 * 复用模块级单例无障碍减弱动态偏好（零重复原生桥接查询），
 * 弹出层首帧即可响应，无异步等待卡顿；关闭时保留节点直到退场动画完成。
 */
export function usePopupPresence(visible: boolean, duration = 200) {
  const reduced = useReduceMotionPreference();
  const [exiting, setExiting] = useState(false);
  const [prevVisible, setPrevVisible] = useState(visible);
  const [progress] = useState(() => new Animated.Value(visible ? 1 : 0));

  // 在渲染期跟踪 visible 的上升/下降沿（React 19 官方推荐模式，避免 useEffect 同步 setState）
  if (visible !== prevVisible) {
    setPrevVisible(visible);
    if (visible) {
      if (exiting) setExiting(false);
    } else if (!reduced) {
      setExiting(true);
    }
  }

  const present = visible || (exiting && !reduced);

  useEffect(() => {
    if (!present) return;
    if (reduced) {
      progress.setValue(visible ? 1 : 0);
      return;
    }
    let current = true;
    const animation = Animated.timing(progress, {
      toValue: visible ? 1 : 0,
      duration: visible ? duration : Math.round(duration * 0.72),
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
