import type { LocalChatMessage } from '../hooks/chat/useChatMessages';
import React, { useEffect, useRef, useState, type ComponentRef } from 'react';
import {
  Animated,
  BackHandler,
  DeviceEventEmitter,
  Easing,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
  type TextInputSelectionChangeEvent,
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
  onSave: (url: string | null | undefined, msg?: ChatActionMessage | null) => void;
  onQuote?: (msg: ChatActionMessage, selectedText?: string) => void;
  onTranscribeVoice?: (msg: ChatActionMessage) => void;
  isVoiceTranscriptVisible?: boolean;
  onFavorite: () => void;
  onDelete: (id: string) => void;
  onRecall: (id: string) => void;
}

const RECT_BUBBLE_RADIUS = 12;

/**
 * 消息长按上下文菜单 + 微信式原位文字拖选浮标：
 * - 非 Modal 同窗叠层（zIndex: 85）：零 Dialog 窗口焦点竞争，点击「引用」立刻平滑拉起键盘；
 * - 长按文本气泡时，在原气泡 0px 对齐位置直接全选高亮并显示系统原生拖选浮标，
 *   用户可直接在气泡上拖动浮标截选任意片段，点击「复制」或「引用」即作用于所选片段。
 */
export default function ChatContextMenu({
  actionMessage,
  onClose,
  onCopy,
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
  const afterCloseRef = useRef<(() => void) | null>(null);
  const dismissTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isFloatingHiddenRef = useRef(false);

  // 原位文字自由拖选状态（仅对文本消息激活）
  const selectInputRef = useRef<ComponentRef<typeof TextInput> | null>(null);
  const [selection, setSelection] = useState<{ start: number; end: number }>({ start: 0, end: 0 });
  const selectionRef = useRef<{ start: number; end: number }>({ start: 0, end: 0 });
  const frozenSelectionRef = useRef<{ start: number; end: number } | null>(null);
  const userAdjustedRef = useRef(false);

  const activeTarget = actionMessage ?? renderedMsg;
  const isInlineTextSelectable = Boolean(
    activeTarget &&
      activeTarget.type === 'text' &&
      !activeTarget.subtype &&
      activeTarget.text &&
      activeTarget.text.trim(),
  );
  const fullText = isInlineTextSelectable ? (activeTarget?.text ?? '') : '';

  useEffect(() => {
    if (!actionMessage) {
      if (isFloatingHiddenRef.current) {
        isFloatingHiddenRef.current = false;
        DeviceEventEmitter.emit('hideFloatingPlayer', false);
      }
      queueMicrotask(() => setRenderedMsg(null));
      return;
    }
    const textLen =
      actionMessage.type === 'text' && !actionMessage.subtype && actionMessage.text
        ? actionMessage.text.length
        : 0;
    userAdjustedRef.current = false;
    frozenSelectionRef.current = null;
    selectionRef.current = { start: 0, end: textLen };
    queueMicrotask(() => {
      setSelection({ start: 0, end: textLen });
      setRenderedMsg(actionMessage);
    });
    isFloatingHiddenRef.current = true;
    DeviceEventEmitter.emit('hideFloatingPlayer', true);
    scaleAnim.setValue(0.92);
    opacityAnim.setValue(0);
    Animated.parallel([
      Animated.timing(scaleAnim, {
        toValue: 1,
        duration: 140,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(opacityAnim, {
        toValue: 1,
        duration: 140,
        useNativeDriver: true,
      }),
    ]).start();
  }, [actionMessage, scaleAnim, opacityAnim]);

  // 文本消息进入菜单时：原位 TextInput 自动聚焦（不弹软键盘）并全选高亮 + 呼出系统两端浮标
  useEffect(() => {
    if (!actionMessage || !isInlineTextSelectable || !fullText) return;
    const len = fullText.length;
    const applySelectAll = () => {
      if (userAdjustedRef.current) return;
      try {
        selectInputRef.current?.focus();
        selectInputRef.current?.setSelection(0, len);
      } catch {}
    };
    const t1 = setTimeout(applySelectAll, 28);
    // 兜底：若用户长按手指松开稍慢，补一次全选确保浮标稳定显示
    const t2 = setTimeout(applySelectAll, 190);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [actionMessage, isInlineTextSelectable, fullText]);

  // Android 硬件返回键关闭菜单与原位选词
  useEffect(() => {
    if (!actionMessage || Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      selectInputRef.current?.blur();
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [actionMessage, onClose]);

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

  const handleCloseImmediate = (afterDismiss?: () => void) => {
    scaleAnim.stopAnimation();
    opacityAnim.stopAnimation();
    try {
      selectInputRef.current?.blur();
    } catch {}
    setRenderedMsg(null);
    if (isFloatingHiddenRef.current) {
      isFloatingHiddenRef.current = false;
      DeviceEventEmitter.emit('hideFloatingPlayer', false);
    }
    onClose();
    if (afterDismiss) {
      afterDismiss();
    }
  };

  const handleClose = (afterDismiss?: () => void) => {
    afterCloseRef.current = afterDismiss ?? null;
    try {
      selectInputRef.current?.blur();
    } catch {}
    Animated.parallel([
      Animated.timing(scaleAnim, { toValue: 0.92, duration: 95, useNativeDriver: true }),
      Animated.timing(opacityAnim, { toValue: 0, duration: 95, useNativeDriver: true }),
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
        dismissTimerRef.current = setTimeout(() => {
          dismissTimerRef.current = null;
          cb();
        }, Platform.OS === 'ios' ? 40 : 12);
      }
    });
  };

  const target = activeTarget;
  if (!target) return null;

  const { pageX, pageY, width, height } = target.layout;
  const openedAt = target.openedAt ?? 0;
  const isAudioMsg = target.type === 'audio' || target.subtype === 'SYNC_AUDIO';
  const isSaveable = target.type === 'image' || target.type === 'video';
  const isCopyable = target.type === 'text' && Boolean(target.text && target.text.trim());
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
    (isSaveable ? 1 : 0) +
    (isTranscribable ? 1 : 0) +
    (isQuotable ? 1 : 0) +
    1 +
    (isRecallable ? 1 : 0) +
    1;
  const menuWidth = 192;
  const menuHeight = itemCount * 48 + 10;

  // 文本气泡下方预留 28px 空间给 Android 原生水滴选词浮标，绝不遮挡拖动把手
  const belowGap = isInlineTextSelectable ? 28 : 10;
  const aboveGap = isInlineTextSelectable ? 16 : 10;
  let top = pageY + height + belowGap;
  if (top + menuHeight > winHeight - insets.bottom - 16) {
    top = pageY - menuHeight - aboveGap;
  }
  if (top < insets.top + 12) top = insets.top + 12;

  let left = target.isMe ? pageX + width - menuWidth : pageX;
  if (left < 16) left = 16;
  if (left + menuWidth > winWidth - 16) left = winWidth - menuWidth - 16;

  const selStart = Math.max(0, Math.min(selection.start, selection.end));
  const selEnd = Math.min(fullText.length, Math.max(selection.start, selection.end));
  const hasPartialSelection =
    isInlineTextSelectable && selEnd > selStart && selEnd - selStart < fullText.length;

  const resolveSelectedText = (): string | undefined => {
    if (!isInlineTextSelectable) return target.text ?? undefined;
    const range = frozenSelectionRef.current ?? selectionRef.current;
    const s = Math.max(0, Math.min(range.start, range.end));
    const e = Math.min(fullText.length, Math.max(range.start, range.end));
    if (e > s) {
      const piece = fullText.slice(s, e).trim();
      if (piece) return piece;
    }
    return fullText;
  };

  const handleSelectionChange = (e: TextInputSelectionChangeEvent) => {
    const next = e.nativeEvent.selection;
    const s = Math.max(0, Math.min(next.start, next.end));
    const end = Math.min(fullText.length, Math.max(next.start, next.end));
    if (end > s && (s > 0 || end < fullText.length)) {
      userAdjustedRef.current = true;
    }
    // 仅在存在非空选区或用户主动调整后更新，避免按钮失焦瞬间被系统清零吞掉选区
    if (end > s || userAdjustedRef.current) {
      selectionRef.current = { start: s, end };
      setSelection({ start: s, end });
    }
  };

  const freezeCurrentSelection = () => {
    frozenSelectionRef.current = { ...selectionRef.current };
  };

  const bubbleBg = target.isMe ? palette.bubbleOutBg : palette.bubbleInBg;
  const bubbleTextColor = target.isMe ? palette.bubbleOutText : palette.bubbleInText;
  const bubbleSelectionBg = target.isMe
    ? 'rgba(255, 255, 255, 0.36)'
    : isDark
      ? 'rgba(64, 156, 255, 0.42)'
      : 'rgba(0, 122, 255, 0.24)';
  const bubbleCursorColor = target.isMe ? '#FFFFFF' : palette.accent;
  const darkSurfaceBorder =
    isDark && !target.isMe
      ? { borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(255,255,255,0.16)' }
      : undefined;

  return (
    <View style={styles.overlayRoot} pointerEvents="box-none">
      {/* 全屏透明点击收起层 */}
      <Pressable
        style={styles.backdrop}
        onPress={() => handleClose()}
        accessibilityRole="button"
        accessibilityLabel="关闭消息菜单"
      />

      {/* 微信式原位可拖选文本气泡：精准覆盖在原气泡位置，自动全选高亮 + 原生浮标 */}
      {isInlineTextSelectable ? (
        <View
          style={[
            styles.inlineBubbleShell,
            darkSurfaceBorder,
            {
              left: pageX,
              top: pageY,
              width,
              minHeight: height,
              backgroundColor: bubbleBg,
            },
          ]}
        >
          <TextInput
            ref={selectInputRef}
            value={fullText}
            onChangeText={() => {}}
            multiline
            scrollEnabled={false}
            editable={Platform.OS === 'android'}
            showSoftInputOnFocus={false}
            caretHidden={false}
            selectTextOnFocus={false}
            selectionColor={bubbleSelectionBg}
            cursorColor={bubbleCursorColor}
            onSelectionChange={handleSelectionChange}
            style={[styles.inlineBubbleText, { color: bubbleTextColor }]}
          />
        </View>
      ) : null}

      {/* 上下文操作菜单 */}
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
              onPressIn={freezeCurrentSelection}
              onPress={() => {
                const text = resolveSelectedText();
                handleCloseImmediate(() => onCopy(text));
              }}
              accessibilityRole="button"
              accessibilityLabel={hasPartialSelection ? '复制选中文字' : '复制'}
            >
              <Text style={[styles.rowLabel, font('500'), { color: palette.primaryText }]}>
                {hasPartialSelection ? '复制选中' : '复制'}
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
              onPressIn={freezeCurrentSelection}
              onPress={() => {
                const snap = target;
                const snippet = isInlineTextSelectable ? resolveSelectedText() : undefined;
                handleCloseImmediate(() => onQuote?.(snap, snippet));
              }}
              accessibilityRole="button"
              accessibilityLabel={hasPartialSelection ? '引用选中文字' : '引用'}
            >
              <Text style={[styles.rowLabel, font('500'), { color: palette.primaryText }]}>
                {hasPartialSelection ? '引用选中' : '引用'}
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
              handleCloseImmediate();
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
    </View>
  );
}

const styles = StyleSheet.create({
  overlayRoot: {
    ...StyleSheet.absoluteFill,
    zIndex: 85,
  },
  backdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(0, 0, 0, 0.08)',
  },
  inlineBubbleShell: {
    position: 'absolute',
    zIndex: 92,
    borderRadius: RECT_BUBBLE_RADIUS,
    borderCurve: 'continuous',
    paddingHorizontal: 14,
    paddingVertical: 10,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.14,
    shadowRadius: 16,
    elevation: 8,
  },
  inlineBubbleText: {
    fontSize: 16,
    lineHeight: 22,
    padding: 0,
    margin: 0,
  },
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
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rowLast: {
    height: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  rowLabel: { fontSize: 16 },
  pressed: Platform.OS === 'ios' ? { opacity: 0.65 } : {},
});
