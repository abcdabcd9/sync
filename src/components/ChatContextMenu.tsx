import type { LocalChatMessage } from '../hooks/chat/useChatMessages';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  BackHandler,
  DeviceEventEmitter,
  Easing,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type TextLayoutEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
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

interface MeasuredLine {
  startIdx: number;
  endIdx: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /** 长度为 (endIdx - startIdx + 1)，记录该行每个字符边界相对文本容器左侧的像素偏移 */
  xOffsets: number[];
}

interface HandleGestureBridge {
  onGrant: () => void;
  onMove: (dx: number, dy: number) => void;
}

function updateHandleGestureBridge(bridge: HandleGestureBridge, next: HandleGestureBridge) {
  bridge.onGrant = next.onGrant;
  bridge.onMove = next.onMove;
}

function createSelectionHandlePanResponder(bridge: HandleGestureBridge) {
  return PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onStartShouldSetPanResponderCapture: () => true,
    onMoveShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponderCapture: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => bridge.onGrant(),
    onPanResponderMove: (_evt, gs) => bridge.onMove(gs.dx, gs.dy),
  });
}

const RECT_BUBBLE_RADIUS = 12;
const BUBBLE_PAD_X = 14;
const BUBBLE_PAD_Y = 10;

function estimateCharWeight(ch: string): number {
  const code = ch.codePointAt(0) ?? 0;
  if (code <= 0x7e) {
    if (
      ch === ' ' ||
      ch === '.' ||
      ch === ',' ||
      ch === '!' ||
      ch === ':' ||
      ch === ';' ||
      ch === 'i' ||
      ch === 'l' ||
      ch === 'I' ||
      ch === '1' ||
      ch === '|' ||
      ch === "'" ||
      ch === '`'
    ) {
      return 0.36;
    }
    if (ch === 'W' || ch === 'M' || ch === 'm' || ch === 'w' || ch === '@' || ch === '%') {
      return 0.78;
    }
    return 0.56;
  }
  return 1.0;
}

function buildMeasuredLines(
  rawLines: readonly { text: string; x: number; y: number; width: number; height: number }[],
  chars: readonly string[],
): MeasuredLine[] {
  const result: MeasuredLine[] = [];
  let cursor = 0;

  for (let i = 0; i < rawLines.length; i += 1) {
    const raw = rawLines[i]!;
    // 去掉行尾换行符，保留可见字符测量
    const cleanLineText = raw.text.replace(/\r?\n$/, '');
    const lineChars = Array.from(cleanLineText);

    // 跳过跨行换行符以严格对齐 chars 索引
    while (cursor < chars.length && (chars[cursor] === '\n' || chars[cursor] === '\r')) {
      cursor += 1;
    }

    const startIdx = Math.min(cursor, chars.length);
    const len = Math.min(lineChars.length, chars.length - startIdx);
    const endIdx = startIdx + len;
    cursor = endIdx;

    const weights: number[] = [];
    let totalWeight = 0;
    for (let k = 0; k < len; k += 1) {
      const w = estimateCharWeight(chars[startIdx + k] ?? 'a');
      weights.push(w);
      totalWeight += w;
    }

    const xOffsets: number[] = [raw.x];
    let acc = 0;
    const safeWidth = Math.max(0, raw.width);
    for (let k = 0; k < len; k += 1) {
      acc += weights[k]!;
      xOffsets.push(raw.x + (totalWeight > 0 ? (acc / totalWeight) * safeWidth : 0));
    }

    result.push({
      startIdx,
      endIdx,
      x: raw.x,
      y: raw.y,
      width: safeWidth,
      height: Math.max(18, raw.height || 22),
      xOffsets,
    });
  }

  return result;
}

function getCaretPosition(
  lines: readonly MeasuredLine[],
  charIdx: number,
  edge: 'start' | 'end',
): { x: number; y: number; height: number } | null {
  if (!lines.length) return null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const matches =
      edge === 'start'
        ? charIdx >= line.startIdx && charIdx < line.endIdx
        : charIdx > line.startIdx && charIdx <= line.endIdx;
    if (matches) {
      const offset = Math.max(0, Math.min(line.xOffsets.length - 1, charIdx - line.startIdx));
      return { x: line.xOffsets[offset] ?? line.x, y: line.y, height: line.height };
    }
  }

  // 边界兜底（例如落在换行符或首尾边界）
  if (charIdx <= lines[0]!.startIdx) {
    return { x: lines[0]!.x, y: lines[0]!.y, height: lines[0]!.height };
  }
  const last = lines[lines.length - 1]!;
  if (charIdx >= last.endIdx) {
    return {
      x: last.xOffsets[last.xOffsets.length - 1] ?? last.x + last.width,
      y: last.y,
      height: last.height,
    };
  }
  // 命中两行之间的空换行符：归属到下一行起始或上一行末尾
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (charIdx <= line.startIdx) {
      return { x: line.x, y: line.y, height: line.height };
    }
  }
  return {
    x: last.xOffsets[last.xOffsets.length - 1] ?? last.x + last.width,
    y: last.y,
    height: last.height,
  };
}

function hitTestCharIndex(lines: readonly MeasuredLine[], targetX: number, targetY: number): number {
  if (!lines.length) return 0;

  let bestLine = lines[0]!;
  let bestDist = Infinity;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const centerY = line.y + line.height / 2;
    const dist = Math.abs(targetY - centerY);
    if (targetY >= line.y && targetY <= line.y + line.height) {
      bestLine = line;
      break;
    }
    if (dist < bestDist) {
      bestDist = dist;
      bestLine = line;
    }
  }

  let closestOffset = 0;
  let minDx = Infinity;
  for (let k = 0; k < bestLine.xOffsets.length; k += 1) {
    const dx = Math.abs(targetX - bestLine.xOffsets[k]!);
    if (dx < minDx) {
      minDx = dx;
      closestOffset = k;
    }
  }
  return bestLine.startIdx + closestOffset;
}

/**
 * 消息长按上下文菜单 + 纯自定义微信式原位文字拖选浮标：
 * - 完全基于 `<Text onTextLayout>` + 自定义双端水滴浮标，彻底屏蔽 Android/iOS 系统级
 *   「全选 / 剪切 / 复制 / 粘贴」原生浮动菜单；
 * - 长按文本气泡瞬间自动全选高亮并显示两端浮标，拖动浮标可逐字截选任意片段，
 *   菜单栏「复制 / 引用」同步作用于当前选中的片段；
 * - 非 Modal 同窗叠层（zIndex: 85），点击「引用」无窗口焦点冲突、秒拉起输入法键盘。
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

  const activeTarget = actionMessage ?? renderedMsg;
  const isInlineTextSelectable = Boolean(
    activeTarget &&
      activeTarget.type === 'text' &&
      !activeTarget.subtype &&
      activeTarget.text &&
      activeTarget.text.trim(),
  );
  const fullText = isInlineTextSelectable ? (activeTarget?.text ?? '') : '';
  const chars = useMemo(() => (fullText ? Array.from(fullText) : []), [fullText]);

  const [selection, setSelection] = useState<{ start: number; end: number }>({ start: 0, end: 0 });
  const selectionRef = useRef<{ start: number; end: number }>({ start: 0, end: 0 });
  const [measuredLines, setMeasuredLines] = useState<MeasuredLine[]>([]);
  const linesRef = useRef<MeasuredLine[]>([]);
  const dragOriginRef = useRef<{
    fixedIdx: number;
    originX: number;
    originY: number;
  }>({ fixedIdx: 0, originX: 0, originY: 0 });
  const lastHapticAtRef = useRef(0);

  useEffect(() => {
    linesRef.current = measuredLines;
  }, [measuredLines]);

  useEffect(() => {
    if (!actionMessage) {
      if (isFloatingHiddenRef.current) {
        isFloatingHiddenRef.current = false;
        DeviceEventEmitter.emit('hideFloatingPlayer', false);
      }
      queueMicrotask(() => {
        setRenderedMsg(null);
        setMeasuredLines([]);
      });
      return;
    }
    const nextChars =
      actionMessage.type === 'text' && !actionMessage.subtype && actionMessage.text
        ? Array.from(actionMessage.text)
        : [];
    selectionRef.current = { start: 0, end: nextChars.length };
    queueMicrotask(() => {
      setSelection({ start: 0, end: nextChars.length });
      setMeasuredLines([]);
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

  useEffect(() => {
    if (!actionMessage || Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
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

  // 左右浮标持久桥接 + PanResponder（符合 React Compiler 规则，渲染期零读取 ref）
  const [startBridge] = useState<HandleGestureBridge>(() => ({
    onGrant: () => {},
    onMove: () => {},
  }));
  const [endBridge] = useState<HandleGestureBridge>(() => ({
    onGrant: () => {},
    onMove: () => {},
  }));

  useEffect(() => {
    const makeHandlers = (side: 'start' | 'end'): HandleGestureBridge => ({
      onGrant: () => {
        const cur = selectionRef.current;
        const lines = linesRef.current;
        const fixedIdx = side === 'start' ? cur.end : cur.start;
        const movingIdx = side === 'start' ? cur.start : cur.end;
        const pos = getCaretPosition(lines, movingIdx, side);
        dragOriginRef.current = {
          fixedIdx,
          originX: pos?.x ?? 0,
          originY: (pos?.y ?? 0) + (pos?.height ?? 22) / 2,
        };
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      },
      onMove: (dx: number, dy: number) => {
        const lines = linesRef.current;
        if (!lines.length) return;
        const { fixedIdx, originX, originY } = dragOriginRef.current;
        const hitIdx = hitTestCharIndex(lines, originX + dx, originY + dy);
        let nextStart = Math.min(hitIdx, fixedIdx);
        let nextEnd = Math.max(hitIdx, fixedIdx);
        // 至少保留 1 个字符高亮，避免拖重合时选区消失
        if (nextStart === nextEnd) {
          if (side === 'start') {
            nextStart = Math.max(0, fixedIdx - 1);
            nextEnd = fixedIdx;
          } else {
            nextStart = fixedIdx;
            nextEnd = Math.min(lines[lines.length - 1]!.endIdx, fixedIdx + 1);
          }
          if (nextStart === nextEnd) return;
        }
        if (nextStart !== selectionRef.current.start || nextEnd !== selectionRef.current.end) {
          selectionRef.current = { start: nextStart, end: nextEnd };
          setSelection({ start: nextStart, end: nextEnd });
          const now = Date.now();
          if (now - lastHapticAtRef.current >= 45) {
            lastHapticAtRef.current = now;
            Haptics.selectionAsync();
          }
        }
      },
    });
    updateHandleGestureBridge(startBridge, makeHandlers('start'));
    updateHandleGestureBridge(endBridge, makeHandlers('end'));
  }, [startBridge, endBridge]);

  const [startPanResponder] = useState(() => createSelectionHandlePanResponder(startBridge));
  const [endPanResponder] = useState(() => createSelectionHandlePanResponder(endBridge));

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
      afterDismiss();
    }
  };

  const handleClose = (afterDismiss?: () => void) => {
    afterCloseRef.current = afterDismiss ?? null;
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

  // 文本气泡下方预留 30px 空间给自定义水滴浮标，避免与菜单重叠
  const belowGap = isInlineTextSelectable ? 30 : 10;
  const aboveGap = isInlineTextSelectable ? 16 : 10;
  let top = pageY + height + belowGap;
  if (top + menuHeight > winHeight - insets.bottom - 16) {
    top = pageY - menuHeight - aboveGap;
  }
  if (top < insets.top + 12) top = insets.top + 12;

  let left = target.isMe ? pageX + width - menuWidth : pageX;
  if (left < 16) left = 16;
  if (left + menuWidth > winWidth - 16) left = winWidth - menuWidth - 16;

  const selStart = Math.max(0, Math.min(selection.start, selection.end, chars.length));
  const selEnd = Math.min(chars.length, Math.max(selection.start, selection.end));
  const hasPartialSelection =
    isInlineTextSelectable && selEnd > selStart && selEnd - selStart < chars.length;

  const resolveSelectedText = (): string | undefined => {
    if (!isInlineTextSelectable) return target.text ?? undefined;
    const s = Math.max(0, Math.min(selectionRef.current.start, selectionRef.current.end, chars.length));
    const e = Math.min(chars.length, Math.max(selectionRef.current.start, selectionRef.current.end));
    if (e > s) {
      const piece = chars.slice(s, e).join('').trim();
      if (piece) return piece;
    }
    return fullText;
  };

  const beforeText = chars.slice(0, selStart).join('');
  const selectedText = chars.slice(selStart, selEnd).join('');
  const afterText = chars.slice(selEnd).join('');

  const startCaret = isInlineTextSelectable ? getCaretPosition(measuredLines, selStart, 'start') : null;
  const endCaret = isInlineTextSelectable ? getCaretPosition(measuredLines, selEnd, 'end') : null;

  const handleTextLayout = (e: TextLayoutEvent) => {
    const rawLines = e.nativeEvent?.lines;
    if (!rawLines || !rawLines.length || !chars.length) return;
    const next = buildMeasuredLines(rawLines, chars);
    setMeasuredLines((prev) => {
      if (
        prev.length === next.length &&
        prev.every(
          (p, idx) =>
            p.startIdx === next[idx]!.startIdx &&
            p.endIdx === next[idx]!.endIdx &&
            Math.abs(p.width - next[idx]!.width) < 0.5 &&
            Math.abs(p.y - next[idx]!.y) < 0.5,
        )
      ) {
        return prev;
      }
      return next;
    });
  };

  const bubbleBg = target.isMe ? palette.bubbleOutBg : palette.bubbleInBg;
  const bubbleTextColor = target.isMe ? palette.bubbleOutText : palette.bubbleInText;
  const bubbleSelectionBg = target.isMe
    ? 'rgba(255, 255, 255, 0.36)'
    : isDark
      ? 'rgba(64, 156, 255, 0.42)'
      : 'rgba(0, 122, 255, 0.24)';
  const handleColor = target.isMe ? '#FFFFFF' : palette.accent;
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

      {/* 纯自定义微信式原位可拖选文本气泡（绝不触发系统剪切/复制/全选弹窗） */}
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
          {/* 仅用于精确测量每行像素边界的隐藏单段 Text（保证选区变化时零换行抖动） */}
          <Text
            pointerEvents="none"
            onTextLayout={handleTextLayout}
            style={[styles.inlineBubbleText, styles.measureHiddenText]}
          >
            {fullText}
          </Text>

          {/* 实际展示的高亮文本 */}
          <Text style={[styles.inlineBubbleText, { color: bubbleTextColor }]}>
            {beforeText}
            <Text style={{ backgroundColor: bubbleSelectionBg }}>{selectedText}</Text>
            {afterText}
          </Text>

          {/* 左浮标（起始选区把手） */}
          {startCaret ? (
            <View
              style={[
                styles.handleHitArea,
                {
                  left: BUBBLE_PAD_X + startCaret.x - 28,
                  top: BUBBLE_PAD_Y + startCaret.y,
                  height: startCaret.height + 28,
                },
              ]}
              {...startPanResponder.panHandlers}
            >
              <View
                pointerEvents="none"
                style={[
                  styles.handleCaret,
                  { left: 27, height: startCaret.height, backgroundColor: handleColor },
                ]}
              />
              <View
                pointerEvents="none"
                style={[
                  styles.handleDropLeft,
                  {
                    left: 15,
                    top: startCaret.height - 1,
                    backgroundColor: handleColor,
                  },
                ]}
              />
            </View>
          ) : null}

          {/* 右浮标（结束选区把手） */}
          {endCaret ? (
            <View
              style={[
                styles.handleHitArea,
                {
                  left: BUBBLE_PAD_X + endCaret.x - 16,
                  top: BUBBLE_PAD_Y + endCaret.y,
                  height: endCaret.height + 28,
                },
              ]}
              {...endPanResponder.panHandlers}
            >
              <View
                pointerEvents="none"
                style={[
                  styles.handleCaret,
                  { left: 15, height: endCaret.height, backgroundColor: handleColor },
                ]}
              />
              <View
                pointerEvents="none"
                style={[
                  styles.handleDropRight,
                  {
                    left: 15,
                    top: endCaret.height - 1,
                    backgroundColor: handleColor,
                  },
                ]}
              />
            </View>
          ) : null}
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
    paddingHorizontal: BUBBLE_PAD_X,
    paddingVertical: BUBBLE_PAD_Y,
    overflow: 'visible',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.14,
    shadowRadius: 16,
    elevation: 8,
  },
  inlineBubbleText: {
    fontSize: 16,
    lineHeight: 22,
  },
  measureHiddenText: {
    position: 'absolute',
    left: BUBBLE_PAD_X,
    right: BUBBLE_PAD_X,
    top: BUBBLE_PAD_Y,
    opacity: 0,
  },
  handleHitArea: {
    position: 'absolute',
    width: 44,
    zIndex: 96,
  },
  handleCaret: {
    position: 'absolute',
    top: 0,
    width: 2,
    borderRadius: 1,
  },
  handleDropLeft: {
    position: 'absolute',
    width: 14,
    height: 14,
    borderTopLeftRadius: 7,
    borderBottomLeftRadius: 7,
    borderBottomRightRadius: 7,
    borderTopRightRadius: 2,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.28,
    shadowRadius: 4,
    elevation: 4,
  },
  handleDropRight: {
    position: 'absolute',
    width: 14,
    height: 14,
    borderTopRightRadius: 7,
    borderBottomRightRadius: 7,
    borderBottomLeftRadius: 7,
    borderTopLeftRadius: 2,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.28,
    shadowRadius: 4,
    elevation: 4,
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
