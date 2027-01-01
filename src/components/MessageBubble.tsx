import type { ComponentRef } from 'react';
// --- START OF FILE src/components/MessageBubble.tsx ---
import type { LocalChatMessage } from '../hooks/chat/useChatMessages';
import type { ThemeColors } from '../types/settings';
import type { ChatActionMessage } from './ChatContextMenu';
import React, { useState, useEffect, useRef } from 'react';
import { View, Text, StyleSheet, Pressable, Platform, TouchableOpacity, Linking, ActivityIndicator } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { useSignedMediaUrl, getMemoryCachedSignedUrl, buildPublicStorageUrl } from '../hooks/chat/useSignedMediaUrl';
import { getMemoryLocalMedia, resolveLocalMedia, isLocalUri, normalizeFileUri } from '../services/mediaCache';
import { useAppTheme } from '../context/ThemeContext';
import SemanticIcon from './ui/SemanticIcon';
import ChatAvatar from './chat/ChatAvatar';
import { chatColors } from './chat/chatDesign';

const MEDIA_BUBBLE_WIDTH = 135;
const MEDIA_BUBBLE_HEIGHT = 180;
/** 文字/表情气泡、语音条、通话提示统一圆角矩形弧度（对齐邀请观影卡片的矩形视觉，彻底去除药丸圆形） */
const RECT_BUBBLE_RADIUS = 12;
/** 聊天室内头像尺寸与弧度：与近期聊天列表（48×48 r14，比例 0.29）保持完全一致 */
const CHAT_AVATAR_SIZE = 38;
const CHAT_AVATAR_RADIUS = 11;
const VOICE_MAX_DURATION_SEC = 60;
const VOICE_MIN_WIDTH = 112;
const VOICE_MAX_WIDTH = 236;
const VOICE_BUBBLE_BARS = [
  0.35, 0.55, 0.4, 0.78, 0.5, 0.95, 0.65, 0.42, 0.85, 0.52,
  0.92, 0.6, 0.38, 0.75, 0.48, 0.88, 0.58, 0.44, 0.72, 0.46,
  0.82, 0.54, 0.42, 0.7, 0.5, 0.64, 0.46, 0.34,
] as const;

function computeVoiceBubbleMetrics(durationSec: number | null | undefined): {
  width: number;
  barCount: number;
} {
  const clamped = Math.max(1, Math.min(VOICE_MAX_DURATION_SEC, Math.round(durationSec || 1)));
  // 平方根曲线：短语音（1–15s）长度变化清晰可感，长语音（30–60s）平滑延展且绝不溢出小屏
  const ratio = Math.sqrt((clamped - 1) / (VOICE_MAX_DURATION_SEC - 1));
  const width = Math.round(VOICE_MIN_WIDTH + ratio * (VOICE_MAX_WIDTH - VOICE_MIN_WIDTH));
  const barCount = Math.max(6, Math.min(VOICE_BUBBLE_BARS.length, Math.floor((width - 86) / 5)));
  return { width, barCount };
}

export type BubbleMessage = LocalChatMessage & { uri?: string | null };

export interface VoiceTranscriptDisplay {
  status: 'loading' | 'done' | 'error';
  text?: string;
  error?: string;
  visible: boolean;
}

interface MessageBubbleProps {
  item: BubbleMessage;
  palette: ThemeColors;
  peerName?: string | null;
  peerId?: string | null;
  peerAvatarUrl?: string | null;
  selfId?: string | null;
  selfName?: string | null;
  selfAvatarUrl?: string | null;
  /** 抖音式连续消息分组：仅当前连续消息组的首条展示头像，其余以等宽占位对齐 */
  showAvatar?: boolean;
  /** 紧接下一条仍为同一发送者且未被截断时收紧垂直间距，增强同组视觉整体感 */
  isGroupedWithNext?: boolean;
  /** 点击对方头像时跳转联系人详情 */
  onPressPeerAvatar?: () => void;
  /** 仅会话最新一条消息为己方消息时显示已读/未读回执（iMessage 风格） */
  showReceipt?: boolean;
  /** 点击引用块跳转至原消息时的短暂高亮态 */
  isHighlighted?: boolean;
  /** 已有语音条转文字状态（长按语音条触发） */
  voiceTranscript?: VoiceTranscriptDisplay | null;
  onJumpToMessage?: (msgId: string) => void;
  onCopyTranscript?: (text: string) => void;
  onHideTranscript?: (msgId: string) => void;
  onRetryTranscript?: (item: BubbleMessage) => void;
  onPreviewMedia: (item: BubbleMessage) => void;
  isPlaying?: boolean;
  audioProgress?: number;
  audioCurrentTime?: number;
  onToggleAudio: (id: string, url: string, opts: { isLocal: boolean }) => void;
  onAudioFinish?: () => void;
  onLongPressMessage?: (item: ChatActionMessage) => void;
  onJoinCinema: (roomId: string) => void;
  onAcceptPartner: (item: BubbleMessage) => void;
  onRejectPartner: (item: BubbleMessage) => void;
  onResendMessage?: (item: BubbleMessage) => void;
  onRedialCall?: (kind: 'audio' | 'video') => void;
}

function parseLocationMessage(text: string): {
  label: string;
  lat: string;
  lng: string;
} | null {
  const m = text.trim().match(/^\[位置\]\s*(.+?)\s*\((-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)\)$/);
  if (!m) return null;
  return {
    label: m[1]!.trim(),
    lat: m[2]!,
    lng: m[3]!,
  };
}

function parseNudgeMessage(text: string, isMe: boolean, peerName?: string | null): string | null {
  const t = text.trim();
  const safePeer = peerName?.trim() || '好友';
  if (t === '[拍一拍]' || t.startsWith('[拍一拍]')) {
    const body = t.replace(/^\[拍一拍\]\s*/, '').trim();
    if (!body || /^你\s*拍了拍/.test(body)) {
      return isMe ? `你 拍了拍 ${safePeer}` : `${safePeer} 拍了拍 你`;
    }
    return body;
  }
  if (t.startsWith('[震一下]')) return t.replace(/^\[震一下\]\s*/, '').trim() || '震了一下';
  return null;
}

function parseCallRecordMessage(text: string): {
  kind: 'audio' | 'video';
  title: string;
  subtitle: string;
  missed: boolean;
} | null {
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
    return {
      kind: 'audio',
      title: t,
      subtitle: '点击回拨',
      missed: true,
    };
  }
  if (t === '未接视频来电' || t === '视频通话已取消' || t === '已拒绝视频通话') {
    return {
      kind: 'video',
      title: t,
      subtitle: '点击回拨',
      missed: true,
    };
  }
  return null;
}

export default React.memo(function MessageBubble({
  item,
  palette,
  peerName,
  peerId,
  peerAvatarUrl,
  selfId,
  selfName,
  selfAvatarUrl,
  showAvatar = true,
  isGroupedWithNext = false,
  onPressPeerAvatar,
  showReceipt = false,
  isHighlighted = false,
  voiceTranscript = null,
  onJumpToMessage,
  onCopyTranscript,
  onHideTranscript,
  onRetryTranscript,
  onPreviewMedia,
  isPlaying,
  audioProgress = 0,
  audioCurrentTime = 0,
  onToggleAudio,
  onLongPressMessage,
  onJoinCinema,
  onAcceptPartner,
  onRejectPartner,
  onResendMessage,
  onRedialCall,
}: MessageBubbleProps) {
  const { isDark } = useAppTheme();
  const chatTheme = isDark ? chatColors.dark : chatColors.light;
  const isMe = item.isMe;
  let msgType = item.type || 'text';
  let displayText = item.text || '';
  let isCinemaEnded = false;

  if (item.subtype) {
    switch (item.subtype) {
      case 'SYNC_CINEMA_INVITE':
        msgType = 'cinema_invite';
        break;
      case 'SYNC_CINEMA_ENDED':
        msgType = 'cinema_invite';
        isCinemaEnded = true;
        break;
      case 'SYNC_PARTNER_INVITE':
        msgType = 'partner_invite';
        break;
      case 'SYNC_PARTNER_ACCEPTED':
        msgType = 'action';
        displayText = '你们已成为健康搭子！';
        break;
      case 'SYNC_PARTNER_REJECTED':
        msgType = 'action';
        displayText = '已拒绝健康搭子邀请';
        break;
      case 'SYNC_PARTNER_UNBOUND':
        msgType = 'action';
        displayText = '已解除健康守护伴侣关系';
        break;
      case 'SYNC_SYSTEM':
        msgType = 'action';
        break;
      default:
        break;
    }
  }

  if (msgType === 'action' && !item.subtype && displayText === '撤回了一条消息' && !isMe) {
    displayText = '对方撤回了一条消息';
  }

  const bubbleRef = useRef<ComponentRef<typeof View> | null>(null);

  const needsMedia = msgType === 'image' || msgType === 'video' || msgType === 'audio';

  const mediaKind = msgType === 'audio' ? 'audio' : msgType === 'video' ? 'video' : 'image';
  const [sandboxMediaState, setSandboxMediaState] = useState<{
    id: string;
    uri: string | null;
    thumbUri: string | null;
    localBroken: boolean;
    thumbBroken: boolean;
  }>(() => ({
    id: item.id,
    uri: getMemoryLocalMedia(item.id, mediaKind),
    thumbUri: getMemoryLocalMedia(item.id, 'thumb'),
    localBroken: false,
    thumbBroken: false,
  }));
  const sandboxUri =
    sandboxMediaState.id === item.id
      ? sandboxMediaState.localBroken
        ? null
        : sandboxMediaState.uri
      : getMemoryLocalMedia(item.id, mediaKind);
  const sandboxThumbUri =
    sandboxMediaState.id === item.id
      ? sandboxMediaState.thumbBroken
        ? null
        : sandboxMediaState.thumbUri
      : getMemoryLocalMedia(item.id, 'thumb');
  const localBroken = sandboxMediaState.id === item.id && sandboxMediaState.localBroken;
  const thumbBroken = sandboxMediaState.id === item.id && sandboxMediaState.thumbBroken;
  const [invitePosterFailedId, setInvitePosterFailedId] = useState<string | null>(null);
  const invitePosterFailed = invitePosterFailedId === item.id;

  useEffect(() => {
    if (!needsMedia || !item.id) return;
    let cancelled = false;
    const msgId = item.id;
    const memUri = getMemoryLocalMedia(msgId, mediaKind);
    const memThumb = getMemoryLocalMedia(msgId, 'thumb');
    if (!memUri) {
      resolveLocalMedia(msgId, mediaKind).then((uri) => {
        if (!cancelled && uri) {
          setSandboxMediaState((prev) =>
            prev.id === msgId
              ? { ...prev, uri }
              : { id: msgId, uri, thumbUri: memThumb, localBroken: false, thumbBroken: false },
          );
        }
      }).catch(() => {});
    }
    if (!memThumb && (msgType === 'video' || msgType === 'image')) {
      resolveLocalMedia(msgId, 'thumb').then((uri) => {
        if (!cancelled && uri) {
          setSandboxMediaState((prev) =>
            prev.id === msgId
              ? { ...prev, thumbUri: uri }
              : { id: msgId, uri: memUri, thumbUri: uri, localBroken: false, thumbBroken: false },
          );
        }
      }).catch(() => {});
    }
    return () => { cancelled = true; };
  }, [needsMedia, item.id, mediaKind, msgType]);

  const rawAudioPath = (() => {
    if (msgType !== 'audio' && item.subtype !== 'SYNC_AUDIO') return null;
    const candidates = [item.mediaUrl, item.text];
    for (const raw of candidates) {
      if (typeof raw !== 'string') continue;
      const cleaned = raw.replace(/^\[SYNC_AUDIO\]\s*/i, '').trim();
      if (cleaned) return cleaned;
    }
    return null;
  })();

  const { url: signedMediaUrl, retry: retryMediaUrl } = useSignedMediaUrl(needsMedia ? item.mediaUrl : null);
  const { url: signedThumbUrl, retry: retryThumbUrl } = useSignedMediaUrl(needsMedia ? item.thumbnailUrl : null);
  const { url: signedAudioUrl } = useSignedMediaUrl(rawAudioPath);

  const isHttpUrl = (v: unknown): v is string =>
    typeof v === 'string' && /^https?:\/\//i.test(v.trim());

  const rawDisplayUri = localBroken ? null : (sandboxUri || item.localUri || item.uri || null);
  const displayUri = (isLocalUri(rawDisplayUri) ? normalizeFileUri(rawDisplayUri) : null)
    || signedMediaUrl
    || (isHttpUrl(item.mediaUrl) ? item.mediaUrl : null)
    || null;

  const rawDisplayThumbUri = thumbBroken
    ? (localBroken ? null : (sandboxUri || item.localUri || item.uri || null))
    : (sandboxThumbUri || item.localThumbUri || (localBroken ? null : (sandboxUri || item.localUri || item.uri || null)));
  const displayThumbUri = (isLocalUri(rawDisplayThumbUri) ? normalizeFileUri(rawDisplayThumbUri) : null)
    || signedThumbUrl
    || (isHttpUrl(item.thumbnailUrl) ? item.thumbnailUrl : null)
    || signedMediaUrl
    || (isHttpUrl(item.mediaUrl) ? item.mediaUrl : null)
    || null;

  // 本地沙盒缩略图优先于远程签名图，彻底消除离线白屏与签名返回瞬间的闪烁切换
  const rawVideoPosterLocal = thumbBroken ? null : (sandboxThumbUri || item.localThumbUri || null);
  const videoPosterUri = (isLocalUri(rawVideoPosterLocal) ? normalizeFileUri(rawVideoPosterLocal) : null)
    || signedThumbUrl
    || getMemoryCachedSignedUrl(item.thumbnailUrl)
    || (isHttpUrl(item.thumbnailUrl) ? item.thumbnailUrl : null)
    || null;

  const isFailed = item.status === 'failed' || item.status === 'error';
  const isSending = item.status === 'sending';
  const receiptLabel = isSending ? '发送中' : item.isRead ? '已读' : '未读';

  const handlePlayAudio = async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);

    let localSandboxPath = sandboxUri || getMemoryLocalMedia(item.id, 'audio');
    if (!localSandboxPath) {
      try {
        localSandboxPath = await resolveLocalMedia(item.id, 'audio');
      } catch {}
    }
    if (!localSandboxPath) {
      localSandboxPath = item.localUri || item.uri || null;
    }

    const isLocalFile = isLocalUri(localSandboxPath);
    const localPlayUri = isLocalFile ? normalizeFileUri(localSandboxPath) : null;

    // 🚨 重发修复：云端兜底链只接受「非本地 URI」的值。
    //    若 mediaUrl 仍是 file://（尚未补传成功），把它当云端地址会让播放器
    //    在对方设备上直接失败（静默无声）。
    const cloudPlayUri = signedAudioUrl
      || getMemoryCachedSignedUrl(rawAudioPath)
      || signedMediaUrl
      || buildPublicStorageUrl(rawAudioPath)
      || (isHttpUrl(item.mediaUrl) ? item.mediaUrl : null)
      || null;

    const audioUri = localPlayUri || cloudPlayUri;

    if (!audioUri) return;
    onToggleAudio(item.id, audioUri, { isLocal: !!localPlayUri });
  };

  const formatAudioClock = (sec: number | null | undefined) => {
    const safe = Math.max(0, Math.min(VOICE_MAX_DURATION_SEC, Math.round(sec || 0)));
    const m = Math.floor(safe / 60);
    const s = safe % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  };

  const voiceMetrics = msgType === 'audio' ? computeVoiceBubbleMetrics(item.duration) : null;
  const darkSurfaceBorder = isDark
    ? { borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(255,255,255,0.13)' }
    : undefined;

  const triggerLongPressMenu = () => {
    if (!onLongPressMessage) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
    bubbleRef.current?.measure((_x, _y, width, height, pageX, pageY) => {
      onLongPressMessage({ ...item, layout: { pageX, pageY, width, height } });
    });
  };

  const rowSpacingStyle = isGroupedWithNext ? styles.messageRowGrouped : undefined;

  const renderAvatarSlot = () => {
    const slotStyle = isMe ? styles.avatarSlotMe : styles.avatarSlotOther;
    if (!showAvatar) {
      return <View style={[styles.avatarPlaceholder, slotStyle]} pointerEvents="none" />;
    }
    const avatarNode = (
      <ChatAvatar
        seed={isMe ? (selfId || 'self') : (peerId || peerName || 'peer')}
        name={isMe ? (selfName || '我') : (peerName || '好友')}
        avatarUrl={isMe ? selfAvatarUrl : peerAvatarUrl}
        size={CHAT_AVATAR_SIZE}
        radius={CHAT_AVATAR_RADIUS}
        dark={isDark}
      />
    );
    if (!isMe && onPressPeerAvatar) {
      return (
        <Pressable
          onPress={onPressPeerAvatar}
          style={({ pressed }) => [
            styles.avatarSlot,
            slotStyle,
            pressed && Platform.OS === 'ios' && { opacity: 0.78 },
          ]}
          accessibilityRole="button"
          accessibilityLabel={`查看 ${peerName || '好友'} 资料`}
        >
          {avatarNode}
        </Pressable>
      );
    }
    return <View style={[styles.avatarSlot, slotStyle]}>{avatarNode}</View>;
  };

  const renderFailedBadge = () => {
    if (!isMe || !isFailed) return null;
    return (
      <TouchableOpacity
        style={styles.failedBadge}
        onPress={() => {
          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
          onResendMessage?.(item);
        }}
        hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
        accessibilityRole="button"
        accessibilityLabel="发送失败，点击重发"
      >
        <Ionicons name="alert-circle" size={20} color="#FF3B30" />
      </TouchableOpacity>
    );
  };

  const renderBottomReceipt = () => {
    if (!isMe || isFailed || (!isSending && !showReceipt)) return null;
    return (
      <View style={styles.bottomReceiptRow}>
        {!isSending && item.isRead && (
          <ChatAvatar
            seed={peerId || peerName || 'peer'}
            name={peerName || '好友'}
            avatarUrl={peerAvatarUrl}
            size={14}
            radius={7}
            dark={isDark}
          />
        )}
        <Text
          style={[
            styles.receiptTag,
            { color: item.isRead ? chatTheme.mutedText : chatTheme.secondaryText },
          ]}
        >
          {receiptLabel}
        </Text>
      </View>
    );
  };

  const renderReplyQuote = () => {
    const q = item.replyTo;
    if (!q || !q.preview) return null;
    const label = q.senderName ? `${q.senderName}: ${q.preview}` : q.preview;
    return (
      <Pressable
        onPress={() => {
          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
          onJumpToMessage?.(q.msgId);
        }}
        style={({ pressed }) => [
          styles.replyQuoteBox,
          {
            backgroundColor: isDark ? '#2a2d36' : '#e6e8ef',
            borderColor: isDark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.06)',
          },
          pressed && Platform.OS === 'ios' && { opacity: 0.72 },
        ]}
        accessibilityRole="button"
        accessibilityLabel={`引用消息，${label}`}
      >
        <View style={[styles.replyQuoteBar, { backgroundColor: chatTheme.accent }]} />
        <View style={styles.replyQuoteContent}>
          {q.senderName ? (
            <Text style={[styles.replyQuoteSender, { color: chatTheme.primaryText }]}>
              {q.senderName}
            </Text>
          ) : null}
          <Text style={[styles.replyQuoteText, { color: chatTheme.secondaryText }]}>
            {q.preview}
          </Text>
        </View>
      </Pressable>
    );
  };

  const renderVoiceTranscript = () => {
    if (msgType !== 'audio' || !voiceTranscript?.visible) return null;
    const cardBg = isDark ? '#282b34' : '#ffffff';
    const cardBorder = isDark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.07)';
    const pillBgNeutral = isDark ? 'rgba(255,255,255,0.08)' : 'rgba(60,60,67,0.07)';
    const minCardWidth = voiceMetrics ? Math.max(176, voiceMetrics.width) : 176;
    return (
      <View
        style={[
          styles.transcriptCard,
          !isDark && styles.transcriptCardLightShadow,
          { backgroundColor: cardBg, borderColor: cardBorder, minWidth: minCardWidth },
        ]}
      >
        {voiceTranscript.status === 'loading' ? (
          <View style={styles.transcriptLoadingRow}>
            <ActivityIndicator size="small" color={chatTheme.accent} />
            <Text style={[styles.transcriptLoadingText, { color: chatTheme.secondaryText }]}>
              正在识别语音…
            </Text>
          </View>
        ) : voiceTranscript.status === 'error' ? (
          <View style={styles.transcriptErrorWrap}>
            <View style={styles.transcriptErrorHeader}>
              <Ionicons name="alert-circle-outline" size={16} color={chatTheme.danger} />
              <Text style={[styles.transcriptErrorText, { color: chatTheme.danger }]}>
                {voiceTranscript.error || '转文字失败'}
              </Text>
            </View>
            <View style={[styles.transcriptDivider, { backgroundColor: chatTheme.divider }]} />
            <View style={styles.transcriptFooter}>
              <Pressable
                onPress={() => {
                  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                  onRetryTranscript?.(item);
                }}
                hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                style={({ pressed }) => [
                  styles.transcriptPillBtn,
                  { backgroundColor: chatTheme.accentSoft },
                  pressed && { opacity: 0.72 },
                ]}
              >
                <Ionicons name="refresh" size={13} color={chatTheme.accent} />
                <Text style={[styles.transcriptActionText, { color: chatTheme.accent }]}>重试</Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                  onHideTranscript?.(item.id);
                }}
                hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                style={({ pressed }) => [
                  styles.transcriptPillBtn,
                  { backgroundColor: pillBgNeutral },
                  pressed && { opacity: 0.72 },
                ]}
              >
                <Text style={[styles.transcriptActionText, { color: chatTheme.secondaryText }]}>关闭</Text>
              </Pressable>
            </View>
          </View>
        ) : (
          <Pressable
            onLongPress={() => {
              if (voiceTranscript.text) {
                Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                onCopyTranscript?.(voiceTranscript.text);
              }
            }}
          >
            <View style={styles.transcriptHeaderRow}>
              <Ionicons name="document-text-outline" size={12} color={chatTheme.mutedText} />
              <Text style={[styles.transcriptTag, { color: chatTheme.mutedText }]}>语音转文字</Text>
            </View>
            <Text style={[styles.transcriptBody, { color: chatTheme.primaryText }]}>
              {voiceTranscript.text}
            </Text>
            <View style={[styles.transcriptDivider, { backgroundColor: chatTheme.divider }]} />
            <View style={styles.transcriptFooter}>
              <Pressable
                onPress={() => {
                  if (voiceTranscript.text) {
                    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                    onCopyTranscript?.(voiceTranscript.text);
                  }
                }}
                hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                style={({ pressed }) => [
                  styles.transcriptPillBtn,
                  { backgroundColor: chatTheme.accentSoft },
                  pressed && { opacity: 0.72 },
                ]}
              >
                <Ionicons name="copy-outline" size={13} color={chatTheme.accent} />
                <Text style={[styles.transcriptActionText, { color: chatTheme.accent }]}>复制</Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                  onHideTranscript?.(item.id);
                }}
                hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                style={({ pressed }) => [
                  styles.transcriptPillBtn,
                  { backgroundColor: pillBgNeutral },
                  pressed && { opacity: 0.72 },
                ]}
              >
                <Ionicons name="chevron-up" size={13} color={chatTheme.secondaryText} />
                <Text style={[styles.transcriptActionText, { color: chatTheme.secondaryText }]}>收起</Text>
              </Pressable>
            </View>
          </Pressable>
        )}
      </View>
    );
  };

  const renderMessageRow = (contentNode: React.ReactNode, columnStyle?: object) => (
    <View
      style={[
        styles.messageRow,
        isMe ? styles.messageRowMe : styles.messageRowOther,
        rowSpacingStyle,
        isHighlighted && {
          backgroundColor: isDark ? 'rgba(64, 156, 255, 0.16)' : 'rgba(0, 122, 255, 0.1)',
          borderRadius: 12,
          paddingVertical: 4,
          paddingHorizontal: 4,
          marginHorizontal: -4,
        },
      ]}
    >
      {!isMe && renderAvatarSlot()}
      <View
        style={[
          styles.contentColumn,
          isMe ? styles.contentColumnMe : styles.contentColumnOther,
          showAvatar && styles.contentColumnOffset,
          columnStyle,
        ]}
      >
        <View style={styles.bubbleInlineRow}>
          {renderFailedBadge()}
          {contentNode}
        </View>
        {renderReplyQuote()}
        {renderVoiceTranscript()}
        {renderBottomReceipt()}
      </View>
      {isMe && renderAvatarSlot()}
    </View>
  );

  const callRecord = (msgType === 'action' || msgType === 'text') ? parseCallRecordMessage(displayText) : null;
  if (callRecord) {
    return renderMessageRow(
      <View ref={bubbleRef} collapsable={false}>
        <Pressable
          onPress={() => {
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
            onRedialCall?.(callRecord.kind);
          }}
          delayLongPress={250}
          onLongPress={triggerLongPressMenu}
          accessibilityRole="button"
          accessibilityLabel={`${callRecord.title}，${callRecord.subtitle}`}
          style={({ pressed }) => [
            styles.callRecordBubble,
            !isMe && darkSurfaceBorder,
            {
              backgroundColor: isMe ? chatTheme.bubbleOutBg : chatTheme.bubbleInBg,
              borderRadius: RECT_BUBBLE_RADIUS,
              opacity: pressed && Platform.OS === 'ios' ? 0.8 : 1,
            },
          ]}
        >
          <View
            style={[
              styles.callRecordIconCircle,
              {
                backgroundColor: isMe
                  ? 'rgba(255,255,255,0.2)'
                  : callRecord.missed
                    ? 'rgba(255,59,48,0.14)'
                    : chatTheme.accentSoft,
              },
            ]}
          >
            <Ionicons
              name={callRecord.kind === 'video' ? 'videocam' : 'call'}
              size={16}
              color={
                isMe
                  ? '#ffffff'
                  : callRecord.missed
                    ? chatTheme.danger
                    : chatTheme.accent
              }
            />
          </View>
          <View style={styles.callRecordTextCol}>
            <Text
              style={[
                styles.callRecordTitle,
                {
                  color: isMe
                    ? chatTheme.bubbleOutText
                    : callRecord.missed
                      ? chatTheme.danger
                      : chatTheme.bubbleInText,
                },
              ]}
            >
              {callRecord.title}
            </Text>
            <Text
              style={[
                styles.callRecordSub,
                {
                  color: isMe
                    ? 'rgba(255,255,255,0.82)'
                    : chatTheme.secondaryText,
                },
              ]}
            >
              {callRecord.subtitle}
            </Text>
          </View>
        </Pressable>
      </View>,
    );
  }

  if (msgType === 'action' || msgType === 'system') return <View style={styles.actionMessageContainer}><Text style={styles.actionMessageText}>{displayText}</Text></View>;

  const nudgeText = msgType === 'text' ? parseNudgeMessage(displayText, isMe, peerName) : null;
  if (nudgeText) {
    return (
      <View style={[styles.actionMessageContainer, { flexDirection: 'row', justifyContent: 'center', gap: 6 }]}>
        {isMe && isFailed && (
          <TouchableOpacity
            style={styles.failedBadge}
            onPress={() => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
              onResendMessage?.(item);
            }}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            accessibilityRole="button"
            accessibilityLabel="发送失败，点击重发"
          >
            <Ionicons name="alert-circle" size={20} color="#FF3B30" />
          </TouchableOpacity>
        )}
        <View ref={bubbleRef} collapsable={false}>
          <Pressable delayLongPress={250} onLongPress={triggerLongPressMenu}>
            <Text
              style={[
                styles.actionMessageText,
                {
                  color: chatTheme.secondaryText,
                  backgroundColor: isDark ? 'rgba(255,255,255,0.08)' : 'rgba(60,60,67,0.08)',
                },
              ]}
            >
              {nudgeText}
            </Text>
          </Pressable>
        </View>
      </View>
    );
  }

  const locationData = msgType === 'text' ? parseLocationMessage(displayText) : null;
  if (locationData) {
    const openInMaps = () => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      const q = encodeURIComponent(locationData.label);
      const url = Platform.select({
        ios: `http://maps.apple.com/?ll=${locationData.lat},${locationData.lng}&q=${q}`,
        default: `https://maps.google.com/?q=${locationData.lat},${locationData.lng}(${q})`,
      });
      if (url) Linking.openURL(url).catch(() => {});
    };
    return renderMessageRow(
      <View ref={bubbleRef} collapsable={false}>
        <Pressable
          onPress={openInMaps}
          delayLongPress={250}
          onLongPress={triggerLongPressMenu}
          style={({ pressed }) => [
            styles.locationCard,
            {
              backgroundColor: chatTheme.cardBg,
              borderColor: chatTheme.divider,
              opacity: pressed && Platform.OS === 'ios' ? 0.84 : 1,
            },
          ]}
        >
          <View
            style={[
              styles.locationMapPreview,
              { backgroundColor: isDark ? '#253142' : '#DCE8F7' },
            ]}
          >
            <View
              style={[
                styles.locationMapRoadH,
                { backgroundColor: isDark ? 'rgba(255,255,255,0.1)' : 'rgba(255,255,255,0.75)' },
              ]}
            />
            <View
              style={[
                styles.locationMapRoadV,
                { backgroundColor: isDark ? 'rgba(255,255,255,0.08)' : 'rgba(255,255,255,0.6)' },
              ]}
            />
            <View style={[styles.locationPinRing, { backgroundColor: 'rgba(0,122,255,0.18)' }]}>
              <View style={styles.locationPinBadge}>
                <Ionicons name="location" size={16} color="#FFFFFF" />
              </View>
            </View>
          </View>
          <View style={styles.locationMeta}>
            <Text
              numberOfLines={1}
              style={[styles.locationTitle, { color: chatTheme.primaryText }]}
            >
              {locationData.label}
            </Text>
            <Text
              numberOfLines={1}
              style={[styles.locationCoords, { color: chatTheme.secondaryText }]}
            >
              {locationData.lat}, {locationData.lng}
            </Text>
          </View>
        </Pressable>
      </View>,
      styles.cardWrapper,
    );
  }

  if (msgType === 'cinema_invite') {
    let inviteMovieTitle = '';
    let inviteEpisode = '';
    if (typeof item.mediaUrl === 'string' && item.mediaUrl.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(item.mediaUrl) as { title?: unknown; episode?: unknown };
        if (typeof parsed?.title === 'string') inviteMovieTitle = parsed.title.trim();
        if (typeof parsed?.episode === 'string') inviteEpisode = parsed.episode.trim();
      } catch {}
    }
    const invitePosterUri =
      !invitePosterFailed &&
      typeof item.thumbnailUrl === 'string' &&
      /^https?:\/\//i.test(item.thumbnailUrl.trim())
        ? item.thumbnailUrl.trim()
        : null;
    const inviteCardTitle = inviteMovieTitle || '一起看电影';
    const inviteCardSubtitle = isCinemaEnded
      ? '本次同步放映已结束'
      : inviteEpisode
        ? `${inviteEpisode} 邀请你同步观影`
        : '邀请你同步观影';

    return renderMessageRow(
      <View ref={bubbleRef} collapsable={false}>
        <Pressable delayLongPress={250} onLongPress={triggerLongPressMenu}>
          <View style={[styles.inviteCard, darkSurfaceBorder, { backgroundColor: chatTheme.cardBg }]}>
            <View style={styles.inviteHeader}>
              <View
                style={[
                  styles.inviteIconBox,
                  invitePosterUri && styles.invitePosterBox,
                  { backgroundColor: isCinemaEnded ? chatTheme.divider : chatTheme.accentSoft },
                ]}
              >
                {invitePosterUri ? (
                  <>
                    <Image
                      source={{ uri: invitePosterUri }}
                      style={StyleSheet.absoluteFill}
                      contentFit="cover"
                      cachePolicy="memory-disk"
                      transition={0}
                      onError={() => setInvitePosterFailedId(item.id)}
                    />
                    {isCinemaEnded ? (
                      <View
                        style={[
                          StyleSheet.absoluteFill,
                          { backgroundColor: 'rgba(0,0,0,0.45)' },
                        ]}
                      />
                    ) : null}
                  </>
                ) : (
                  <SemanticIcon name="cinema" size={24} color={isCinemaEnded ? chatTheme.mutedText : chatTheme.accent} />
                )}
              </View>
              <View style={styles.inviteMeta}>
                <Text
                  numberOfLines={2}
                  style={[styles.inviteTitle, { color: isCinemaEnded ? chatTheme.mutedText : chatTheme.primaryText }]}
                >
                  {inviteCardTitle}
                </Text>
                <Text
                  numberOfLines={1}
                  style={[styles.inviteSub, { color: chatTheme.secondaryText }]}
                >
                  {inviteCardSubtitle}
                </Text>
              </View>
            </View>
            <TouchableOpacity
              style={[
                styles.invitePrimaryBtn,
                { backgroundColor: isCinemaEnded ? chatTheme.divider : chatTheme.bubbleOutBg },
              ]}
              onPress={() => onJoinCinema(displayText)}
              activeOpacity={isCinemaEnded || Platform.OS === 'android' ? 1 : 0.8}
              disabled={isCinemaEnded}
            >
              <Text style={[styles.invitePrimaryText, { color: isCinemaEnded ? chatTheme.mutedText : '#FFFFFF' }]}>
                {isCinemaEnded ? '已失效' : '加入影院'}
              </Text>
            </TouchableOpacity>
          </View>
        </Pressable>
      </View>,
      styles.cardWrapper,
    );
  }

  if (msgType === 'partner_invite') {
    return renderMessageRow(
      <View ref={bubbleRef} collapsable={false}>
        <Pressable delayLongPress={250} onLongPress={triggerLongPressMenu}>
          <View style={[styles.inviteCard, darkSurfaceBorder, { backgroundColor: chatTheme.cardBg }]}>
            <View style={styles.inviteHeader}>
              <View style={[styles.inviteIconBox, { backgroundColor: chatTheme.accentSoft }]}>
                <SemanticIcon name="personCircle" size={24} color={chatTheme.accent} />
              </View>
              <View style={styles.inviteMeta}>
                <Text style={[styles.inviteTitle, { color: chatTheme.primaryText }]}>搭子邀请</Text>
                <Text style={[styles.inviteSub, { color: chatTheme.secondaryText }]}>
                  {isMe ? '已发送搭子邀请，等待对方回应' : '邀请你成为搭子，健康数据默认不共享'}
                </Text>
              </View>
            </View>
            {!isMe && (
              <View style={styles.inviteActionsRow}>
                <TouchableOpacity
                  style={styles.inviteSecondaryBtn}
                  onPress={() => onRejectPartner(item)}
                  activeOpacity={Platform.OS === 'android' ? 1 : 0.7}
                >
                  <Text style={[styles.inviteSecondaryText, { color: chatTheme.secondaryText }]}>拒绝</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.invitePrimaryBtn, styles.inviteAcceptBtn, { backgroundColor: chatTheme.bubbleOutBg }]}
                  onPress={() => onAcceptPartner(item)}
                  activeOpacity={Platform.OS === 'android' ? 1 : 0.8}
                >
                  <Text style={[styles.invitePrimaryText, { color: '#FFFFFF' }]}>接受邀请</Text>
                </TouchableOpacity>
              </View>
            )}
          </View>
        </Pressable>
      </View>,
      styles.cardWrapper,
    );
  }

  return renderMessageRow(
    <View ref={bubbleRef} collapsable={false} style={styles.bubbleWrapper}>
      <Pressable
        style={({ pressed }) => {
          const isMedia = msgType === 'image' || msgType === 'video';
          const isAudio = msgType === 'audio';
          return [
            styles.bubble,
            !isMedia && !isMe && darkSurfaceBorder,
            {
              backgroundColor: isMedia ? 'transparent' : (isMe ? chatTheme.bubbleOutBg : chatTheme.bubbleInBg),
              borderRadius: isMedia ? 16 : RECT_BUBBLE_RADIUS,
              paddingHorizontal: isMedia ? 0 : isAudio ? 11 : 14,
              paddingVertical: isMedia ? 0 : isAudio ? 9 : 10,
              opacity: (pressed && Platform.OS === 'ios') ? 0.8 : 1,
            },
          ];
        }}
          delayLongPress={250}
          onLongPress={triggerLongPressMenu}
          onPress={() => { if (msgType === 'audio') handlePlayAudio(); if (msgType === 'image' || msgType === 'video') onPreviewMedia(item); }}
        >
          {msgType === 'text' && <Text style={[styles.messageText, { color: isMe ? chatTheme.bubbleOutText : chatTheme.bubbleInText }]}>{displayText}</Text>}
          {msgType === 'audio' && voiceMetrics && (
            <View style={[styles.audioBubble, { width: voiceMetrics.width }]}>
              <View
                style={[
                  styles.audioPlayBtn,
                  { backgroundColor: isMe ? '#FFFFFF' : chatTheme.bubbleOutBg },
                ]}
              >
                <SemanticIcon
                  name={isPlaying ? 'pause' : 'play'}
                  size={15}
                  color={isMe ? chatTheme.bubbleOutBg : '#FFFFFF'}
                />
              </View>
              <View style={styles.audioWaveRow}>
                {VOICE_BUBBLE_BARS.slice(0, voiceMetrics.barCount).map((ratio, idx) => {
                  const clampedProgress = isPlaying ? Math.max(0, Math.min(1, audioProgress)) : 0;
                  const activeCutoff = isPlaying
                    ? Math.round(clampedProgress * voiceMetrics.barCount)
                    : 0;
                  const played = Boolean(isPlaying) && idx < activeCutoff;
                  const barColor = isMe
                    ? isPlaying
                      ? played
                        ? '#FFFFFF'
                        : 'rgba(255,255,255,0.44)'
                      : 'rgba(255,255,255,0.92)'
                    : isPlaying
                      ? played
                        ? chatTheme.accent
                        : isDark
                          ? 'rgba(255,255,255,0.32)'
                          : 'rgba(0,0,0,0.18)'
                      : isDark
                        ? 'rgba(255,255,255,0.68)'
                        : 'rgba(0,122,255,0.58)';
                  return (
                    <View
                      key={idx}
                      style={[
                        styles.audioWaveBar,
                        { height: Math.max(5, Math.round(ratio * 22)), backgroundColor: barColor },
                      ]}
                    />
                  );
                })}
              </View>
              <Text
                style={[
                  styles.audioDurationText,
                  { color: isMe ? '#FFFFFF' : isDark ? '#E5E5EA' : chatTheme.secondaryText },
                ]}
              >
                {isPlaying && audioCurrentTime > 0
                  ? formatAudioClock(audioCurrentTime)
                  : formatAudioClock(item.duration)}
              </Text>
            </View>
          )}
          {(msgType === 'image' || msgType === 'video') && (
            <View
              style={{
                width: MEDIA_BUBBLE_WIDTH,
                height: MEDIA_BUBBLE_HEIGHT,
                borderRadius: 12,
                overflow: 'hidden',
                backgroundColor: '#1a1a1a',
              }}
            >
              {msgType === 'image' && displayUri && (
                <Image
                  source={{ uri: displayUri }}
                  style={styles.bubbleMedia}
                  resizeMode="cover"
                  contentFit="cover"
                  cachePolicy="memory-disk"
                  transition={0}
                  onError={() => {
                    if (isLocalUri(displayUri)) {
                      setSandboxMediaState((prev) => ({
                        id: item.id,
                        uri: null,
                        thumbUri: prev.id === item.id ? prev.thumbUri : sandboxThumbUri,
                        localBroken: true,
                        thumbBroken: prev.id === item.id ? prev.thumbBroken : false,
                      }));
                    } else {
                      retryMediaUrl();
                    }
                  }}
                />
              )}
              {msgType === 'video' && (
                <>
                  {videoPosterUri && (
                    <Image
                      source={{ uri: videoPosterUri }}
                      style={styles.bubbleMedia}
                      resizeMode="cover"
                      contentFit="cover"
                      cachePolicy="memory-disk"
                      transition={0}
                      onError={() => {
                        if (isLocalUri(videoPosterUri)) {
                          setSandboxMediaState((prev) => ({
                            id: item.id,
                            uri: prev.id === item.id ? prev.uri : sandboxUri,
                            thumbUri: null,
                            localBroken: prev.id === item.id ? prev.localBroken : false,
                            thumbBroken: true,
                          }));
                        } else {
                          retryThumbUrl();
                        }
                      }}
                    />
                  )}
                  <View style={styles.playIconOverlay}><Ionicons name="play-circle" size={54} color="rgba(255, 255, 255, 0.85)" /></View>
                </>
              )}
              {!displayUri && !displayThumbUri && !videoPosterUri && (
                <View style={styles.mediaFallback}>
                  <Ionicons name="image-outline" size={32} color="rgba(255,255,255,0.6)" />
                  <Text style={styles.mediaFallbackText}>图片暂不可用</Text>
                </View>
              )}
            </View>
          )}
      </Pressable>
    </View>,
  );
});

const styles = StyleSheet.create({
  messageRow: { flexDirection: 'row', marginBottom: 16, alignItems: 'flex-start' },
  messageRowGrouped: { marginBottom: 7 },
  messageRowMe: { justifyContent: 'flex-end' },
  messageRowOther: { justifyContent: 'flex-start' },
  avatarSlot: {
    width: CHAT_AVATAR_SIZE,
    height: CHAT_AVATAR_SIZE,
    flexShrink: 0,
  },
  avatarPlaceholder: {
    width: CHAT_AVATAR_SIZE,
    height: 1,
    flexShrink: 0,
  },
  avatarSlotMe: { marginLeft: 8 },
  avatarSlotOther: { marginRight: 8 },
  contentColumn: { maxWidth: '75%' },
  contentColumnMe: { alignItems: 'flex-end' },
  contentColumnOther: { alignItems: 'flex-start' },
  /** 有头像的行将气泡整体微下移 5px，让头像自然高出气泡上沿一点且绝不被列表裁剪 */
  contentColumnOffset: { marginTop: 5 },
  bubbleInlineRow: { flexDirection: 'row', alignItems: 'center' },
  bubbleWrapper: { maxWidth: '100%' },
  cardWrapper: { maxWidth: '78%' },
  bubble: { borderRadius: RECT_BUBBLE_RADIUS, borderCurve: 'continuous' },
  failedBadge: { marginRight: 6, alignSelf: 'center', justifyContent: 'center', alignItems: 'center' },
  bottomReceiptRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 4,
    marginTop: 5,
  },
  receiptTag: { fontSize: 11, fontWeight: '500', lineHeight: 14 },
  mediaFallback: { flex: 1, justifyContent: 'center', alignItems: 'center', gap: 6 },
  mediaFallbackText: { color: 'rgba(255,255,255,0.6)', fontSize: 12, fontWeight: '500' },
  messageText: { fontSize: 16, lineHeight: 22 },
  audioBubble: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingRight: 2 },
  audioPlayBtn: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  audioWaveRow: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', height: 24, overflow: 'hidden' },
  audioWaveBar: { width: 2.5, borderRadius: 1.5 },
  audioDurationText: { fontSize: 13, fontWeight: '500', fontVariant: ['tabular-nums'], minWidth: 32, textAlign: 'right' }, 
  bubbleMedia: { width: '100%', height: '100%' }, playIconOverlay: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, justifyContent: 'center', alignItems: 'center', backgroundColor: 'rgba(0,0,0,0.25)' },
  actionMessageContainer: { alignItems: 'center', marginVertical: 12 }, actionMessageText: { fontSize: 12, color: '#888888', backgroundColor: 'rgba(150,150,150,0.15)', paddingHorizontal: 12, paddingVertical: 4, borderRadius: 12, overflow: 'hidden', fontWeight: '500' },
  inviteCard: { width: 252, padding: 16, borderRadius: 22, borderCurve: 'continuous', shadowColor: '#000', shadowOffset: { width: 0, height: 6 }, shadowOpacity: 0.08, shadowRadius: 16 },
  inviteHeader: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 14 },
  inviteIconBox: { width: 44, height: 44, borderRadius: 14, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  invitePosterBox: { width: 48, height: 64, borderRadius: 10 },
  inviteMeta: { flex: 1, gap: 3 },
  inviteTitle: { fontSize: 16, fontWeight: '600', lineHeight: 21 },
  inviteSub: { fontSize: 12, lineHeight: 16 },
  inviteActionsRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  inviteSecondaryBtn: { paddingHorizontal: 18, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
  inviteSecondaryText: { fontSize: 14, fontWeight: '500' },
  invitePrimaryBtn: { height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 18 },
  inviteAcceptBtn: { flex: 1 },
  invitePrimaryText: { fontSize: 14, fontWeight: '600' },
  callRecordBubble: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: RECT_BUBBLE_RADIUS,
    borderCurve: 'continuous',
    minWidth: 156,
  },
  callRecordIconCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  callRecordTextCol: { gap: 2 },
  callRecordTitle: { fontSize: 15, fontWeight: '500', lineHeight: 20 },
  callRecordSub: { fontSize: 12, lineHeight: 16, fontVariant: ['tabular-nums'] },
  locationCard: {
    width: 236,
    borderRadius: 18,
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
  },
  locationMapPreview: {
    height: 92,
    width: '100%',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  locationMapRoadH: {
    position: 'absolute',
    left: -16,
    right: -16,
    height: 8,
    transform: [{ rotate: '-10deg' }],
  },
  locationMapRoadV: {
    position: 'absolute',
    top: -16,
    bottom: -16,
    width: 8,
    left: '58%',
    transform: [{ rotate: '12deg' }],
  },
  locationPinRing: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  locationPinBadge: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: '#007AFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  locationMeta: {
    paddingHorizontal: 13,
    paddingVertical: 10,
    gap: 3,
  },
  locationTitle: {
    fontSize: 15,
    fontWeight: '600',
    lineHeight: 20,
  },
  locationCoords: {
    fontSize: 12,
    lineHeight: 16,
    fontVariant: ['tabular-nums'],
  },
  replyQuoteBox: {
    flexDirection: 'row',
    alignItems: 'stretch',
    gap: 8,
    marginTop: 5,
    paddingHorizontal: 11,
    paddingVertical: 8,
    borderRadius: 10,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    maxWidth: '100%',
  },
  replyQuoteBar: {
    width: 3,
    alignSelf: 'stretch',
    borderRadius: 1.5,
    minHeight: 16,
    flexShrink: 0,
  },
  replyQuoteContent: {
    flexShrink: 1,
    gap: 2,
  },
  replyQuoteSender: {
    fontSize: 12,
    fontWeight: '600',
    lineHeight: 16,
  },
  replyQuoteText: {
    fontSize: 13,
    lineHeight: 19,
  },
  transcriptCard: {
    marginTop: 6,
    paddingHorizontal: 13,
    paddingVertical: 10,
    borderRadius: RECT_BUBBLE_RADIUS,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    maxWidth: '100%',
  },
  transcriptCardLightShadow: {
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.06,
    shadowRadius: 8,
  },
  transcriptHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginBottom: 5,
  },
  transcriptTag: {
    fontSize: 11,
    fontWeight: '500',
    lineHeight: 14,
  },
  transcriptLoadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingVertical: 2,
  },
  transcriptLoadingText: {
    fontSize: 13,
    fontWeight: '500',
    lineHeight: 18,
  },
  transcriptErrorWrap: {
    gap: 8,
  },
  transcriptErrorHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  transcriptErrorText: {
    fontSize: 13,
    lineHeight: 18,
    flexShrink: 1,
  },
  transcriptBody: {
    fontSize: 15,
    lineHeight: 22,
  },
  transcriptDivider: {
    height: StyleSheet.hairlineWidth,
    marginTop: 9,
    marginBottom: 8,
    opacity: 0.7,
  },
  transcriptFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 8,
  },
  transcriptPillBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 12,
  },
  transcriptActionText: {
    fontSize: 12,
    fontWeight: '600',
    lineHeight: 15,
  },
});
// --- END OF FILE src/components/MessageBubble.tsx ---