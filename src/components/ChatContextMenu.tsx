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
  type LayoutChangeEvent,
  type TextLayoutEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAppTheme } from '../context/ThemeContext';
import GlassSurface from './ui/GlassSurface';
import SemanticIcon from './ui/SemanticIcon';
import type { SemanticIconName } from './ui/semanticIcons';
import { useSharedTypography } from './ui/sharedTypography';
import { chatColors } from './chat/chatDesign';
import {
  buildPartialQuoteSelection,
  isPlainTextBubble,
  parseLocationMessage,
  parseNudgeMessage,
  splitGraphemes,
  type PartialQuoteSelection,
} from './chat/chatMessageHelpers';

export interface BubbleRect {
  pageX: number;
  pageY: number;
  width: number;
  height: number;
}

export type ChatActionMessage = LocalChatMessage & {
  layout: BubbleRect;
  openedAt?: number;
  measureSelf?: (cb: (rect: BubbleRect | null) => void) => void;
};

interface ChatContextMenuProps {
  actionMessage: ChatActionMessage | null;
  /** 列表上下拖动期间暂时隐藏菜单与浮标，停止拖动后按新坐标重新出现 */
  temporarilyHidden?: boolean;
  /** 底部输入栏占位高度，用于智能判断功能栏放气泡上方还是下方 */
  bottomInset?: number;
  /** 聊天消息列表实际可视区顶部 Y（相对容器/窗口，随设备屏幕与刘海自动计算） */
  viewportTop?: number;
  /** 聊天消息列表实际可视区底部 Y（相对容器/窗口，随设备屏幕与输入栏高度自动计算） */
  viewportBottom?: number;
  onClose: () => void;
  onCopy: (text: string | null | undefined) => void;
  onSave: (url: string | null | undefined, msg?: ChatActionMessage | null) => void;
  onQuote?: (msg: ChatActionMessage, selection?: PartialQuoteSelection) => void;
  onForward?: (msg: ChatActionMessage, selectedText?: string) => void;
  onTranscribeVoice?: (msg: ChatActionMessage) => void;
  isVoiceTranscriptVisible?: boolean;
  onFavorite: (selectedText?: string) => void;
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
  /** 长度为 (endIdx - startIdx + 1)，记录该行每个字素边界相对文本容器左侧的像素偏移 */
  xOffsets: number[];
}

interface HandleGestureBridge {
  onGrant: () => void;
  onMove: (dx: number, dy: number) => void;
  onRelease: () => void;
}

function updateHandleGestureBridge(bridge: HandleGestureBridge, next: HandleGestureBridge) {
  bridge.onGrant = next.onGrant;
  bridge.onMove = next.onMove;
  bridge.onRelease = next.onRelease;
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
    onPanResponderRelease: () => bridge.onRelease(),
    onPanResponderTerminate: () => bridge.onRelease(),
  });
}

const RECT_BUBBLE_RADIUS = 12;
const BUBBLE_PAD_X = 14;
const BUBBLE_PAD_Y = 10;
const LINE_HEIGHT = 22;

function estimateCharWeight(ch: string): number {
  if (ch.length > 1) return 1.05; // 复合 Emoji 字素簇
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

function buildFallbackLines(
  chars: readonly string[],
  bubbleWidth: number,
  bubbleHeight: number,
): MeasuredLine[] {
  if (!chars.length) return [];
  const innerW = Math.max(16, bubbleWidth - BUBBLE_PAD_X * 2);
  const innerH = Math.max(LINE_HEIGHT, bubbleHeight - BUBBLE_PAD_Y * 2);

  const rawSegments: { startIdx: number; endIdx: number }[] = [];
  let segStart = 0;
  let accPx = 0;
  const approxEm = 16;

  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i]!;
    if (ch === '\n' || ch === '\r' || ch === '\r\n') {
      rawSegments.push({ startIdx: segStart, endIdx: i });
      if (ch === '\r' && chars[i + 1] === '\n') i += 1;
      segStart = i + 1;
      accPx = 0;
      continue;
    }
    const charPx = estimateCharWeight(ch) * approxEm;
    if (accPx + charPx > innerW && i > segStart) {
      rawSegments.push({ startIdx: segStart, endIdx: i });
      segStart = i;
      accPx = charPx;
    } else {
      accPx += charPx;
    }
  }
  if (segStart <= chars.length) {
    rawSegments.push({ startIdx: segStart, endIdx: chars.length });
  }

  const lineCount = Math.max(1, rawSegments.length);
  const stepH = Math.max(18, innerH / lineCount);
  const result: MeasuredLine[] = [];

  for (let idx = 0; idx < rawSegments.length; idx += 1) {
    const seg = rawSegments[idx]!;
    const len = seg.endIdx - seg.startIdx;
    const weights: number[] = [];
    let totalWeight = 0;
    for (let k = 0; k < len; k += 1) {
      const w = estimateCharWeight(chars[seg.startIdx + k] ?? 'a');
      weights.push(w);
      totalWeight += w;
    }
    const lineW =
      rawSegments.length === 1
        ? innerW
        : Math.min(innerW, Math.max(12, totalWeight * approxEm));
    const xOffsets: number[] = [0];
    let acc = 0;
    for (let k = 0; k < len; k += 1) {
      acc += weights[k]!;
      xOffsets.push(totalWeight > 0 ? (acc / totalWeight) * lineW : 0);
    }
    result.push({
      startIdx: seg.startIdx,
      endIdx: seg.endIdx,
      x: 0,
      y: idx * stepH,
      width: lineW,
      height: Math.min(LINE_HEIGHT + 2, stepH),
      xOffsets,
    });
  }
  return result;
}

function buildMeasuredLines(
  rawLines: readonly { text: string; x: number; y: number; width: number; height: number }[],
  chars: readonly string[],
): MeasuredLine[] {
  const result: MeasuredLine[] = [];
  let cursor = 0;

  for (let i = 0; i < rawLines.length; i += 1) {
    const raw = rawLines[i]!;
    const cleanLineText = raw.text.replace(/(?:\r\n|\r|\n)$/, '');
    const lineChars = splitGraphemes(cleanLineText);

    // 每行边界至多跳过 1 个显式换行符，保证连续空行精确 1:1 映射
    if (i > 0 && cursor < chars.length) {
      const curCh = chars[cursor];
      if (curCh === '\r\n') {
        cursor += 1;
      } else if (curCh === '\r' && chars[cursor + 1] === '\n') {
        cursor += 2;
      } else if (curCh === '\n' || curCh === '\r') {
        cursor += 1;
      }
      // Android StaticLayout 软换行可能会剥离行尾空格：若行首不对齐且当前位为空格则对齐跳过
      if (lineChars.length > 0) {
        while (
          cursor < chars.length &&
          chars[cursor] !== lineChars[0] &&
          (chars[cursor] === ' ' || chars[cursor] === '\t')
        ) {
          cursor += 1;
        }
      }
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
      height: Math.max(18, raw.height || LINE_HEIGHT),
      xOffsets,
    });
  }

  // 兜底：若底层引擎剥离了末尾空白或截断了尾字，将最后一行延展至全部字素末尾，确保末尾字素可拖动选中
  if (result.length > 0 && cursor < chars.length) {
    const last = result[result.length - 1]!;
    const extraLen = chars.length - last.endIdx;
    if (extraLen > 0) {
      const endX = last.xOffsets[last.xOffsets.length - 1] ?? (last.x + last.width);
      for (let k = 0; k < extraLen; k += 1) {
        last.xOffsets.push(endX);
      }
      last.endIdx = chars.length;
    }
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
 * 微信式消息长按横向工具栏 + 100% 稳定原位双端浮标选词：
 * - 仅对真正的纯文本气泡（`isPlainTextBubble`）激活原位选词，绝不覆盖位置卡片/拍一拍/通话记录；
 * - 选区与行缓存按 `sessionToken` 绑定，首帧与 A→B 切换零闪烁、零错位；
 * - 左浮标热区向左延展、右浮标热区向右延展，1~2 字超短消息也零热区重叠；
 * - 局部截选后点「引用」自动附带前后文语境（`contextBefore`/`contextAfter`）实现淡化过渡展示；
 * - 拖选期间自动隐藏功能栏、列表滑动期间暂隐并按新位置智能翻转上下位置。
 */
export default function ChatContextMenu({
  actionMessage,
  temporarilyHidden = false,
  bottomInset = 78,
  viewportTop,
  viewportBottom,
  onClose,
  onCopy,
  onSave,
  onQuote,
  onForward,
  onTranscribeVoice,
  isVoiceTranscriptVisible = false,
  onFavorite,
  onDelete,
  onRecall,
}: ChatContextMenuProps) {
  const { isDark, fontScale = 1 } = useAppTheme();
  const palette = isDark ? chatColors.dark : chatColors.light;
  const font = useSharedTypography();
  const insets = useSafeAreaInsets();
  const { width: winWidth, height: winHeight } = useWindowDimensions();

  // 测量真实容器宽高（兼容 iPad 分栏窄右栏，避免拿整屏宽度算错横坐标）
  const [containerSize, setContainerSize] = useState<{ width: number; height: number } | null>(null);
  const viewWidth = containerSize?.width || winWidth;
  const viewHeight = containerSize?.height || winHeight;

  const [scaleAnim] = useState(() => new Animated.Value(0.92));
  const [opacityAnim] = useState(() => new Animated.Value(0));
  const dismissTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closingTokenRef = useRef<string | null>(null);
  const isFloatingHiddenRef = useRef(false);

  const isInlineTextSelectable = isPlainTextBubble(actionMessage);
  const fullText = isInlineTextSelectable ? (actionMessage?.text ?? '') : '';
  const chars = useMemo(() => (fullText ? splitGraphemes(fullText) : []), [fullText]);

  const sessionToken = actionMessage ? `${actionMessage.id}::${actionMessage.openedAt ?? 0}` : '';

  // 按 sessionToken 绑定状态：首次打开或 A→B 切换瞬间零闪白、零沿用上一条消息浮标
  const [selectionState, setSelectionState] = useState<{
    token: string;
    start: number;
    end: number;
  }>({ token: '', start: 0, end: 0 });
  const selection = useMemo(
    () =>
      selectionState.token === sessionToken
        ? { start: selectionState.start, end: selectionState.end }
        : { start: 0, end: chars.length },
    [selectionState.token, selectionState.start, selectionState.end, sessionToken, chars.length],
  );
  const selectionRef = useRef<{ start: number; end: number }>({ start: 0, end: chars.length });

  const [measuredState, setMeasuredState] = useState<{
    token: string;
    lines: MeasuredLine[];
  }>({ token: '', lines: [] });
  const [isDraggingHandle, setIsDraggingHandle] = useState(false);

  const fallbackLines = useMemo(() => {
    if (!isInlineTextSelectable || !actionMessage) return [];
    return buildFallbackLines(chars, actionMessage.layout.width, actionMessage.layout.height);
  }, [isInlineTextSelectable, actionMessage, chars]);

  const effectiveLines =
    measuredState.token === sessionToken && measuredState.lines.length > 0
      ? measuredState.lines
      : fallbackLines;

  const linesRef = useRef<MeasuredLine[]>([]);
  const dragOriginRef = useRef<{
    fixedIdx: number;
    originX: number;
    originY: number;
  }>({ fixedIdx: 0, originX: 0, originY: 0 });

  useEffect(() => {
    linesRef.current = effectiveLines;
  }, [effectiveLines]);

  useEffect(() => {
    selectionRef.current = selection;
  }, [selection]);

  useEffect(() => {
    closingTokenRef.current = null;
    if (!sessionToken) {
      if (isFloatingHiddenRef.current) {
        isFloatingHiddenRef.current = false;
        DeviceEventEmitter.emit('hideFloatingPlayer', false);
      }
      queueMicrotask(() => setIsDraggingHandle(false));
      return;
    }
    selectionRef.current = { start: 0, end: chars.length };
    queueMicrotask(() => setIsDraggingHandle(false));
    isFloatingHiddenRef.current = true;
    DeviceEventEmitter.emit('hideFloatingPlayer', true);
  }, [sessionToken, chars.length]);

  // 滚动导致浮层临时卸载时立刻复位拖选态，杜绝 isDraggingHandle 永久卡死隐藏菜单
  useEffect(() => {
    if (temporarilyHidden) {
      queueMicrotask(() => setIsDraggingHandle(false));
    }
  }, [temporarilyHidden]);

  useEffect(() => {
    if (!actionMessage || temporarilyHidden || isDraggingHandle) return;
    scaleAnim.setValue(0.93);
    opacityAnim.setValue(0);
    Animated.parallel([
      Animated.timing(scaleAnim, {
        toValue: 1,
        duration: 120,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(opacityAnim, {
        toValue: 1,
        duration: 120,
        useNativeDriver: true,
      }),
    ]).start();
  }, [actionMessage, temporarilyHidden, isDraggingHandle, scaleAnim, opacityAnim]);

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

  // 左右浮标持久桥接 + PanResponder（零震动、流畅逐字拖动；拖动期间自动隐藏功能栏，松手再出现）
  const [startBridge] = useState<HandleGestureBridge>(() => ({
    onGrant: () => {},
    onMove: () => {},
    onRelease: () => {},
  }));
  const [endBridge] = useState<HandleGestureBridge>(() => ({
    onGrant: () => {},
    onMove: () => {},
    onRelease: () => {},
  }));

  useEffect(() => {
    const tokenSnap = sessionToken;
    const makeHandlers = (side: 'start' | 'end'): HandleGestureBridge => ({
      onGrant: () => {
        setIsDraggingHandle(true);
        const cur = selectionRef.current;
        const lines = linesRef.current;
        const fixedIdx = side === 'start' ? cur.end : cur.start;
        const movingIdx = side === 'start' ? cur.start : cur.end;
        const pos = getCaretPosition(lines, movingIdx, side);
        dragOriginRef.current = {
          fixedIdx,
          originX: pos?.x ?? 0,
          originY: (pos?.y ?? 0) + (pos?.height ?? LINE_HEIGHT) / 2,
        };
      },
      onMove: (dx: number, dy: number) => {
        const lines = linesRef.current;
        if (!lines.length) return;
        const { fixedIdx, originX, originY } = dragOriginRef.current;
        const hitIdx = hitTestCharIndex(lines, originX + dx, originY + dy);
        let nextStart = Math.min(hitIdx, fixedIdx);
        let nextEnd = Math.max(hitIdx, fixedIdx);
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
          setSelectionState({ token: tokenSnap, start: nextStart, end: nextEnd });
        }
      },
      onRelease: () => {
        setIsDraggingHandle(false);
      },
    });
    updateHandleGestureBridge(startBridge, makeHandlers('start'));
    updateHandleGestureBridge(endBridge, makeHandlers('end'));
  }, [startBridge, endBridge, sessionToken]);

  const [startPanResponder] = useState(() => createSelectionHandlePanResponder(startBridge));
  const [endPanResponder] = useState(() => createSelectionHandlePanResponder(endBridge));

  const handleCloseImmediate = (afterDismiss?: () => void) => {
    if (closingTokenRef.current === sessionToken) return;
    closingTokenRef.current = sessionToken;
    scaleAnim.stopAnimation();
    opacityAnim.stopAnimation();
    if (isFloatingHiddenRef.current) {
      isFloatingHiddenRef.current = false;
      DeviceEventEmitter.emit('hideFloatingPlayer', false);
    }
    onClose();
    if (afterDismiss) afterDismiss();
  };

  const handleClose = (afterDismiss?: () => void) => {
    if (closingTokenRef.current === sessionToken) return;
    const tokenSnap = sessionToken;
    closingTokenRef.current = tokenSnap;
    Animated.parallel([
      Animated.timing(scaleAnim, { toValue: 0.92, duration: 85, useNativeDriver: true }),
      Animated.timing(opacityAnim, { toValue: 0, duration: 85, useNativeDriver: true }),
    ]).start(({ finished }) => {
      if (!finished || closingTokenRef.current !== tokenSnap) return;
      if (isFloatingHiddenRef.current) {
        isFloatingHiddenRef.current = false;
        DeviceEventEmitter.emit('hideFloatingPlayer', false);
      }
      onClose();
      if (afterDismiss) {
        if (dismissTimerRef.current) clearTimeout(dismissTimerRef.current);
        dismissTimerRef.current = setTimeout(() => {
          dismissTimerRef.current = null;
          afterDismiss();
        }, Platform.OS === 'ios' ? 36 : 10);
      }
    });
  };

  if (!actionMessage || temporarilyHidden) return null;

  const target = actionMessage;
  const { pageX, pageY, width, height } = target.layout;
  const openedAt = target.openedAt ?? 0;
  const isAudioMsg = target.type === 'audio' || target.subtype === 'SYNC_AUDIO';
  const isSaveable = target.type === 'image' || target.type === 'video';
  const locationData = (target.type || 'text') === 'text' ? parseLocationMessage(target.text || '') : null;
  const isCopyable = isInlineTextSelectable || Boolean(locationData);
  const isNudgeMsg =
    (target.type || 'text') === 'text' &&
    !target.subtype &&
    Boolean(parseNudgeMessage(target.text || '', true));
  const isSystemOrMetaMsg =
    isNudgeMsg ||
    target.type === 'action' ||
    target.type === 'system' ||
    target.subtype === 'SYNC_SYSTEM' ||
    target.subtype === 'SYNC_PARTNER_ACCEPTED' ||
    target.subtype === 'SYNC_PARTNER_REJECTED' ||
    target.subtype === 'SYNC_PARTNER_CANCELLED' ||
    target.subtype === 'SYNC_PARTNER_UNBOUND';
  const isQuotable = Boolean(onQuote) && !isSystemOrMetaMsg;
  const isFavoritable = !isSystemOrMetaMsg;
  const isForwardable =
    Boolean(onForward) &&
    !isSystemOrMetaMsg &&
    target.status !== 'failed' &&
    target.status !== 'error' &&
    target.status !== 'sending' &&
    (isInlineTextSelectable ||
      target.type === 'image' ||
      target.type === 'video' ||
      Boolean(locationData));
  const isTranscribable = Boolean(onTranscribeVoice) && isAudioMsg;
  const isRecallable =
    target.isMe &&
    target.type !== 'action' &&
    target.status !== 'failed' &&
    target.status !== 'error' &&
    target.status !== 'sending' &&
    openedAt > 0 &&
    openedAt - target.timestamp <= 2 * 60 * 1000;

  const selStart = Math.max(0, Math.min(selection.start, selection.end, chars.length));
  const selEnd = Math.min(chars.length, Math.max(selection.start, selection.end));

  const resolveSelectedText = (): string | undefined => {
    if (locationData && !isInlineTextSelectable) {
      return `${locationData.label} (${locationData.lat}, ${locationData.lng})`;
    }
    if (!isInlineTextSelectable) return target.text ?? undefined;
    const s = Math.max(0, Math.min(selectionRef.current.start, selectionRef.current.end, chars.length));
    const e = Math.min(chars.length, Math.max(selectionRef.current.start, selectionRef.current.end));
    if (e > s) {
      const piece = chars.slice(s, e).join('').trim();
      if (piece) return piece;
    }
    return fullText;
  };

  const resolveQuoteSelection = (): PartialQuoteSelection | undefined => {
    if (!isInlineTextSelectable) return undefined;
    return buildPartialQuoteSelection(chars, selectionRef.current.start, selectionRef.current.end);
  };

  const actions: {
    key: 'copy' | 'save' | 'transcribe' | 'quote' | 'forward' | 'favorite' | 'recall' | 'delete';
    label: string;
    icon: SemanticIconName;
    danger?: boolean;
  }[] = [];

  if (isCopyable) {
    actions.push({ key: 'copy', label: '复制', icon: 'copy' });
  } else if (isSaveable) {
    actions.push({ key: 'save', label: '保存', icon: 'download' });
  }
  if (isTranscribable) {
    actions.push({
      key: 'transcribe',
      label: isVoiceTranscriptVisible ? '收起' : '转文字',
      icon: 'danmakuOff',
    });
  }
  if (isQuotable) {
    actions.push({ key: 'quote', label: '引用', icon: 'chatBubbles' });
  }
  if (isForwardable) {
    actions.push({ key: 'forward', label: '转发', icon: 'forward' });
  }
  if (isFavoritable) {
    actions.push({ key: 'favorite', label: '收藏', icon: 'star' });
  }
  if (isRecallable) {
    actions.push({ key: 'recall', label: '撤回', icon: 'revoke' });
  }
  actions.push({ key: 'delete', label: '删除', icon: 'trash', danger: true });

  const handleActionPress = (
    key: 'copy' | 'save' | 'transcribe' | 'quote' | 'forward' | 'favorite' | 'recall' | 'delete',
  ) => {
    if (key === 'copy') {
      const text = resolveSelectedText();
      handleCloseImmediate(() => onCopy(text));
    } else if (key === 'save') {
      const url = target.mediaUrl;
      const snap = target;
      handleClose(() => onSave(url, snap));
    } else if (key === 'transcribe') {
      const snap = target;
      handleClose(() => onTranscribeVoice?.(snap));
    } else if (key === 'quote') {
      const snap = target;
      const quoteSel = resolveQuoteSelection();
      handleCloseImmediate(() => onQuote?.(snap, quoteSel));
    } else if (key === 'forward') {
      const snap = target;
      const selected = isInlineTextSelectable ? resolveSelectedText() : undefined;
      handleCloseImmediate(() => onForward?.(snap, selected));
    } else if (key === 'favorite') {
      const selected = isInlineTextSelectable ? resolveSelectedText() : undefined;
      onFavorite(selected);
      handleCloseImmediate();
    } else if (key === 'recall') {
      const id = target.id;
      handleClose(() => onRecall(id));
    } else if (key === 'delete') {
      const id = target.id;
      handleClose(() => onDelete(id));
    }
  };

  const itemCount = actions.length;
  const maxCardWidth = Math.max(220, viewWidth - 24);
  const cellWidth = Math.min(58, Math.floor((maxCardWidth - 16) / Math.max(1, itemCount)));
  const menuWidth = itemCount * cellWidth + 16;
  const menuHeight = 64;

  const topSafeLimit =
    typeof viewportTop === 'number' && viewportTop > 0 ? viewportTop : insets.top + 56;
  const bottomSafeLimit =
    typeof viewportBottom === 'number' && viewportBottom > topSafeLimit + 80
      ? viewportBottom - 8
      : viewHeight - Math.max(bottomInset, insets.bottom + 72) - 8;
  const aboveGap = 12;
  const belowGap = isInlineTextSelectable ? 30 : 12;
  const spaceAbove = pageY - topSafeLimit;
  const spaceBelow = bottomSafeLimit - (pageY + height);

  let top: number;
  if (spaceAbove >= menuHeight + aboveGap) {
    top = pageY - menuHeight - aboveGap;
  } else if (spaceBelow >= menuHeight + belowGap) {
    top = pageY + height + belowGap;
  } else {
    top =
      spaceAbove >= spaceBelow
        ? Math.max(topSafeLimit, pageY - menuHeight - aboveGap)
        : Math.min(bottomSafeLimit - menuHeight, pageY + height + belowGap);
  }

  let left = target.isMe ? pageX + width - menuWidth : pageX;
  if (left < 16) left = 16;
  if (left + menuWidth > viewWidth - 16) left = viewWidth - menuWidth - 16;

  const beforeText = chars.slice(0, selStart).join('');
  const selectedText = chars.slice(selStart, selEnd).join('');
  const afterText = chars.slice(selEnd).join('');

  const startCaret = isInlineTextSelectable ? getCaretPosition(effectiveLines, selStart, 'start') : null;
  const endCaret = isInlineTextSelectable ? getCaretPosition(effectiveLines, selEnd, 'end') : null;

  const handleTextLayout = (e: TextLayoutEvent) => {
    const rawLines = e.nativeEvent?.lines;
    if (!rawLines || !rawLines.length || !chars.length) return;
    const hasRealMeasure = rawLines.some((l) => l.width > 0 && l.height > 0);
    if (!hasRealMeasure) return;
    const next = buildMeasuredLines(rawLines, chars);
    const tokenSnap = sessionToken;
    setMeasuredState((prev) => {
      if (
        prev.token === tokenSnap &&
        prev.lines.length === next.length &&
        prev.lines.every(
          (p, idx) =>
            p.startIdx === next[idx]!.startIdx &&
            p.endIdx === next[idx]!.endIdx &&
            Math.abs(p.width - next[idx]!.width) < 0.5 &&
            Math.abs(p.y - next[idx]!.y) < 0.5,
        )
      ) {
        return prev;
      }
      return { token: tokenSnap, lines: next };
    });
  };

  const handleOverlayLayout = (e: LayoutChangeEvent) => {
    const { width: w, height: h } = e.nativeEvent.layout;
    if (w > 0 && h > 0) {
      setContainerSize((prev) =>
        prev && Math.abs(prev.width - w) < 1 && Math.abs(prev.height - h) < 1
          ? prev
          : { width: w, height: h },
      );
    }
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

  // 将原位选词气泡与浮标裁剪在顶栏与输入栏之间，底部额外预留 28px 给水滴浮标避免贴边被裁切
  const clipTop = Math.max(0, topSafeLimit - 4);
  const clipBottom = Math.max(0, viewHeight - bottomSafeLimit - 28);

  return (
    <View style={styles.overlayRoot} pointerEvents="box-none" onLayout={handleOverlayLayout}>
      {isInlineTextSelectable ? (
        <View
          pointerEvents="box-none"
          style={[styles.selectionClipStage, { top: clipTop, bottom: clipBottom }]}
        >
          {/* 原位高亮文本气泡：Pressable 吸收气泡内部轻触避免误关闭，width 向上取整 +0.5 消除亚像素换行错位 */}
          <Pressable
            onPress={() => {}}
            style={[
              styles.inlineBubbleShell,
              darkSurfaceBorder,
              {
                left: pageX,
                top: pageY - clipTop,
                width: Math.ceil(width) + 0.5,
                minHeight: height,
                backgroundColor: bubbleBg,
              },
            ]}
          >
            <Text
              onTextLayout={handleTextLayout}
              style={[
                styles.inlineBubbleText,
                fontScale !== 1 && { fontSize: Math.round(16 * fontScale), lineHeight: Math.round(LINE_HEIGHT * fontScale) },
                { color: bubbleTextColor },
              ]}
            >
              {beforeText}
              <Text style={{ backgroundColor: bubbleSelectionBg }}>{selectedText}</Text>
              {afterText}
            </Text>
          </Pressable>

          {/* 左浮标：热区严格向光标左侧展开（width 36），与右浮标 0 重叠 */}
          {startCaret ? (
            <View
              style={[
                styles.handleHitArea,
                {
                  left: pageX + BUBBLE_PAD_X + startCaret.x - 34,
                  top: pageY - clipTop + BUBBLE_PAD_Y + startCaret.y,
                  height: startCaret.height + 28,
                },
              ]}
              {...startPanResponder.panHandlers}
            >
              <View
                pointerEvents="none"
                style={[
                  styles.handleCaret,
                  { left: 33, height: startCaret.height, backgroundColor: handleColor },
                ]}
              />
              <View
                pointerEvents="none"
                style={[
                  styles.handleDropLeft,
                  {
                    left: 20,
                    top: startCaret.height - 1,
                    backgroundColor: handleColor,
                  },
                ]}
              />
            </View>
          ) : null}

          {/* 右浮标：热区严格向光标右侧展开（width 36），1 字短消息也互不遮挡 */}
          {endCaret ? (
            <View
              style={[
                styles.handleHitArea,
                {
                  left: pageX + BUBBLE_PAD_X + endCaret.x - 2,
                  top: pageY - clipTop + BUBBLE_PAD_Y + endCaret.y,
                  height: endCaret.height + 28,
                },
              ]}
              {...endPanResponder.panHandlers}
            >
              <View
                pointerEvents="none"
                style={[
                  styles.handleCaret,
                  { left: 1, height: endCaret.height, backgroundColor: handleColor },
                ]}
              />
              <View
                pointerEvents="none"
                style={[
                  styles.handleDropRight,
                  {
                    left: 1,
                    top: endCaret.height - 1,
                    backgroundColor: handleColor,
                  },
                ]}
              />
            </View>
          ) : null}
        </View>
      ) : null}

      {/* 横向紧凑操作菜单（拖选浮标期间暂时隐藏，松手后自动重新浮现；上下位置随滚动动态切换） */}
      {!isDraggingHandle ? (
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
          <GlassSurface
            dark={isDark}
            radius={16}
            style={[
              styles.card,
              isDark && {
                borderWidth: StyleSheet.hairlineWidth,
                borderColor: 'rgba(255,255,255,0.14)',
              },
            ]}
          >
            {actions.map((act) => {
              const color = act.danger ? palette.danger : palette.primaryText;
              return (
                <Pressable
                  key={act.key}
                  onPress={() => handleActionPress(act.key)}
                  accessibilityRole="button"
                  accessibilityLabel={act.label}
                  style={({ pressed }) => [
                    styles.actionCell,
                    { width: cellWidth },
                    pressed && styles.pressed,
                  ]}
                >
                  <SemanticIcon name={act.icon} size={22} color={color} />
                  <Text
                    numberOfLines={1}
                    style={[styles.actionLabel, font('500'), { color }]}
                  >
                    {act.label}
                  </Text>
                </Pressable>
              );
            })}
          </GlassSurface>
        </Animated.View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  overlayRoot: {
    ...StyleSheet.absoluteFill,
    zIndex: 85,
  },
  selectionClipStage: {
    position: 'absolute',
    left: 0,
    right: 0,
    overflow: 'hidden',
  },
  inlineBubbleShell: {
    position: 'absolute',
    zIndex: 92,
    borderRadius: RECT_BUBBLE_RADIUS,
    borderCurve: 'continuous',
    paddingHorizontal: BUBBLE_PAD_X,
    paddingVertical: BUBBLE_PAD_Y,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.12,
    shadowRadius: 12,
    elevation: Platform.OS === 'android' ? 2 : 4,
  },
  inlineBubbleText: {
    fontSize: 16,
    lineHeight: LINE_HEIGHT,
  },
  handleHitArea: {
    position: 'absolute',
    width: 36,
    zIndex: 96,
    elevation: 10,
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
  anchor: { position: 'absolute', zIndex: 100, elevation: Platform.OS === 'android' ? 0 : 14 },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8,
    paddingVertical: 6,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.18,
    shadowRadius: 20,
    elevation: Platform.OS === 'android' ? 0 : 14,
  },
  actionCell: {
    height: 52,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
  },
  actionLabel: {
    fontSize: 11,
    lineHeight: 14,
    includeFontPadding: false,
  },
  pressed: Platform.OS === 'ios' ? { opacity: 0.65 } : { opacity: 0.72 },
});
