import React, { useCallback, useEffect, useRef } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAppTheme } from '../../context/ThemeContext';
import { haptic } from '../../constants/haptics';
import AppleSpringModal from './AppleSpringModal';
import { useSharedTypography } from './sharedTypography';

export interface ActionSheetOption {
  label: string;
  tone?: 'default' | 'accent' | 'destructive';
  onPress: () => void;
}

export interface ActionSheetModalProps {
  visible: boolean;
  title?: string;
  actions: ActionSheetOption[];
  cancelLabel?: string;
  onClose: () => void;
}

/**
 * 原生 iOS 风格底部 Action Sheet 弹层（对齐 Figma `16.1 · 更换封面弹层` 558:865 / 558:1032）。
 * 上方圆角选项卡片（可选顶行提示标题 + 细分割线）+ 下方独立全圆角「取消」卡片，
 * 平板宽屏自动居中限宽，浅/深色严格对齐 Sync 主画布色板。
 */
export default function ActionSheetModal({
  visible,
  title,
  actions,
  cancelLabel = '取消',
  onClose,
}: ActionSheetModalProps) {
  const { isDark } = useAppTheme();
  const font = useSharedTypography();
  const insets = useSafeAreaInsets();
  const pendingActionRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (visible) {
      pendingActionRef.current = null;
    }
  }, [visible]);

  const handleDismissed = useCallback(() => {
    const fn = pendingActionRef.current;
    pendingActionRef.current = null;
    fn?.();
  }, []);

  const sheetBg =
    Platform.OS === 'android'
      ? isDark
        ? '#2A2B30'
        : '#FFFFFF'
      : isDark
        ? 'rgba(42, 43, 48, 0.96)'
        : 'rgba(255, 255, 255, 0.96)';
  const androidSurfaceBorder =
    Platform.OS === 'android'
      ? {
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: isDark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.08)',
        }
      : undefined;
  const pressedBg = isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(23, 23, 26, 0.05)';
  const separator = isDark ? '#34353A' : '#E2E2E8';
  const primaryText = isDark ? '#F5F5F7' : '#17171A';
  const mutedText = isDark ? '#8E8E93' : '#8E8E93';
  const accentText = isDark ? '#0A84FF' : '#007AFF';
  const dangerText = isDark ? '#FF453A' : '#FF3B30';

  const colorForTone = (tone: ActionSheetOption['tone']) => {
    if (tone === 'accent') return accentText;
    if (tone === 'destructive') return dangerText;
    return primaryText;
  };

  return (
    <AppleSpringModal
      visible={visible}
      variant="sheet"
      onClose={onClose}
      onDismissed={handleDismissed}
    >
      <View
        style={[
          styles.wrapper,
          { paddingBottom: Math.max(insets.bottom, 12) },
        ]}
      >
        <View style={[styles.groupCard, androidSurfaceBorder, { backgroundColor: sheetBg }]}>
          {title ? (
            <View style={[styles.headerRow, { borderBottomColor: separator }]}>
              <Text
                numberOfLines={1}
                style={[styles.headerText, font('500'), { color: mutedText }]}
              >
                {title}
              </Text>
            </View>
          ) : null}

          {actions.map((action, index) => {
            const isLast = index === actions.length - 1;
            const weight = action.tone === 'accent' ? '500' : '400';
            return (
              <Pressable
                key={`${action.label}_${index}`}
                accessibilityRole="button"
                accessibilityLabel={action.label}
                onPress={() => {
                  haptic.light();
                  // iOS 上先让当前 ActionSheet 的原生 Modal 彻底退场卸载，再执行后续动作（如打开自制相册/裁剪页/系统相册/通话页），
                  // 根治 iPhone 17 Pro / 新版 iOS UIKit 双 Modal 并发呈现导致点击无反应的隐患。
                  if (Platform.OS === 'ios') {
                    pendingActionRef.current = action.onPress;
                    onClose();
                  } else {
                    action.onPress();
                  }
                }}
                style={({ pressed }) => [
                  styles.actionRow,
                  !isLast && {
                    borderBottomWidth: StyleSheet.hairlineWidth,
                    borderBottomColor: separator,
                  },
                  pressed && { backgroundColor: pressedBg },
                ]}
              >
                <Text
                  style={[
                    styles.actionText,
                    font(weight),
                    { color: colorForTone(action.tone) },
                  ]}
                >
                  {action.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={cancelLabel}
          onPress={() => {
            haptic.light();
            pendingActionRef.current = null;
            onClose();
          }}
          style={({ pressed }) => [
            styles.cancelCard,
            androidSurfaceBorder,
            { backgroundColor: sheetBg },
            pressed && { backgroundColor: pressedBg },
          ]}
        >
          <Text style={[styles.cancelText, font('500'), { color: primaryText }]}>
            {cancelLabel}
          </Text>
        </Pressable>
      </View>
    </AppleSpringModal>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    width: '100%',
    maxWidth: 420,
    alignSelf: 'center',
    paddingHorizontal: 12,
    gap: 8,
  },
  groupCard: {
    borderRadius: 20,
    overflow: 'hidden',
    ...Platform.select({
      ios: {
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 8 },
        shadowOpacity: 0.14,
        shadowRadius: 24,
      },
      default: { elevation: 0 },
    }),
  },
  headerRow: {
    minHeight: 44,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerText: {
    fontSize: 13,
    lineHeight: 18,
  },
  actionRow: {
    height: 56,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionText: {
    fontSize: 17,
    lineHeight: 22,
  },
  cancelCard: {
    height: 54,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    ...Platform.select({
      ios: {
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 6 },
        shadowOpacity: 0.12,
        shadowRadius: 18,
      },
      default: { elevation: 0 },
    }),
  },
  cancelText: {
    fontSize: 17,
    lineHeight: 22,
  },
});
