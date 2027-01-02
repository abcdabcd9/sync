import type { LocalChatMessage } from '../../hooks/chat/useChatMessages';

export interface ParsedLocation {
  label: string;
  lat: string;
  lng: string;
}

export interface ParsedCallRecord {
  kind: 'audio' | 'video';
  title: string;
  subtitle: string;
  missed: boolean;
}

export interface PartialQuoteSelection {
  text: string;
  contextBefore?: string;
  contextAfter?: string;
}

/** 按字素簇切分文本，避免将 ❤️ / ☀️ / 👍🏽 / 👨‍👩‍👧‍👦 等复合 Emoji 拆成碎片 */
export function splitGraphemes(text: string): string[] {
  if (!text) return [];
  const IntlWithSegmenter = Intl as typeof Intl & {
    Segmenter?: new (
      locales?: string | string[],
      options?: { granularity?: 'grapheme' | 'word' | 'sentence' },
    ) => { segment: (input: string) => Iterable<{ segment: string }> };
  };
  if (typeof IntlWithSegmenter?.Segmenter === 'function') {
    try {
      const segmenter = new IntlWithSegmenter.Segmenter(undefined, { granularity: 'grapheme' });
      const out: string[] = [];
      for (const part of segmenter.segment(text)) {
        out.push(part.segment);
      }
      return out;
    } catch {}
  }
  return Array.from(text);
}

export function parseLocationMessage(text: string): ParsedLocation | null {
  const m = text.trim().match(/^\[位置\]\s*(.+?)\s*\((-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)\)$/);
  if (!m) return null;
  return {
    label: m[1]!.trim(),
    lat: m[2]!,
    lng: m[3]!,
  };
}

export function parseNudgeMessage(
  text: string,
  isMe: boolean,
  peerName?: string | null,
): string | null {
  const t = text.trim();
  const safePeer = peerName?.trim() || '好友';
  if (t === '[拍一拍]' || t.startsWith('[拍一拍]')) {
    const body = t.replace(/^\[拍一拍\]\s*/, '').trim();
    if (body === '自己') {
      return isMe ? '你 拍了拍 自己' : `${safePeer} 拍了拍 自己`;
    }
    if (!body || /^你\s*拍了拍/.test(body)) {
      return isMe ? `你 拍了拍 ${safePeer}` : `${safePeer} 拍了拍 你`;
    }
    return body;
  }
  if (t.startsWith('[震一下]')) return t.replace(/^\[震一下\]\s*/, '').trim() || '震了一下';
  return null;
}

export function parseCallRecordMessage(text: string): ParsedCallRecord | null {
  const t = text.trim();
  const completedMatch = t.match(/^(语音通话|视频通话)\s+(\d{2}:\d{2})$/);
  if (completedMatch) {
    return {
      kind: completedMatch[1] === '视频通话' ? 'video' : 'audio',
      title: completedMatch[1]!,
      subtitle: completedMatch[2]!,
      missed: false,
    };
  }
  const noAnswerMatch = t.match(/^(语音通话|视频通话)\s+对方未接听$/);
  if (noAnswerMatch) {
    return {
      kind: noAnswerMatch[1] === '视频通话' ? 'video' : 'audio',
      title: '对方未接听',
      subtitle: '点击回拨',
      missed: true,
    };
  }
  if (
    t === '未接语音来电' ||
    t === '语音通话已取消' ||
    t === '已拒绝语音通话' ||
    t === '对方已拒绝通话' ||
    t === '已取消通话'
  ) {
    return { kind: 'audio', title: t, subtitle: '点击回拨', missed: true };
  }
  if (t === '未接视频来电' || t === '视频通话已取消' || t === '已拒绝视频通话') {
    return { kind: 'video', title: t, subtitle: '点击回拨', missed: true };
  }
  return null;
}

/**
 * 统一判定是否为「普通文本气泡」：
 * 排除位置卡片、拍一拍/震一下灰底提示、文本型通话记录及空白文本，
 * 确保 ChatContextMenu 与 MessageBubble 的原位选词判断完全一致。
 */
export function isPlainTextBubble(
  msg: Pick<LocalChatMessage, 'type' | 'subtype' | 'text'> | null | undefined,
): boolean {
  if (!msg) return false;
  if ((msg.type || 'text') !== 'text') return false;
  if (msg.subtype) return false;
  const text = (msg.text || '').trim();
  if (!text) return false;
  if (parseLocationMessage(text)) return false;
  if (parseNudgeMessage(text, true)) return false;
  if (parseCallRecordMessage(text)) return false;
  return true;
}

/**
 * 根据字素选区 [startIdx, endIdx) 生成带前后文语境的部分引用载荷：
 * - 全选整条消息时返回纯 text（无 contextBefore/contextAfter）；
 * - 局部截选时保留选中片段前后各最多 12 字（再外侧用 `…` 衔接），让双方一眼看出摘自哪句话。
 */
export function buildPartialQuoteSelection(
  graphemes: readonly string[],
  startIdx: number,
  endIdx: number,
  contextWindow = 12,
): PartialQuoteSelection {
  const total = graphemes.length;
  const s = Math.max(0, Math.min(startIdx, endIdx, total));
  const e = Math.min(total, Math.max(startIdx, endIdx));
  const selectedRaw = graphemes.slice(s, e).join('');
  const selectedClean = selectedRaw.replace(/\s+/g, ' ').trim();
  if (!selectedClean) {
    return { text: graphemes.join('').replace(/\s+/g, ' ').trim() };
  }

  const beforeFull = graphemes.slice(0, s).join('').replace(/\s+/g, ' ');
  const afterFull = graphemes.slice(e).join('').replace(/\s+/g, ' ');
  const hasBefore = beforeFull.trim().length > 0;
  const hasAfter = afterFull.trim().length > 0;
  if (!hasBefore && !hasAfter) {
    return { text: selectedClean };
  }

  let contextBefore: string | undefined;
  if (hasBefore) {
    const beforeGr = splitGraphemes(beforeFull.trimStart());
    if (beforeGr.length > contextWindow) {
      contextBefore = `…${beforeGr.slice(-contextWindow).join('')}`;
    } else {
      contextBefore = beforeGr.join('');
    }
  }

  let contextAfter: string | undefined;
  if (hasAfter) {
    const afterGr = splitGraphemes(afterFull.trimEnd());
    if (afterGr.length > contextWindow) {
      contextAfter = `${afterGr.slice(0, contextWindow).join('')}…`;
    } else {
      contextAfter = afterGr.join('');
    }
  }

  return {
    text: selectedClean,
    ...(contextBefore ? { contextBefore } : {}),
    ...(contextAfter ? { contextAfter } : {}),
  };
}

/**
 * 将部分引用的前后文拆分为 3 级渐进透明度分段，形成平滑的文字淡入/淡出视觉过渡。
 */
export function buildContextFadeSegments(
  text: string,
  direction: 'in' | 'out',
  isDark: boolean,
): { text: string; color: string }[] {
  const gr = splitGraphemes(text);
  if (!gr.length) return [];
  const rgb = isDark ? '245,245,247' : '23,23,26';
  const alphas = direction === 'in' ? [0.22, 0.36, 0.54] : [0.54, 0.36, 0.22];
  if (gr.length === 1) {
    return [{ text: gr[0]!, color: `rgba(${rgb},${alphas[1]})` }];
  }
  if (gr.length === 2) {
    return [
      { text: gr[0]!, color: `rgba(${rgb},${alphas[0]})` },
      { text: gr[1]!, color: `rgba(${rgb},${alphas[2]})` },
    ];
  }
  const c1 = Math.ceil(gr.length / 3);
  const c2 = Math.ceil((gr.length * 2) / 3);
  return [
    { text: gr.slice(0, c1).join(''), color: `rgba(${rgb},${alphas[0]})` },
    { text: gr.slice(c1, c2).join(''), color: `rgba(${rgb},${alphas[1]})` },
    { text: gr.slice(c2).join(''), color: `rgba(${rgb},${alphas[2]})` },
  ].filter((seg) => seg.text.length > 0);
}
