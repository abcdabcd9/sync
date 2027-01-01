import type { LocalChatMessage } from '../hooks/chat/useChatMessages';
import React, { useEffect, useState } from 'react';
import {
  Animated,
  DeviceEventEmitter,
  Easing,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAppTheme } from '../context/ThemeContext';
import GlassSurface from './ui/GlassSurface';
import SemanticIcon from './ui/SemanticIcon';
import { useSharedTypography } from './ui/sharedTypography';
import { chatColors } from './chat/chatDesign';

export type ChatActionMessage = LocalChatMessage & {
  layout: { pageX: number; pageY: number; width: number; height: number };
  openedAt?: number;
};

interface ChatContextMenuProps {
  actionMessage: ChatActionMessage | null;
  onClose: () => void;
  onCopy: (text: string | null | undefined) => void;
  onSelectText?: (msg: ChatActionMessage) => void;
  onSave: (url: string | null | undefined, msg?: ChatActionMessage | null) => void;
  onQuote?: (msg: ChatActionMessage) => void;
  onTranscribeVoice?: (msg: ChatActionMessage) => void;
  isVoiceTranscriptVisible?: boolean;
  onFavorite: () => void;
  onDelete: (id: string) => void;
  onRecall: (id: string) => void;
}

/**
 * 消息长按上下文菜单（Figma `304:1091` / `304:1147` 竖排 Liquid Glass 弹层）。
 * 使用动态 `useWindowDimensions()`，手机与平板分屏下始终贴合目标气泡且不越界；
 * 打开/关闭自动广播 `hideFloatingPlayer` 避免与悬浮播放器叠层冲突。
 */
export default function ChatContextMenu({
  actionMessage,
  onClose,
  onCopy,
  onSelectText,
  onSave,
  onQuote,
  onTranscribeVoice,
  isVoiceTranscriptVisible = false,
  onFavorite,
  onDelete,
  onRecall,
}: ChatContextMenuProps) {
  const { isDark } = useAppTheme();
  const palette = isDark ? chatColors.dark : chatColors.light;
  const font = useSharedTypography();
  const insets = useSafeAreaInsets();
  const { width: winWidth, height: winHeight } = useWindowDimensions();

  const [renderedMsg, setRenderedMsg] = useState<ChatActionMessage | null>(null);
  const [scaleAnim] = useState(() => new Animated.Value(0.92));
  const [opacityAnim] = useState(() => new Animated.Value(0));
  const afterCloseRef = React.useRef<(() => void) | null>(null);
  const dismissTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const isFloatingHiddenRef = React.useRef(false);

  useEffect(() => {
    if (!actionMessage) {
      if (isFloatingHiddenRef.current) {
        isFloatingHiddenRef.current = false;
        DeviceEventEmitter.emit('hideFloatingPlayer', false);
      }
      queueMicrotask(() => setRenderedMsg(null));
      return;
    }
    const timer = setTimeout(() => {
      setRenderedMsg(actionMessage);
      isFloatingHiddenRef.current = true;
      DeviceEventEmitter.emit('hideFloatingPlayer', true);
      Animated.parallel([
        Animated.timing(scaleAnim, {
          toValue: 1,
          duration: 150,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
        Animated.timing(opacityAnim, {
          toValue: 1,
          duration: 150,
          useNativeDriver: true,
        }),
      ]).start();
    }, 0);
    return () => clearTimeout(timer);
  }, [actionMessage, scaleAnim, opacityAnim]);

  useEffect(() => {
    return () => {
      if (dismissTimerRef.current) {
        clearTimeout(dismissTimerRef.current);
        dismissTimerRef.current = null;
      }
      if (isFloatingHiddenRef.current) {
        isFloatingHiddenRef.current = false;
        DeviceEventEmitter.emit('hideFloatingPlayer', false);
      }
    };
  }, []);

  const handleClose = (afterDismiss?: () => void) => {
    afterCloseRef.current = afterDismiss ?? null;
    Animated.parallel([
      Animated.timing(scaleAnim, { toValue: 0.92, duration: 100, useNativeDriver: true }),
      Animated.timing(opacityAnim, { toValue: 0, duration: 100, useNativeDriver: true }),
    ]).start(() => {
      setRenderedMsg(null);
      if (isFloatingHiddenRef.current) {
        isFloatingHiddenRef.current = false;
        DeviceEventEmitter.emit('hideFloatingPlayer', false);
      }
      onClose();
      const cb = afterCloseRef.current;
      afterCloseRef.current = null;
      if (cb) {
        if (dismissTimerRef.current) clearTimeout(dismissTimerRef.current);
        // iOS 上等待当前原生 Modal 彻底释放后再弹第二个确认弹窗或系统相册弹窗，杜绝静默吞窗
        dismissTimerRef.current = setTimeout(() => {
          dismissTimerRef.current = null;
          cb();
        }, Platform.OS === 'ios' ? 80 : 16);
      }
    });
  };

  const handleCloseImmediate = (afterDismiss?: () => void) => {
    scaleAnim.stopAnimation();
    opacityAnim.stopAnimation();
    setRenderedMsg(null);
    if (isFloatingHiddenRef.current) {
      isFloatingHiddenRef.current = false;
      DeviceEventEmitter.emit('hideFloatingPlayer', false);
    }
    onClose();
    if (afterDismiss) {
      if (dismissTimerRef.current) clearTimeout(dismissTimerRef.current);
      if (Platform.OS === 'ios') {
        dismissTimerRef.current = setTimeout(() => {
          dismissTimerRef.current = null;
          afterDismiss();
        }, 32);
      } else {
        afterDismiss();
      }
    }
  };

  const target = actionMessage ?? renderedMsg;
  if (!target) return null;

  const { pageX, pageY, width, height } = target.layout;
  const openedAt = target.openedAt ?? 0;
  const isAudioMsg = target.type === 'audio' || target.subtype === 'SYNC_AUDIO';
  const isSaveable = target.type === 'image' || target.type === 'video';
  const isCopyable = target.type === 'text' && Boolean(target.text && target.text.trim());
  const isSelectableText = Boolean(onSelectText) && isCopyable;
  const isQuotable =
    Boolean(onQuote) &&
    target.type !== 'action' &&
    target.type !== 'system' &&
    target.subtype !== 'SYNC_SYSTEM' &&
    target.subtype !== 'SYNC_PARTNER_ACCEPTED' &&
    target.subtype !== 'SYNC_PARTNER_REJECTED' &&
    target.subtype !== 'SYNC_PARTNER_UNBOUND';
  const isTranscribable = Boolean(onTranscribeVoice) && isAudioMsg;
  const isRecallable =
    target.isMe &&
    target.type !== 'action' &&
    target.status !== 'failed' &&
    target.status !== 'error' &&
    target.status !== 'sending' &&
    openedAt > 0 &&
    openedAt - target.timestamp <= 2 * 60 * 1000;

  const itemCount =
    (isCopyable ? 1 : 0) +
    (isSelectableText ? 1 : 0) +
    (isSaveable ? 1 : 0) +
    (isTranscribable ? 1 : 0) +
    (isQuotable ? 1 : 0) +
    1 +
    (isRecallable ? 1 : 0) +
    1;
  const menuWidth = 192;
  const menuHeight = itemCount * 48 + 10;

  let top = pageY + height + 10;
  if (top + menuHeight > winHeight - insets.bottom - 16) {
    top = pageY - menuHeight - 10;
  }
  if (top < insets.top + 12) top = insets.top + 12;

  let left = target.isMe ? pageX + width - menuWidth : pageX;
  if (left < 16) left = 16;
  if (left + menuWidth > winWidth - 16) left = winWidth - menuWidth - 16;

  return (
    <Modal visible transparent animationType="none" onRequestClose={() => handleClose()}>
      <Pressable style={StyleSheet.absoluteFill} onPress={() => handleClose()}>
        <Animated.View
          style={[
            styles.anchor,
            {
              top,
              left,
              width: menuWidth,
              opacity: opacityAnim,
              transform: [{ scale: scaleAnim }],
            },
          ]}
        >
          <GlassSurface dark={isDark} radius={20} style={styles.card}>
            {isCopyable ? (
              <Pressable
                style={({ pressed }) => [
                  styles.row,
                  { borderBottomColor: palette.divider },
                  pressed && styles.pressed,
                ]}
                onPress={() => {
                  const text = target.text;
                  handleClose(() => onCopy(text));
                }}
                accessibilityRole="button"
                accessibilityLabel="复制"
              >
                <Text style={[styles.rowLabel, font('500'), { color: palette.primaryText }]}>
                  复制
                </Text>
                <SemanticIcon name="copy" size={18} color={palette.primaryText} />
              </Pressable>
            ) : isSaveable ? (
              <Pressable
                style={({ pressed }) => [
                  styles.row,
                  { borderBottomColor: palette.divider },
                  pressed && styles.pressed,
                ]}
                onPress={() => {
                  const url = target.mediaUrl;
                  const snap = target;
                  handleClose(() => onSave(url, snap));
                }}
                accessibilityRole="button"
                accessibilityLabel="保存"
              >
                <Text style={[styles.rowLabel, font('500'), { color: palette.primaryText }]}>
                  保存
                </Text>
                <SemanticIcon name="download" size={18} color={palette.primaryText} />
              </Pressable>
            ) : null}

            {isSelectableText ? (
              <Pressable
                style={({ pressed }) => [
                  styles.row,
                  { borderBottomColor: palette.divider },
                  pressed && styles.pressed,
                ]}
                onPress={() => {
                  const snap = target;
                  handleCloseImmediate(() => onSelectText?.(snap));
                }}
                accessibilityRole="button"
                accessibilityLabel="选择文字"
              >
                <Text style={[styles.rowLabel, font('500'), { color: palette.primaryText }]}>
                  选择文字
                </Text>
                <SemanticIcon name="textCursor" size={18} color={palette.primaryText} />
              </Pressable>
            ) : null}

            {isTranscribable ? (
              <Pressable
                style={({ pressed }) => [
                  styles.row,
                  { borderBottomColor: palette.divider },
                  pressed && styles.pressed,
                ]}
                onPress={() => {
                  const snap = target;
                  handleClose(() => onTranscribeVoice?.(snap));
                }}
                accessibilityRole="button"
                accessibilityLabel={isVoiceTranscriptVisible ? '收起文字' : '转文字'}
              >
                <Text style={[styles.rowLabel, font('500'), { color: palette.primaryText }]}>
                  {isVoiceTranscriptVisible ? '收起文字' : '转文字'}
                </Text>
                <SemanticIcon name="danmakuOff" size={18} color={palette.primaryText} />
              </Pressable>
            ) : null}

            {isQuotable ? (
              <Pressable
                style={({ pressed }) => [
                  styles.row,
                  { borderBottomColor: palette.divider },
                  pressed && styles.pressed,
                ]}
                onPress={() => {
                  const snap = target;
                  handleCloseImmediate(() => onQuote?.(snap));
                }}
                accessibilityRole="button"
                accessibilityLabel="引用"
              >
                <Text style={[styles.rowLabel, font('500'), { color: palette.primaryText }]}>
                  引用
                </Text>
                <SemanticIcon name="chatBubbles" size={18} color={palette.primaryText} />
              </Pressable>
            ) : null}

            <Pressable
              style={({ pressed }) => [
                styles.row,
                { borderBottomColor: palette.divider },
                pressed && styles.pressed,
              ]}
              onPress={() => {
                onFavorite();
                handleClose();
              }}
              accessibilityRole="button"
              accessibilityLabel="收藏"
            >
              <Text style={[styles.rowLabel, font('500'), { color: palette.primaryText }]}>
                收藏
              </Text>
              <SemanticIcon name="star" size={18} color={palette.primaryText} />
            </Pressable>

            {isRecallable && (
              <Pressable
                style={({ pressed }) => [
                  styles.row,
                  { borderBottomColor: palette.divider },
                  pressed && styles.pressed,
                ]}
                onPress={() => {
                  const id = target.id;
                  handleClose(() => onRecall(id));
                }}
                accessibilityRole="button"
                accessibilityLabel="撤回"
              >
                <Text style={[styles.rowLabel, font('500'), { color: palette.primaryText }]}>
                  撤回
                </Text>
                <SemanticIcon name="revoke" size={18} color={palette.primaryText} />
              </Pressable>
            )}

            <Pressable
              style={({ pressed }) => [styles.rowLast, pressed && styles.pressed]}
              onPress={() => {
                const id = target.id;
                handleClose(() => onDelete(id));
              }}
              accessibilityRole="button"
              accessibilityLabel="删除"
            >
              <Text style={[styles.rowLabel, font('500'), { color: palette.danger }]}>删除</Text>
              <SemanticIcon name="trash" size={18} color={palette.danger} />
            </Pressable>
          </GlassSurface>
        </Animated.View>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  anchor: { position: 'absolute', zIndex: 100 },
  card: {
    paddingHorizontal: 16,
    paddingVertical: 4,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.2,
    shadowRadius: 24,
    elevation: 12,
  },
  row: {
    height: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: 1,
  },
  rowLast: {
    height: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  rowLabel: { fontSize: 16, lineHeight: 21 },
  pressed: Platform.OS === 'ios' ? { opacity: 0.68 } : {},
});
