import React, { type ReactNode } from 'react';
import { Platform, View, type StyleProp, type ViewStyle } from 'react-native';

export interface PlaybackSpeedButtonProps {
  children?: ReactNode;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  testID?: string;
  onSpeedPressIn: () => void;
  onSpeedPressOut: () => void;
  onSpeedPressCancel: () => void;
  /** 无障碍激活或键盘 Enter/Space 触发（不走长按计时，直接切换或展开菜单） */
  onActivate?: () => void;
}

/**
 * 统一倍速交互按钮（普通模式 + 全屏模式共用）。
 * 使用 View Responder 明确区分「正常松手（release）」与「系统中断（terminate）」，
 * 避免长按 2× 被系统打断时误触发短按切换。
 */
export default function PlaybackSpeedButton({
  children,
  style,
  accessibilityLabel = '倍速',
  accessibilityHint,
  testID,
  onSpeedPressIn,
  onSpeedPressOut,
  onSpeedPressCancel,
  onActivate,
}: PlaybackSpeedButtonProps) {
  const triggerActivate = () => {
    if (onActivate) {
      onActivate();
    } else {
      onSpeedPressOut();
    }
  };

  const webProps = Platform.OS === 'web'
    ? {
        tabIndex: 0 as const,
        onKeyDown: (event: {
          nativeEvent?: { key?: string; repeat?: boolean };
          key?: string;
          repeat?: boolean;
          preventDefault?: () => void;
        }) => {
          const key = event.nativeEvent?.key ?? event.key;
          const repeat = event.nativeEvent?.repeat ?? event.repeat;
          if (key === 'Enter' || key === ' ') {
            event.preventDefault?.();
            if (!repeat) triggerActivate();
          }
        },
      }
    : undefined;

  return (
    <View
      testID={testID}
      style={style}
      accessible
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      accessibilityActions={[{ name: 'activate', label: accessibilityLabel }]}
      onAccessibilityAction={({ nativeEvent }) => {
        if (nativeEvent.actionName === 'activate') triggerActivate();
      }}
      onStartShouldSetResponder={() => true}
      onResponderTerminationRequest={() => true}
      onResponderGrant={() => onSpeedPressIn()}
      onResponderRelease={() => onSpeedPressOut()}
      onResponderTerminate={() => onSpeedPressCancel()}
      {...webProps}
    >
      {children}
    </View>
  );
}
