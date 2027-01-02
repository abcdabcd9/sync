// --- START OF FILE src/components/ChatRoomInner.tsx ---
import type { LocalChatMessage } from '../hooks/chat/useChatMessages';
import type { ChatReplyQuote } from '../types/chat';
import type { ChatActionMessage } from './ChatContextMenu';
import type { ChatInputHandle } from './ChatInputBar';
import type { VoiceTranscriptDisplay } from './MessageBubble';
import React, { useState, useRef, useCallback, useEffect, useMemo, type ComponentRef } from 'react';
import { View, Text, StyleSheet, FlatList, Keyboard, Modal, Alert, Platform, Pressable, ActivityIndicator, useWindowDimensions, type NativeSyntheticEvent, type NativeScrollEvent, type GestureResponderEvent } from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import GlassSurface from './ui/GlassSurface';
import SemanticIcon from './ui/SemanticIcon';
import { SkeletonCrossfade } from './ui/Skeleton';
import { ChatMessagesSkeleton } from './ui/SkeletonPresets';
import SpringGlassPressable from './ui/SpringGlassPressable';
import AppleSpringModal from './ui/AppleSpringModal';
import { chatColors } from './chat/chatDesign';
import * as Haptics from 'expo-haptics';
import * as Crypto from 'expo-crypto';
import * as Clipboard from 'expo-clipboard';
import { Asset, requestPermissionsAsync } from 'expo-media-library';
import { File, Paths } from 'expo-file-system';
import { useAudioPlayer, setAudioModeAsync } from 'expo-audio';
import { useFocusEffect, useRouter } from 'expo-router';
import { useQuery } from 'convex/react';

import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { convexClient } from '../services/convex';
import { sendAgoraChatMessage } from '../services/agoraChat';
import { useAuth } from '../hooks/useAuth';
import { useHealthData } from '../hooks/useHealthData';
import { useAppTheme } from '../context/ThemeContext';
import { useChatMessages } from '../hooks/chat/useChatMessages';
import { getCachedFriendSync, getCachedFriendsListSync } from '../hooks/chat/useChatList';
import { useProfileCache } from '../hooks/profile/useProfileCache';
import { useOutboxProfileOverlay } from '../services/offlineOutbox';
import { useMediaUpload, uploadMediaFile } from '../hooks/chat/useMediaUpload';
import { useAudioRecorder } from '../hooks/chat/useAudioRecorder';
import { useChatPrefs } from '../hooks/chat/useChatPrefs';
import { useChatFavorites } from '../hooks/chat/useChatFavorites';
import { useAppSettings } from '../hooks/useAppSettings';
import { getSignedUrl, toStoragePath } from '../hooks/chat/useSignedMediaUrl';
import { downloadToSandbox, isLocalUri, normalizeFileUri, persistMedia, resolveLocalMedia } from '../services/mediaCache';
import {
  getCachedVoiceTranscriptsSync,
  loadVoiceTranscriptsCache,
  migrateVoiceTranscriptCacheKey,
  removeVoiceTranscriptCache,
  setVoiceTranscriptVisibilityCache,
  transcribeExistingVoiceMessage,
  upsertVoiceTranscriptCache,
} from '../services/voiceTranscribe';
import ChatAvatar from './chat/ChatAvatar';
import { parseLocationMessage, type PartialQuoteSelection } from './chat/chatMessageHelpers';
import { sendPushNotification } from '../services/pushService';
import MessageBubble from './MessageBubble';
import ChatInputBar from './ChatInputBar';
import InteractiveMediaViewer from './InteractiveMediaViewer';
import ChatContextMenu from './ChatContextMenu';
import ChatCallOverlay, { type CallKind } from './chat/ChatCallOverlay';
import ChatMediaPickerSheet from './chat/ChatMediaPickerSheet';
import { useCinema } from '../hooks/useCinema';
import { useOwnerKey } from '../hooks/useOwnerKey';

const formatDuration = (sec: number) => `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;

// ⏱️ 兼容提取消息时间戳（同时兼容本地 timestamp 与数据库 created_at）
const getMsgTime = (msg: LocalChatMessage | null | undefined) => {
  if (!msg) return 0;
  if (typeof msg.timestamp === 'number' && msg.timestamp > 0) return msg.timestamp;
  if (msg.timestamp) {
    const t = new Date(msg.timestamp).getTime();
    if (!isNaN(t) && t > 0) return t;
  }
  if (msg.created_at) {
    const t = new Date(msg.created_at).getTime();
    if (!isNaN(t) && t > 0) return t;
  }
  return 0;
};

// ===== 微信同款时间格式化 =====
const formatWeChatTime = (rawTime: string | number | null | undefined) => {
  if (!rawTime) return '';
  const date = new Date(typeof rawTime === 'number' ? rawTime : String(rawTime));
  const time = date.getTime();
  if (isNaN(time) || time <= 0) return '';

  const now = new Date();
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const timeStr = `${hours}:${minutes}`;

  const isToday = date.toDateString() === now.toDateString();

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday = date.toDateString() === yesterday.toDateString();

  if (isToday) return timeStr;
  if (isYesterday) return `昨天 ${timeStr}`;

  const diffDays = Math.floor((now.getTime() - time) / (1000 * 60 * 60 * 24));
  if (diffDays < 7 && diffDays > 0) {
    const days = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
    return `${days[date.getDay()]} ${timeStr}`;
  }

  const month = date.getMonth() + 1;
  const day = date.getDate();
  if (date.getFullYear() === now.getFullYear()) {
    return `${month}月${day}日 ${timeStr}`;
  }

  return `${date.getFullYear()}年${month}月${day}日 ${timeStr}`;
};

const isCallRecordText = (raw: string | null | undefined): boolean => {
  const t = (raw || '').trim();
  if (!t) return false;
  if (/^(语音通话|视频通话)\s+(\d{2}:\d{2}|对方未接听)$/.test(t)) return true;
  return (
    t === '未接语音来电' ||
    t === '语音通话已取消' ||
    t === '已拒绝语音通话' ||
    t === '对方已拒绝通话' ||
    t === '已取消通话' ||
    t === '未接视频来电' ||
    t === '视频通话已取消' ||
    t === '已拒绝视频通话'
  );
};

const isCenteredMessage = (msg: LocalChatMessage | null | undefined): boolean => {
  if (!msg) return true;
  if (
    msg.subtype === 'SYNC_PARTNER_ACCEPTED' ||
    msg.subtype === 'SYNC_PARTNER_REJECTED' ||
    msg.subtype === 'SYNC_PARTNER_CANCELLED' ||
    msg.subtype === 'SYNC_PARTNER_UNBOUND' ||
    msg.subtype === 'SYNC_SYSTEM'
  ) {
    return true;
  }
  if (
    msg.subtype === 'SYNC_CINEMA_INVITE' ||
    msg.subtype === 'SYNC_CINEMA_ENDED' ||
    msg.subtype === 'SYNC_PARTNER_INVITE'
  ) {
    return false;
  }
  const type = msg.type || 'text';
  if ((type === 'action' || type === 'text') && isCallRecordText(msg.text)) {
    return false;
  }
  if (type === 'action' || type === 'system') return true;
  if (type === 'text') {
    const t = (msg.text || '').trim();
    if (t === '[拍一拍]' || t.startsWith('[拍一拍]') || t.startsWith('[震一下]')) {
      return true;
    }
  }
  return false;
};

interface ChatRoomInnerProps {
  targetId: string;
  targetName?: string | null;
  isTabletMode?: boolean;
  initialJumpMsgId?: string;
  pendingLocation?: { lat: string; lng: string; label: string; nonce?: string } | null;
  onLocationConsumed?: () => void;
  onBack?: () => void;
}

export default function ChatRoomInner({ targetId, targetName, isTabletMode = false, initialJumpMsgId, pendingLocation = null, onLocationConsumed, onBack }: ChatRoomInnerProps) {
  const { colors: palette, isDark } = useAppTheme();
  const insets = useSafeAreaInsets();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const [containerSize, setContainerSize] = useState<{ width: number; height: number } | null>(null);
  const containerSizeRef = useRef<{ width: number; height: number }>({
    width: windowWidth,
    height: windowHeight,
  });
  useEffect(() => {
    if (!containerSize) {
      containerSizeRef.current = { width: windowWidth, height: windowHeight };
    }
  }, [containerSize, windowWidth, windowHeight]);
  const router = useRouter();
  const { user, isConvexAuthenticated } = useAuth()!; // The chat room mounts inside AuthProvider.
  const { refreshPartner } = useHealthData()!; // The chat room mounts inside HealthProvider.
  const { profile: selfProfile } = useProfileCache(user, 'id, nickname, avatar_url');
  const selfOverlay = useOutboxProfileOverlay(user?.id);
  const liveFriends = useQuery(
    api.friends.listFriends,
    targetId && user?.id && isConvexAuthenticated ? {} : 'skip',
  );
  const livePeer = liveFriends?.find((f) => f.id === targetId) ?? null;
  const cachedPeer = getCachedFriendSync(user?.id, targetId);
  const selfAvatarUrl =
    selfOverlay?.avatarLocalUri ||
    selfProfile?.avatar_url ||
    (typeof user?.user_metadata?.avatar_url === 'string' ? user.user_metadata.avatar_url : null) ||
    null;
  const selfDisplayName =
    selfOverlay?.nickname?.trim() ||
    selfProfile?.nickname?.trim() ||
    (typeof user?.user_metadata?.nickname === 'string' ? user.user_metadata.nickname.trim() : '') ||
    '我';
  const peerAvatarUrl = livePeer?.avatarUrl ?? cachedPeer?.avatar_url ?? null;

  const handleOpenPeerProfile = useCallback(() => {
    if (!targetId) return;
    Keyboard.dismiss();
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    router.push({
      pathname: '/contact_profile',
      params: { id: targetId, nickname: targetName || '' },
    });
  }, [router, targetId, targetName]);

  // ===== 三大领域 Hook（消息 / 媒体 / 录音）=====
  const {
    messages,
    loading,
    loadingMore,
    loadMoreMessages,
    messagesRef,
    saveAndSend: rawSaveAndSend,
    patchMessage,
    revokeMessage,
    deleteMessage,
    ownerKey: messagesOwnerKey,
  } = useChatMessages(targetId, user);
  const flatListRef = useRef<FlatList<LocalChatMessage> | null>(null);
  const saveAndSend = useCallback(
    (newMsg: LocalChatMessage) => {
      rawSaveAndSend(newMsg);
      if (newMsg.isMe) {
        requestAnimationFrame(() => {
          flatListRef.current?.scrollToOffset({ offset: 0, animated: true });
        });
      }
    },
    [rawSaveAndSend],
  );
  // 🆔 R1-D2：渲染期 owner 一致性校验。
  //    useChatMessages 暴露的 ownerKey 是「当前数据所属身份」；useOwnerKey() 返回的是
  //    「此刻渲染身份」。两者不一致说明切号瞬间 state 尚未清空 —— 必须遮罩，
  //    绝不能仅依赖 useEffect 的后续清理（首帧仍会闪现旧账号消息）。
  const { ownerKey: currentOwnerKey } = useOwnerKey();
  const isOwnerMismatch = messagesOwnerKey !== currentOwnerKey;
  const { pickAndSendMedia, sendMediaAssets } = useMediaUpload({ targetId, user, saveAndSend, patchMessage, deleteMessage });
  const [mediaPickerVisible, setMediaPickerVisible] = useState(false);
  const [confirmDialog, setConfirmDialog] = useState<{ kind: 'recall' | 'delete'; id: string } | null>(null);
  const [toastState, setToastState] = useState<{
    text: string;
    kind: 'success' | 'warning';
  } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showChatToast = useCallback(
    (
      msg: string,
      opts?: { kind?: 'success' | 'warning'; durationMs?: number },
    ) => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      setToastState({
        text: msg,
        kind: opts?.kind ?? 'success',
      });
      toastTimerRef.current = setTimeout(() => {
        setToastState(null);
        toastTimerRef.current = null;
      }, opts?.durationMs ?? 1900);
    },
    [],
  );
  useEffect(() => () => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
  }, []);
  const handleShortRecord = useCallback(() => {
    showChatToast('说话时间太短', { kind: 'warning', durationMs: 1800 });
  }, [showChatToast]);
  const handleMaxRecordReached = useCallback(() => {
    showChatToast('已达 60 秒上限，已自动发送', { kind: 'warning', durationMs: 2000 });
  }, [showChatToast]);
  const { startRecord, stopAndSendRecord, cancelRecord, stopRecordForTranscribe, audioRecorder } = useAudioRecorder({
    targetId,
    user,
    saveAndSend,
    patchMessage,
    onShortRecord: handleShortRecord,
  });

  // ===== 会话偏好（背景） + 全局聊天偏好 + 收藏 =====
  const prefs = useChatPrefs(user);
  const favorites = useChatFavorites(user);
  const { settings: appSettings } = useAppSettings();
  const perChatBg = prefs.getBackground(targetId);
  const backgroundKey = perChatBg !== 'default' ? perChatBg : appSettings.chatBackground;
  const customPhotoBg = backgroundKey.startsWith('photo:')
    ? (() => {
        const rest = backgroundKey.slice('photo:'.length);
        const sep = rest.indexOf(':');
        if (sep <= 0) return null;
        const pct = Number(rest.slice(0, sep));
        const uri = rest.slice(sep + 1);
        return uri ? { uri, dimOpacity: Math.max(0, Math.min(0.75, (Number.isFinite(pct) ? pct : 35) / 100)) } : null;
      })()
    : null;
  const chatBackgroundColor = customPhotoBg
    ? palette.background
    : backgroundKey === 'light'
      ? '#F2F2F7'
      : backgroundKey === 'dark'
        ? '#202124'
        : backgroundKey === 'mist'
          ? (isDark ? '#263242' : '#DCE5F0')
          : backgroundKey === 'warm'
            ? (isDark ? '#352F29' : '#ECE4DA')
            : palette.background;

  // ===== 本地 UI 状态 =====
  const { player: cinemaPlayer } = useCinema()!; // The chat room mounts inside CinemaProvider.
  const wasCinemaPlayingRef = useRef(false);
  const [previewState, setPreviewState] = useState<{ visible: boolean; index: number; mediaList: LocalChatMessage[] }>({ visible: false, index: 0, mediaList: [] });
  const [actionMessage, setActionMessage] = useState<ChatActionMessage | null>(null);
  const actionMessageRef = useRef<ChatActionMessage | null>(null);
  useEffect(() => {
    actionMessageRef.current = actionMessage;
  }, [actionMessage]);
  const [menuScrollHidden, setMenuScrollHidden] = useState(false);
  const activeBubbleMeasureRef = useRef<ChatActionMessage['measureSelf'] | null>(null);
  const scrollOffsetRef = useRef(0);
  const menuOpenScrollYRef = useRef(0);
  const isMomentumScrollingRef = useRef(false);
  const scrollSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const momentumGuardTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const menuOpenSeqRef = useRef(0);
  const scrollRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const listTapTrackRef = useRef<{
    x: number;
    y: number;
    startedAt: number;
    menuToken: string;
    moved: boolean;
  }>({
    x: 0,
    y: 0,
    startedAt: 0,
    menuToken: '',
    moved: false,
  });
  const containerRef = useRef<ComponentRef<typeof View> | null>(null);
  const [playingAudioId, setPlayingAudioId] = useState<string | null>(null);
  const [audioPlayback, setAudioPlayback] = useState<{
    id: string;
    progress: number;
    currentTime: number;
  } | null>(null);
  const [callState, setCallState] = useState<{ visible: boolean; kind: CallKind }>({
    visible: false,
    kind: 'audio',
  });
  const [replyTarget, setReplyTarget] = useState<ChatReplyQuote | null>(null);
  const [forwardState, setForwardState] = useState<{
    msg: ChatActionMessage;
    selectedText?: string;
  } | null>(null);
  const [highlightedMsgId, setHighlightedMsgId] = useState<string | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [voiceTranscripts, setVoiceTranscripts] = useState<Record<string, VoiceTranscriptDisplay>>(() => {
    const syncCached = getCachedVoiceTranscriptsSync(user?.id, targetId);
    if (!syncCached) return {};
    const out: Record<string, VoiceTranscriptDisplay> = {};
    for (const [id, entry] of Object.entries(syncCached)) {
      out[id] = { status: 'done', text: entry.text, visible: entry.visible };
    }
    return out;
  });
  const voiceTranscriptsRef = useRef<Record<string, VoiceTranscriptDisplay>>(voiceTranscripts);
  useEffect(() => {
    voiceTranscriptsRef.current = voiceTranscripts;
  }, [voiceTranscripts]);
  const [bottomInputInset, setBottomInputInset] = useState(() => (insets.bottom > 0 ? insets.bottom + 70 : 78));
  const menuAnchorRef = useRef<{ scrollY: number; localTop: number; height: number } | null>(null);
  const isDraggingListRef = useRef(false);
  const scrollIdleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const measureTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const initialJumpDoneRef = useRef<string | null>(null);

  const globalAudioPlayer = useAudioPlayer(null);
  const chatInputRef = useRef<ChatInputHandle | null>(null);
  const audioPlaySeqRef = useRef(0);
  const audioStartedAtRef = useRef(0);

  useEffect(() => () => {
    try { globalAudioPlayer?.pause(); globalAudioPlayer?.replace(null); } catch {}
    if (highlightTimerRef.current) {
      clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = null;
    }
  }, [globalAudioPlayer]);

  // 加载本会话已持久化的语音转文字缓存（断网或重进聊天室后已转写结果立即可见）
  useEffect(() => {
    if (!user?.id || !targetId) {
      queueMicrotask(() => setVoiceTranscripts({}));
      return;
    }
    let cancelled = false;
    void loadVoiceTranscriptsCache(user.id, targetId).then((cached) => {
      if (cancelled) return;
      const hydrated: Record<string, VoiceTranscriptDisplay> = {};
      for (const [id, entry] of Object.entries(cached)) {
        hydrated[id] = { status: 'done', text: entry.text, visible: entry.visible };
      }
      setVoiceTranscripts(hydrated);
    });
    return () => {
      cancelled = true;
    };
  }, [user?.id, targetId, currentOwnerKey]);

  // 切号或切换聊天对象时立刻收起弹窗/预览并停播语音，杜绝旧会话 UI 残留
  const prevRoomSessionRef = useRef(`${currentOwnerKey}::${targetId}`);
  useEffect(() => {
    const nextKey = `${currentOwnerKey}::${targetId}`;
    if (prevRoomSessionRef.current === nextKey) return;
    prevRoomSessionRef.current = nextKey;
    audioPlaySeqRef.current += 1;
    try { globalAudioPlayer?.pause(); } catch {}
    queueMicrotask(() => {
      setPlayingAudioId(null);
      setAudioPlayback(null);
      setActionMessage(null);
      setMenuScrollHidden(false);
      activeBubbleMeasureRef.current = null;
      setReplyTarget(null);
      setHighlightedMsgId(null);
      setConfirmDialog(null);
      setMediaPickerVisible(false);
      setPreviewState({ visible: false, index: 0, mediaList: [] });
      setCallState((prev) => (prev.visible ? { ...prev, visible: false } : prev));
    });
  }, [currentOwnerKey, targetId, globalAudioPlayer]);

  const resetEarpieceRouting = useCallback(() => {
    if (typeof setAudioModeAsync !== 'function') return;
    setAudioModeAsync({
      allowsRecording: false,
      playsInSilentMode: true,
      shouldPlayInBackground: true,
      interruptionMode: 'mixWithOthers',
      shouldRouteThroughEarpiece: false,
    }).catch(() => {});
  }, []);

  // 跳转到聊天设置、联系人详情、搜索、收藏或影院时自动停播正在播放的语音条并复位听筒路由
  useFocusEffect(
    useCallback(() => {
      return () => {
        audioPlaySeqRef.current += 1;
        try {
          globalAudioPlayer?.pause();
        } catch {}
        setPlayingAudioId(null);
        setAudioPlayback(null);
        resetEarpieceRouting();
      };
    }, [globalAudioPlayer, resetEarpieceRouting]),
  );

  // ===== 文本发送 / 搭子邀请 / 引用回复 =====
  const replyTargetRef = useRef<ChatReplyQuote | null>(null);
  useEffect(() => {
    replyTargetRef.current = replyTarget;
  }, [replyTarget]);

  const handleSendText = useCallback(async (text: string) => {
    if (!user || !targetId) return;
    const msgId = Crypto.randomUUID();
    const trimmed = text.trim();
    const isSystemPatOrNudge = trimmed.startsWith('[拍一拍]') || trimmed.startsWith('[震一下]');
    // 拍一拍/震一下不消费也不挂载用户的引用草稿，保留底部正在编辑的引用条
    const activeReply = isSystemPatOrNudge ? null : replyTargetRef.current;
    if (activeReply) setReplyTarget(null);
    saveAndSend({
      id: msgId,
      type: 'text',
      text,
      replyTo: activeReply,
      isMe: true,
      status: 'sending',
      timestamp: Date.now(),
    });
    const sent = await sendAgoraChatMessage(user.id, targetId, {
      clientMsgId: msgId,
      type: 'text',
      text,
      replyTo: activeReply,
    });
    if (!sent.ok) {
      console.warn('离线/发送失败，已标记为待重发', sent.error);
      patchMessage(msgId, { status: 'failed' });
      return;
    }
    patchMessage(msgId, { id: sent.msgId || msgId, status: 'sent' });
    const pushBody =
      trimmed === '[拍一拍]'
        ? '拍了拍你'
        : trimmed === '[拍一拍] 自己'
          ? '拍了拍自己'
          : text;
    void sendPushNotification(targetId, '', pushBody, { type: 'chat', targetId: user.id });
  }, [user, targetId, saveAndSend, patchMessage]);

  // 📍 位置分享页回传：消费一次性 pendingLocation（按 nonce 去重，允许重复发送同一坐标）
  const sentLocationKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!pendingLocation || !user?.id || !targetId) return;
    const key = pendingLocation.nonce
      ? `${targetId}|${pendingLocation.nonce}`
      : `${targetId}|${pendingLocation.lat}|${pendingLocation.lng}|${pendingLocation.label}`;
    if (sentLocationKeyRef.current === key) return;
    sentLocationKeyRef.current = key;
    const text = `[位置] ${pendingLocation.label} (${pendingLocation.lat}, ${pendingLocation.lng})`;
    void handleSendText(text);
    onLocationConsumed?.();
  }, [pendingLocation, user?.id, targetId, handleSendText, onLocationConsumed]);

  // ❗ 点击红色感叹号重发（R2 补传 + Agora Chat 幂等重发）
  const handleResendMessage = useCallback(async (msg: LocalChatMessage) => {
    if (!msg || !user || !targetId) return;
    patchMessage(msg.id, { status: 'sending' });
    try {
      const isMediaMsg = msg.type === 'image' || msg.type === 'video'
        || msg.type === 'audio' || msg.subtype === 'SYNC_AUDIO';
      const reusableRemote = (v: unknown) => (typeof v === 'string' && v && !isLocalUri(v) ? v : null);

      let mediaUrl = reusableRemote(msg.mediaUrl) || reusableRemote(msg.remotePath);
      let thumbnailUrl = reusableRemote(msg.thumbnailUrl) || reusableRemote(msg.remoteThumbPath);

      if (isMediaMsg && !mediaUrl) {
        const mediaKind = msg.type === 'video' ? 'video' : (msg.type === 'audio' ? 'audio' : 'image');
        let localPath = null;
        try {
          localPath = await resolveLocalMedia(msg.id, mediaKind);
        } catch {}
        if (!localPath) {
          const candidate = msg.localUri || msg.uri;
          if (isLocalUri(candidate)) localPath = candidate;
        }
        if (!localPath) {
          throw new Error('MEDIA_LOCAL_MISSING');
        }

        const prefix = msg.type === 'video' ? 'vid' : (msg.type === 'audio' ? 'audio' : 'img');
        const uploaded = await uploadMediaFile(localPath, prefix, user.id);
        if (!uploaded?.path) {
          throw new Error('MEDIA_UPLOAD_FAILED');
        }
        mediaUrl = uploaded.path;

        if (!thumbnailUrl && (msg.type === 'video' || msg.type === 'image')) {
          let localThumb = null;
          try {
            localThumb = await resolveLocalMedia(msg.id, 'thumb');
          } catch {}
          if (!localThumb && isLocalUri(msg.localThumbUri)) localThumb = msg.localThumbUri;
          if (localThumb) {
            const thumbUploaded = await uploadMediaFile(localThumb, 'thumb', user.id);
            if (thumbUploaded?.path) thumbnailUrl = thumbUploaded.path;
          }
        }
        // 上传成功后立刻持久化远端路径，即使下一步发信令失败也不必再次上传大文件
        patchMessage(msg.id, {
          remotePath: mediaUrl,
          ...(thumbnailUrl ? { remoteThumbPath: thumbnailUrl } : {}),
        });
      }

      const sent = await sendAgoraChatMessage(user.id, targetId, {
        clientMsgId: msg.id,
        type: msg.type || 'text',
        subtype: msg.subtype || null,
        text: msg.text || '',
        mediaUrl,
        thumbnailUrl,
        duration: msg.duration || 0,
        replyTo: msg.replyTo ?? null,
      });
      if (!sent.ok) throw new Error(sent.error || 'SEND_FAILED');

      const finalId = sent.msgId || msg.id;
      let sandboxUri = msg.localUri || null;
      let sandboxThumbUri = msg.localThumbUri || null;
      if (isMediaMsg && finalId !== msg.id) {
        const mediaKind = msg.type === 'video' ? 'video' : msg.type === 'audio' ? 'audio' : 'image';
        const srcMedia = msg.localUri || msg.uri || (await resolveLocalMedia(msg.id, mediaKind).catch(() => null));
        if (srcMedia) {
          sandboxUri = (await persistMedia(srcMedia, finalId, mediaKind).catch(() => null)) || srcMedia;
        }
        if (msg.type === 'video' || msg.type === 'image') {
          const srcThumb = msg.localThumbUri || (await resolveLocalMedia(msg.id, 'thumb').catch(() => null));
          if (srcThumb) {
            sandboxThumbUri = (await persistMedia(srcThumb, finalId, 'thumb').catch(() => null)) || srcThumb;
          }
        }
      }

      patchMessage(msg.id, {
        id: finalId,
        status: 'sent',
        mediaUrl,
        thumbnailUrl,
        remotePath: mediaUrl,
        remoteThumbPath: thumbnailUrl,
        localUri: sandboxUri,
        localThumbUri: sandboxThumbUri,
        resendBlocked: null,
        duration: msg.duration,
      });
      const rawPushText = (msg.text || '').trim();
      const pushBody =
        msg.type === 'text'
          ? rawPushText === '[拍一拍]'
            ? '拍了拍你'
            : rawPushText === '[拍一拍] 自己'
              ? '拍了拍自己'
              : msg.text || '发来一条新消息'
          : msg.type === 'image'
            ? '[图片]'
            : msg.type === 'video'
              ? '[视频]'
              : msg.type === 'audio'
                ? '[语音]'
                : msg.text || '发来一条新消息';
      void sendPushNotification(targetId, '', pushBody, { type: 'chat', targetId: user.id });
    } catch (e) {
      const code = (e as { message?: unknown } | null)?.message || '';
      console.warn('重发依然失败，保持失败状态', code);
      if (code === 'MEDIA_LOCAL_MISSING') {
        patchMessage(msg.id, { status: 'failed', resendBlocked: 'local_missing' });
        Alert.alert('无法重发', '原始媒体文件已从本机清理，无法再次上传。请重新选择或重新录制后发送。');
        return;
      }
      if (code === 'MEDIA_UPLOAD_FAILED') {
        patchMessage(msg.id, { status: 'failed', resendBlocked: null });
        Alert.alert('重发失败', '媒体上传未成功，请检查网络后重试。');
        return;
      }
      patchMessage(msg.id, { status: 'failed' });
    }
  }, [user, targetId, patchMessage]);

  const pendingPartnerMsgIdRef = useRef<string | null>(null);
  const handleAcceptPartner = useCallback(async (msg: LocalChatMessage) => {
    if (!user?.id || !targetId || !convexClient) return;
    if (!convexClient.connectionState().isWebSocketConnected) {
      Alert.alert('当前处于离线状态', '接受搭子邀请需要联网确认，请恢复网络后重试。');
      return;
    }
    if (pendingPartnerMsgIdRef.current === msg.id) return;
    pendingPartnerMsgIdRef.current = msg.id;
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      await Promise.race([
        convexClient.mutation(api.friends.respondPartnerInvite, {
          fromUserId: targetId as Id<'users'>,
          clientMsgId: msg.id,
          accept: true,
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('BIND_TIMEOUT')), 8000);
        }),
      ]);
      patchMessage(msg.id, { subtype: 'SYNC_PARTNER_ACCEPTED' });
      await sendAgoraChatMessage(user.id, targetId, {
        type: 'text',
        subtype: 'SYNC_PARTNER_ACCEPTED',
        text: '我已同意你的健康搭子邀请，互相监督吧！',
      });
      void sendPushNotification(targetId, '', '已同意成为你的健康搭子！', {
        type: 'chat',
        targetId: user.id,
      });
      await refreshPartner(targetId);
    } catch (err) {
      const em = (err as { data?: { message?: string } } | null)?.data?.message;
      const raw = String((err as { message?: unknown } | null)?.message ?? '');
      Alert.alert(
        '绑定失败',
        raw === 'BIND_TIMEOUT' ? '网络响应超时，请稍后重试' : em || '请检查网络后重试',
      );
    } finally {
      if (timer) clearTimeout(timer);
      if (pendingPartnerMsgIdRef.current === msg.id) {
        pendingPartnerMsgIdRef.current = null;
      }
    }
  }, [user, targetId, patchMessage, refreshPartner]);

  const handleRejectPartner = useCallback(async (msg: LocalChatMessage) => {
    if (!user?.id || !targetId || !convexClient) return;
    if (!convexClient.connectionState().isWebSocketConnected) {
      Alert.alert('当前处于离线状态', '拒绝搭子邀请需要联网确认，请恢复网络后重试。');
      return;
    }
    if (pendingPartnerMsgIdRef.current === msg.id) return;
    pendingPartnerMsgIdRef.current = msg.id;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      await Promise.race([
        convexClient.mutation(api.friends.respondPartnerInvite, {
          fromUserId: targetId as Id<'users'>,
          clientMsgId: msg.id,
          accept: false,
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('REJECT_TIMEOUT')), 8000);
        }),
      ]);
      patchMessage(msg.id, { subtype: 'SYNC_PARTNER_REJECTED' });
      await sendAgoraChatMessage(user.id, targetId, {
        type: 'text',
        subtype: 'SYNC_PARTNER_REJECTED',
        text: '已拒绝健康搭子邀请',
      });
      void sendPushNotification(targetId, '', '已拒绝你的健康搭子邀请', {
        type: 'chat',
        targetId: user.id,
      });
    } catch (err) {
      const em = (err as { data?: { message?: string } } | null)?.data?.message;
      const raw = String((err as { message?: unknown } | null)?.message ?? '');
      Alert.alert(
        '操作失败',
        raw === 'REJECT_TIMEOUT' ? '网络响应超时，请稍后重试' : em || '请检查网络后重试',
      );
    } finally {
      if (timer) clearTimeout(timer);
      if (pendingPartnerMsgIdRef.current === msg.id) {
        pendingPartnerMsgIdRef.current = null;
      }
    }
  }, [user, targetId, patchMessage]);

  const handleJoinCinema = useCallback(
    (roomId: string) => {
      router.push({ pathname: '/cinema', params: { roomId } });
    },
    [router],
  );

  const handleNudge = useCallback(() => {
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    void handleSendText('[震一下] 向对方发送了震动提醒');
  }, [handleSendText]);

  const lastPatAtRef = useRef(0);
  const handlePatPeer = useCallback(() => {
    const now = Date.now();
    if (now - lastPatAtRef.current < 1500) return;
    lastPatAtRef.current = now;
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    void handleSendText('[拍一拍]');
  }, [handleSendText]);

  const handlePatSelf = useCallback(() => {
    const now = Date.now();
    if (now - lastPatAtRef.current < 1500) return;
    lastPatAtRef.current = now;
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    void handleSendText('[拍一拍] 自己');
  }, [handleSendText]);

  // ===== 语音播放（带并发代际锁 + 原生 playbackStatusUpdate 事件，消除重播/切条 60ms 误杀 + 停播自动复位听筒） =====
  const handleToggleAudio = useCallback(async (id: string, url: string, options: { isLocal?: boolean } = {}) => {
    if (playingAudioId === id) {
      audioPlaySeqRef.current += 1;
      globalAudioPlayer.pause();
      setPlayingAudioId(null);
      setAudioPlayback(null);
      resetEarpieceRouting();
      return;
    }
    if (!url) return;
    const playSeq = ++audioPlaySeqRef.current;

    try {
      if (typeof setAudioModeAsync === 'function') {
        await setAudioModeAsync({
          allowsRecording: false,
          playsInSilentMode: true,
          shouldPlayInBackground: true,
          interruptionMode: 'mixWithOthers',
          shouldRouteThroughEarpiece: Boolean(appSettings.earpieceMode),
        });
      }
    } catch (e) {
      console.warn('语音播放前设置音频模式失败(忽略):', (e as { message?: unknown } | null)?.message ?? e);
    }
    if (playSeq !== audioPlaySeqRef.current) return;

    let playUri = url;
    const alreadyLocal = options.isLocal || isLocalUri(url);
    if (alreadyLocal) {
      playUri = normalizeFileUri(url) || url;
    } else {
      try {
        const local = await downloadToSandbox(url, id, 'audio');
        if (local) playUri = normalizeFileUri(local) || local;
      } catch {}
    }
    if (playSeq !== audioPlaySeqRef.current) return;

    wasCinemaPlayingRef.current = cinemaPlayer ? cinemaPlayer.playing : false;
    audioStartedAtRef.current = Date.now();
    setPlayingAudioId(id);
    setAudioPlayback({ id, progress: 0, currentTime: 0 });
    try {
      globalAudioPlayer.pause();
      globalAudioPlayer.replace(playUri);
      await globalAudioPlayer.seekTo(0).catch(() => {});
      if (playSeq !== audioPlaySeqRef.current) return;
      globalAudioPlayer.play();
    } catch (e) {
      console.warn('语音播放失败:', (e as { message?: unknown } | null)?.message ?? e);
      setPlayingAudioId(null);
      setAudioPlayback(null);
      return;
    }
    if (wasCinemaPlayingRef.current) {
      setTimeout(() => {
        if (cinemaPlayer && !cinemaPlayer.playing) cinemaPlayer.play();
      }, 250);
    }
  }, [globalAudioPlayer, playingAudioId, cinemaPlayer, appSettings.earpieceMode, resetEarpieceRouting]);

  // 动态响应听筒模式切换，正在播放的语音实时切换扬声器/听筒
  useEffect(() => {
    if (!playingAudioId || typeof setAudioModeAsync !== 'function') return;
    setAudioModeAsync({
      allowsRecording: false,
      playsInSilentMode: true,
      shouldPlayInBackground: true,
      interruptionMode: 'mixWithOthers',
      shouldRouteThroughEarpiece: Boolean(appSettings.earpieceMode),
    }).catch(() => {});
  }, [playingAudioId, appSettings.earpieceMode]);

  useEffect(() => {
    if (!globalAudioPlayer || !playingAudioId) return undefined;
    const activeId = playingAudioId;
    const activeSeq = audioPlaySeqRef.current;
    let lastEmitTs = 0;

    const finishPlayback = () => {
      if (audioPlaySeqRef.current !== activeSeq) return;
      try { globalAudioPlayer.pause(); } catch {}
      setPlayingAudioId(null);
      setAudioPlayback(null);
      resetEarpieceRouting();
      if (wasCinemaPlayingRef.current && cinemaPlayer && !cinemaPlayer.playing) {
        cinemaPlayer.play();
      }
    };

    const sub = globalAudioPlayer.addListener('playbackStatusUpdate', (status) => {
      if (audioPlaySeqRef.current !== activeSeq) return;
      const elapsedSinceStart = Date.now() - audioStartedAtRef.current;
      // 过滤 replace 后原生底层可能残留的上一条音轨尾部事件（前 220ms 忽略旧 didJustFinish）
      if (status.didJustFinish && elapsedSinceStart > 220) {
        finishPlayback();
        return;
      }
      const cur = status.currentTime || 0;
      const dur = status.duration || 0;
      if (dur > 0 && cur >= 0 && status.playing) {
        const now = Date.now();
        if (now - lastEmitTs >= 80) {
          lastEmitTs = now;
          const progress = Math.max(0, Math.min(1, cur / dur));
          setAudioPlayback({ id: activeId, progress, currentTime: cur });
        }
      }
    });

    // 兜底超时：防止坏音频文件永远停在播放态（最多等 5 秒仍未起播则自动复位）
    const stallGuard = setTimeout(() => {
      if (audioPlaySeqRef.current !== activeSeq) return;
      if (!globalAudioPlayer.playing && (globalAudioPlayer.currentTime || 0) < 0.05) {
        finishPlayback();
      }
    }, 5000);

    return () => {
      clearTimeout(stallGuard);
      try { sub.remove(); } catch {}
    };
  }, [globalAudioPlayer, playingAudioId, cinemaPlayer, resetEarpieceRouting]);

  const handleAudioFinish = useCallback(() => {
    setPlayingAudioId(null);
    setAudioPlayback(null);
    resetEarpieceRouting();
  }, [resetEarpieceRouting]);
  const dismissAllPanels = () => {
    Keyboard.dismiss();
    chatInputRef.current?.closePanels();
  };

  const clearScrollSettleTimer = useCallback(() => {
    if (scrollSettleTimerRef.current) {
      clearTimeout(scrollSettleTimerRef.current);
      scrollSettleTimerRef.current = null;
    }
    if (momentumGuardTimerRef.current) {
      clearTimeout(momentumGuardTimerRef.current);
      momentumGuardTimerRef.current = null;
    }
    if (scrollIdleTimerRef.current) {
      clearTimeout(scrollIdleTimerRef.current);
      scrollIdleTimerRef.current = null;
    }
    if (measureTimeoutRef.current) {
      clearTimeout(measureTimeoutRef.current);
      measureTimeoutRef.current = null;
    }
  }, []);

  useEffect(() => () => {
    clearScrollSettleTimer();
    if (scrollRetryTimerRef.current) {
      clearTimeout(scrollRetryTimerRef.current);
      scrollRetryTimerRef.current = null;
    }
  }, [clearScrollSettleTimer]);

  const closeActionMenu = useCallback(() => {
    menuOpenSeqRef.current += 1;
    clearScrollSettleTimer();
    menuAnchorRef.current = null;
    activeBubbleMeasureRef.current = null;
    actionMessageRef.current = null;
    isDraggingListRef.current = false;
    isMomentumScrollingRef.current = false;
    setMenuScrollHidden(false);
    setActionMessage(null);
  }, [clearScrollSettleTimer]);

  // 跳转到聊天设置、联系人详情、搜索、收藏或影院时同步关闭长按菜单，防止 hideFloatingPlayer 锁死
  useFocusEffect(
    useCallback(() => {
      return () => {
        if (actionMessageRef.current) closeActionMenu();
      };
    }, [closeActionMenu]),
  );

  // 键盘弹起时自动关闭长按选词/菜单，避免浮层悬停在被顶起的列表上错位
  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const sub = Keyboard.addListener(showEvent, () => {
      if (actionMessageRef.current) closeActionMenu();
    });
    return () => sub.remove();
  }, [closeActionMenu]);

  // 动态计算当前设备聊天可视视口 [viewportTop, viewportBottom]（完全按各设备屏幕、iPad 分栏、输入栏高度自适应，无任何硬编码像素阈值）
  const headerTopOffset = isTabletMode ? Math.max(insets.top + 54, 68) : insets.top + 8;
  const activeContainerHeight = containerSize?.height || windowHeight;
  const chatViewportTop = headerTopOffset + 44;
  const chatViewportBottom = Math.max(
    chatViewportTop + 40,
    activeContainerHeight - Math.max(bottomInputInset, insets.bottom + 68),
  );
  const chatViewportRef = useRef({ top: chatViewportTop, bottom: chatViewportBottom });
  useEffect(() => {
    chatViewportRef.current = { top: chatViewportTop, bottom: chatViewportBottom };
  }, [chatViewportTop, chatViewportBottom]);

  const isBubbleOutOfViewport = useCallback((topY: number, bubbleHeight: number): boolean => {
    const { top: vpTop, bottom: vpBottom } = chatViewportRef.current;
    const bottomY = topY + Math.max(1, bubbleHeight);
    // 气泡与当前设备聊天可见屏幕区域无交集（完全离开可视范围）即判定离开屏幕
    return Math.min(bottomY, vpBottom) - Math.max(topY, vpTop) <= 0;
  }, []);

  const settleMenuAfterScroll = useCallback(() => {
    clearScrollSettleTimer();
    const cur = actionMessageRef.current;
    if (!cur) return;
    const anchor = menuAnchorRef.current;
    if (anchor) {
      const liveTop = anchor.localTop + (scrollOffsetRef.current - anchor.scrollY);
      if (isBubbleOutOfViewport(liveTop, anchor.height)) {
        closeActionMenu();
        return;
      }
    }
    const measureBubble = activeBubbleMeasureRef.current;
    if (!measureBubble || !containerRef.current?.measureInWindow) {
      closeActionMenu();
      return;
    }
    // 250ms 测量超时守卫：高速甩动若 FlatList 已回收原气泡导致 measureInWindow 不回调，自动关闭释放状态与悬浮窗
    let settled = false;
    const tokenSnap = cur.id;
    const openSeqSnap = menuOpenSeqRef.current;
    measureTimeoutRef.current = setTimeout(() => {
      measureTimeoutRef.current = null;
      if (!settled && actionMessageRef.current?.id === tokenSnap && menuOpenSeqRef.current === openSeqSnap) {
        settled = true;
        closeActionMenu();
      }
    }, 250);

    measureBubble((rect) => {
      if (settled) return;
      if (!rect || actionMessageRef.current?.id !== tokenSnap || menuOpenSeqRef.current !== openSeqSnap) {
        settled = true;
        if (measureTimeoutRef.current) {
          clearTimeout(measureTimeoutRef.current);
          measureTimeoutRef.current = null;
        }
        if (actionMessageRef.current?.id === tokenSnap) closeActionMenu();
        return;
      }
      containerRef.current?.measureInWindow((cx, cy) => {
        if (settled) return;
        settled = true;
        if (measureTimeoutRef.current) {
          clearTimeout(measureTimeoutRef.current);
          measureTimeoutRef.current = null;
        }
        if (actionMessageRef.current?.id !== tokenSnap || menuOpenSeqRef.current !== openSeqSnap) return;
        const localX = rect.pageX - cx;
        const localY = rect.pageY - cy;
        if (isBubbleOutOfViewport(localY, rect.height)) {
          closeActionMenu();
          return;
        }
        // 刷新实测基准点，消除滚动期间新消息插入或转文字卡片展开带来的坐标漂移
        menuAnchorRef.current = {
          scrollY: scrollOffsetRef.current,
          localTop: localY,
          height: rect.height,
        };
        setActionMessage((prev) =>
          prev && prev.id === tokenSnap
            ? {
                ...prev,
                layout: {
                  pageX: localX,
                  pageY: localY,
                  width: rect.width,
                  height: rect.height,
                },
              }
            : prev,
        );
        setMenuScrollHidden(false);
      });
    });
  }, [clearScrollSettleTimer, closeActionMenu, isBubbleOutOfViewport]);

  // 屏幕旋转、分屏缩放或输入栏高度变化时重新测量选中气泡；若已超出新视口自动关闭
  useEffect(() => {
    if (!actionMessageRef.current) return;
    if (isDraggingListRef.current || isMomentumScrollingRef.current) return;
    const t = setTimeout(() => {
      if (actionMessageRef.current && !isDraggingListRef.current) {
        settleMenuAfterScroll();
      }
    }, 60);
    return () => clearTimeout(t);
  }, [activeContainerHeight, containerSize?.width, bottomInputInset, settleMenuAfterScroll]);

  const handleListScrollBeginDrag = useCallback(() => {
    dismissAllPanels();
    isDraggingListRef.current = true;
    if (!actionMessageRef.current) return;
    clearScrollSettleTimer();
    isMomentumScrollingRef.current = false;
    setMenuScrollHidden(true);
  }, [clearScrollSettleTimer]);

  const handleListScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const y = e.nativeEvent.contentOffset.y;
      scrollOffsetRef.current = y;
      const cur = actionMessageRef.current;
      if (!cur) return;
      const anchor = menuAnchorRef.current;
      if (anchor) {
        // 倒序 FlatList 中，contentOffset.y 增大对应气泡沿屏幕向下移动（localTop 增大）
        const liveTop = anchor.localTop + (y - anchor.scrollY);
        if (isBubbleOutOfViewport(liveTop, anchor.height)) {
          closeActionMenu();
          return;
        }
      }
      // 惯性滑动期间使用「末次滚动空闲 180ms」检测代替固定 650ms 死等，长列表高速甩动绝不会半途弹出
      if (!isDraggingListRef.current) {
        if (scrollIdleTimerRef.current) clearTimeout(scrollIdleTimerRef.current);
        scrollIdleTimerRef.current = setTimeout(() => {
          scrollIdleTimerRef.current = null;
          if (!isDraggingListRef.current && actionMessageRef.current) {
            isMomentumScrollingRef.current = false;
            settleMenuAfterScroll();
          }
        }, 180);
      }
    },
    [closeActionMenu, isBubbleOutOfViewport, settleMenuAfterScroll],
  );

  const handleListMomentumScrollBegin = useCallback(() => {
    isMomentumScrollingRef.current = true;
    clearScrollSettleTimer();
  }, [clearScrollSettleTimer]);

  const handleListScrollEndDrag = useCallback(() => {
    isDraggingListRef.current = false;
    if (!actionMessageRef.current) return;
    clearScrollSettleTimer();
    // 若用户松手未触发惯性滑动，120ms 后按气泡最新位置重新测量并复现
    scrollSettleTimerRef.current = setTimeout(() => {
      scrollSettleTimerRef.current = null;
      if (!isMomentumScrollingRef.current && !isDraggingListRef.current) {
        settleMenuAfterScroll();
      }
    }, 120);
  }, [clearScrollSettleTimer, settleMenuAfterScroll]);

  const handleListMomentumScrollEnd = useCallback(() => {
    isDraggingListRef.current = false;
    isMomentumScrollingRef.current = false;
    if (!actionMessageRef.current) return;
    settleMenuAfterScroll();
  }, [settleMenuAfterScroll]);

  const handleListTouchStart = useCallback((e: GestureResponderEvent) => {
    dismissAllPanels();
    const cur = actionMessageRef.current;
    listTapTrackRef.current = {
      x: e.nativeEvent.pageX,
      y: e.nativeEvent.pageY,
      startedAt: Date.now(),
      menuToken: cur ? `${cur.id}::${cur.openedAt ?? 0}` : '',
      moved: false,
    };
  }, []);

  const handleListTouchMove = useCallback((e: GestureResponderEvent) => {
    const t = listTapTrackRef.current;
    if (!t.menuToken || t.moved) return;
    const dx = e.nativeEvent.pageX - t.x;
    const dy = e.nativeEvent.pageY - t.y;
    if (dx * dx + dy * dy > 100) {
      t.moved = true;
    }
  }, []);

  const handleListTouchEnd = useCallback(() => {
    const t = listTapTrackRef.current;
    const cur = actionMessageRef.current;
    if (!t.menuToken || t.moved || !cur) return;
    const currentToken = `${cur.id}::${cur.openedAt ?? 0}`;
    // 仅当本次是短促轻点且未在按住期间长按切换到另一条消息时，才关闭当前菜单
    if (currentToken === t.menuToken && Date.now() - t.startedAt < 240) {
      closeActionMenu();
    }
  }, [closeActionMenu]);

  // ===== 长按菜单 / 全屏预览 =====
  const handleOpenMedia = useCallback((tappedItem: LocalChatMessage) => {
    if (actionMessageRef.current) {
      closeActionMenu();
      return;
    }
    Keyboard.dismiss();
    const mediaMessages = messagesRef.current.filter((m) => m.type === 'image' || m.type === 'video').reverse();
    const index = mediaMessages.findIndex((m) => m.id === tappedItem.id);
    if (index !== -1) setPreviewState({ visible: true, index, mediaList: mediaMessages });
  }, [messagesRef, closeActionMenu]);

  const handleLongPressMessage = useCallback((msg: ChatActionMessage) => {
    Keyboard.dismiss();
    clearScrollSettleTimer();
    // 立刻作废本次触摸的「轻点关闭旧菜单」标记，避免长按切换到另一条消息松手瞬间被误关
    listTapTrackRef.current.menuToken = '';
    const seq = ++menuOpenSeqRef.current;
    const openedAt = Date.now();
    menuOpenScrollYRef.current = scrollOffsetRef.current;
    activeBubbleMeasureRef.current = msg.measureSelf ?? null;
    if (containerRef.current?.measureInWindow) {
      containerRef.current.measureInWindow((cx, cy) => {
        if (menuOpenSeqRef.current !== seq) return;
        const localY = msg.layout.pageY - cy;
        const nextAction: ChatActionMessage = {
          ...msg,
          layout: {
            pageX: msg.layout.pageX - cx,
            pageY: localY,
            width: msg.layout.width,
            height: msg.layout.height,
          },
          openedAt,
        };
        menuAnchorRef.current = {
          scrollY: scrollOffsetRef.current,
          localTop: localY,
          height: msg.layout.height,
        };
        actionMessageRef.current = nextAction;
        setMenuScrollHidden(false);
        setActionMessage(nextAction);
      });
    } else {
      const nextAction: ChatActionMessage = { ...msg, openedAt };
      menuAnchorRef.current = {
        scrollY: scrollOffsetRef.current,
        localTop: msg.layout.pageY,
        height: msg.layout.height,
      };
      actionMessageRef.current = nextAction;
      setMenuScrollHidden(false);
      setActionMessage(nextAction);
    }
  }, [clearScrollSettleTimer]);

  const handleCopy = async (text: string | null | undefined) => {
    if (!text) return;
    await Clipboard.setStringAsync(text);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    showChatToast('已复制');
  };

  const handleSaveToAlbum = async (rawValue: string | null | undefined, msgOverride?: ChatActionMessage | null) => {
    try {
      const targetMsg = msgOverride ?? actionMessage;
      const candidate = rawValue || targetMsg?.localUri || targetMsg?.mediaUrl || null;
      if (!candidate) return;
      const { status } = await requestPermissionsAsync();
      if (status !== 'granted') {
        Alert.alert('无法保存', '请在系统设置中允许访问相册。');
        return;
      }

      // 优先读取本地沙盒缓存（支持离线与刚发出的媒体），再透传 https://，最后解析 r2:/convex: 预签名
      let resolvedUrl: string | null = null;
      if (targetMsg?.id) {
        const kind = targetMsg.type === 'video' ? 'video' : 'image';
        resolvedUrl = await resolveLocalMedia(targetMsg.id, kind).catch(() => null);
      }
      if (!resolvedUrl && isLocalUri(candidate)) {
        resolvedUrl = normalizeFileUri(candidate);
      }
      if (!resolvedUrl && /^https?:\/\//i.test(candidate.trim())) {
        resolvedUrl = candidate.trim();
      }
      if (!resolvedUrl) {
        const storagePath = toStoragePath(candidate);
        resolvedUrl = storagePath ? await getSignedUrl(storagePath) : null;
      }
      if (!resolvedUrl) {
        Alert.alert('保存失败', '媒体地址无效或已失效，请稍后重试。');
        return;
      }

      let localUri = resolvedUrl;
      let tempFile = null;
      if (/^https?:\/\//i.test(resolvedUrl)) {
        const pathOnly = resolvedUrl.split('?')[0]!.split('#')[0]!;
        const rawExt = pathOnly.split('/').pop()?.split('.').pop()?.toLowerCase() || '';
        const fallbackExt = targetMsg?.type === 'video' ? 'mp4' : 'jpg';
        const ext = /^[a-z0-9]{2,5}$/.test(rawExt) ? rawExt : fallbackExt;
        const target = new File(Paths.cache, `save_${Date.now()}.${ext}`);
        tempFile = await File.downloadFileAsync(resolvedUrl, target, { idempotent: true });
        localUri = tempFile.uri;
      }

      await Asset.create(localUri);
      if (tempFile) { try { tempFile.delete(); } catch {} }

      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      showChatToast('已保存到相册');
    } catch (e) {
      console.warn('保存到相册失败:', e);
      Alert.alert('保存失败', '媒体保存失败，请稍后重试。');
    }
  };

  const handleFavorite = useCallback((selectedText?: string) => {
    const msg = actionMessageRef.current ?? actionMessage;
    if (!msg) return;
    const targetMsg =
      selectedText && selectedText.trim()
        ? { ...msg, type: 'text' as const, text: selectedText.trim() }
        : msg;
    const added = favorites.addFavorite(targetMsg, { peerId: targetId, peerName: targetName || '' });
    if (added) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      showChatToast('已收藏');
    } else {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
      showChatToast('已在收藏中', { kind: 'warning' });
    }
  }, [actionMessage, favorites, targetId, targetName, showChatToast]);

  const handleOpenForwardPicker = useCallback((msg: ChatActionMessage, selectedText?: string) => {
    setForwardState({ msg, selectedText });
  }, []);

  const handleConfirmForwardToPeer = useCallback(
    async (friendId: string, friendName: string) => {
      if (!user?.id || !forwardState) return;
      const { msg, selectedText } = forwardState;
      setForwardState(null);
      const clientMsgId = Crypto.randomUUID();
      const forwardType = selectedText ? 'text' : (msg.type || 'text');
      const forwardText = selectedText ? selectedText : (msg.text ?? undefined);
      const mediaPath = !selectedText ? (msg.remotePath || msg.mediaUrl || undefined) : undefined;
      const thumbPath = !selectedText ? (msg.thumbnailUrl || undefined) : undefined;

      const sent = await sendAgoraChatMessage(user.id, friendId, {
        clientMsgId,
        type: forwardType,
        text: forwardText,
        mediaUrl: mediaPath,
        thumbnailUrl: thumbPath,
        duration: !selectedText ? msg.duration : undefined,
      });
      if (sent.ok) {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        showChatToast(`已转发给 ${friendName}`);
        const pushPreview =
          forwardType === 'image'
            ? '[图片]'
            : forwardType === 'video'
              ? '[视频]'
              : forwardType === 'audio'
                ? '[语音消息]'
                : forwardText || '[转发消息]';
        void sendPushNotification(friendId, '', pushPreview, { type: 'chat', targetId: user.id });
      } else {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
        showChatToast(sent.error || '转发失败，请检查网络', { kind: 'warning' });
      }
    },
    [user, forwardState, showChatToast],
  );
  const handleDelete = useCallback((id: string) => {
    setConfirmDialog({ kind: 'delete', id });
  }, []);
  const handleRecallMsg = useCallback((id: string) => {
    setConfirmDialog({ kind: 'recall', id });
  }, []);
  const handleConfirmDialogAction = useCallback(async () => {
    const current = confirmDialog;
    setConfirmDialog(null);
    if (!current) return;
    if (current.kind === 'recall') {
      const res = await revokeMessage(current.id);
      if (res && !res.ok) {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
        showChatToast('撤回失败，请稍后重试', { kind: 'warning' });
        return;
      }
    } else {
      await deleteMessage(current.id);
    }
    // 撤回或删除语音消息后同步清理内存与磁盘转文字缓存
    if (user?.id && targetId) {
      void removeVoiceTranscriptCache(user.id, targetId, current.id);
    }
    setVoiceTranscripts((prev) => {
      if (!prev[current.id]) return prev;
      const next = { ...prev };
      delete next[current.id];
      return next;
    });
  }, [confirmDialog, revokeMessage, deleteMessage, showChatToast, user, targetId]);

  const handleStartCall = useCallback((type: 'audio' | 'video') => {
    Keyboard.dismiss();
    audioPlaySeqRef.current += 1;
    try { globalAudioPlayer.pause(); } catch {}
    setPlayingAudioId(null);
    setAudioPlayback(null);
    setCallState({ visible: true, kind: type });
  }, [globalAudioPlayer]);

  const openChatSettings = useCallback(() => {
    if (!targetId) return;
    Keyboard.dismiss();
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    router.push({
      pathname: '/chat/chat_settings',
      params: { targetId, targetName: targetName || '' },
    });
  }, [router, targetId, targetName]);

  const handleSendRecordedAudio = useCallback(
    async (tempUri: string, durationSec: number) => {
      if (!user?.id || !targetId || !tempUri) return;
      const msgId = Crypto.randomUUID();
      const localUri = await persistMedia(tempUri, msgId, 'audio');
      const stableUploadUri = localUri || tempUri;
      const clampedDuration = Math.max(1, Math.min(60, Math.round(durationSec || 1)));
      saveAndSend({
        id: msgId,
        type: 'audio',
        mediaUrl: stableUploadUri,
        localUri: stableUploadUri,
        duration: clampedDuration,
        isMe: true,
        status: 'sending',
        timestamp: Date.now(),
      });
      const audioResult = await uploadMediaFile(stableUploadUri, 'audio', user.id);
      if (!audioResult?.path) {
        patchMessage(msgId, { status: 'failed' });
        return;
      }
      patchMessage(msgId, { remotePath: audioResult.path });
      const sent = await sendAgoraChatMessage(user.id, targetId, {
        clientMsgId: msgId,
        type: 'audio',
        mediaUrl: audioResult.path,
        duration: clampedDuration,
      });
      if (!sent.ok) {
        patchMessage(msgId, { status: 'failed' });
        return;
      }
      const finalId = sent.msgId || msgId;
      const sandboxUri =
        (finalId !== msgId && stableUploadUri
          ? await persistMedia(stableUploadUri, finalId, 'audio')
          : null) ||
        localUri ||
        (await resolveLocalMedia(finalId, 'audio'));
      patchMessage(msgId, {
        id: finalId,
        mediaUrl: audioResult.path,
        remotePath: audioResult.path,
        localUri: sandboxUri || stableUploadUri,
        status: 'sent',
      });
      if (finalId !== msgId) {
        void migrateVoiceTranscriptCacheKey(user.id, targetId, msgId, finalId);
        setVoiceTranscripts((prev) => {
          if (!prev[msgId]) return prev;
          const next = { ...prev, [finalId]: prev[msgId]! };
          delete next[msgId];
          return next;
        });
      }
      void sendPushNotification(targetId, '', '[语音消息]', {
        type: 'chat',
        targetId: user.id,
      });
    },
    [user, targetId, saveAndSend, patchMessage],
  );

  const handleStartRecordPress = useCallback(() => {
    audioPlaySeqRef.current += 1;
    try { globalAudioPlayer.pause(); } catch {}
    setPlayingAudioId(null);
    setAudioPlayback(null);
    return startRecord();
  }, [globalAudioPlayer, startRecord]);

  const handlePickMediaPress = useCallback(() => {
    Keyboard.dismiss();
    setMediaPickerVisible(true);
  }, []);

  const handlePickLocationPress = useCallback(() => {
    if (!targetId) return;
    Keyboard.dismiss();
    router.push({
      pathname: '/chat/location',
      params: { targetId, targetName: targetName || '' },
    });
  }, [router, targetId, targetName]);

  const chatTheme = isDark ? chatColors.dark : chatColors.light;
  const darkHeaderBorder = isDark
    ? { borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(255,255,255,0.16)' }
    : undefined;
  const effectiveBg =
    chatBackgroundColor === palette.background ? chatTheme.pageBg : chatBackgroundColor;
  const handleQuoteMessage = useCallback(
    (msg: ChatActionMessage, selection?: PartialQuoteSelection) => {
      if (!msg?.id) return;
      const senderName = msg.isMe ? (selfDisplayName || '我') : (targetName || '好友');
      let preview = '';
      let contextBefore: string | undefined;
      let contextAfter: string | undefined;
      if (selection?.text && selection.text.trim()) {
        preview = selection.text.replace(/\s+/g, ' ').trim();
        contextBefore = selection.contextBefore;
        contextAfter = selection.contextAfter;
      } else if (msg.type === 'image') {
        preview = '[图片]';
      } else if (msg.type === 'video') {
        preview = '[视频]';
      } else if (msg.type === 'audio' || msg.subtype === 'SYNC_AUDIO') {
        const existingTranscript = voiceTranscriptsRef.current[msg.id];
        preview =
          existingTranscript?.status === 'done' && existingTranscript.text
            ? `[语音] ${existingTranscript.text}`
            : `[语音 ${Math.max(1, Math.round(msg.duration || 1))}″]`;
      } else if (msg.subtype === 'SYNC_CINEMA_ENDED') {
        preview = '[本次同步放映已结束]';
      } else if (msg.type === 'cinema_invite' || msg.subtype === 'SYNC_CINEMA_INVITE') {
        preview = '[邀请同步观影]';
      } else if (msg.subtype === 'SYNC_PARTNER_INVITE') {
        preview = '[健康搭子邀请]';
      } else {
        const loc = parseLocationMessage(msg.text || '');
        if (loc) {
          preview = `[位置] ${loc.label}`;
        } else if (msg.type === 'location') {
          preview = msg.text || '[位置]';
        } else {
          preview = (msg.text || '').replace(/\s+/g, ' ').trim() || '[消息]';
        }
      }
      setReplyTarget({
        msgId: msg.id,
        senderName: senderName.slice(0, 32),
        type: msg.type || 'text',
        preview: preview.slice(0, 500),
        ...(contextBefore ? { contextBefore: contextBefore.slice(0, 48) } : {}),
        ...(contextAfter ? { contextAfter: contextAfter.slice(0, 48) } : {}),
      });
      chatInputRef.current?.focusInput();
    },
    [selfDisplayName, targetName],
  );

  const handleJumpToMessage = useCallback((msgId: string) => {
    if (actionMessageRef.current) {
      closeActionMenu();
      return;
    }
    if (!msgId) return;
    const list = messagesRef.current;
    const idx = list.findIndex((m) => m.id === msgId || m.clientKey === msgId);
    if (idx < 0) {
      showChatToast('原消息未加载或已删除', { kind: 'warning' });
      return;
    }
    const resolvedId = list[idx]!.id;
    try {
      flatListRef.current?.scrollToIndex({ index: idx, animated: true, viewPosition: 0.45 });
    } catch {
      try {
        flatListRef.current?.scrollToOffset({ offset: Math.max(0, idx * 76), animated: true });
      } catch {}
    }
    setHighlightedMsgId(resolvedId);
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = setTimeout(() => {
      highlightTimerRef.current = null;
      setHighlightedMsgId(null);
    }, 1500);
  }, [messagesRef, showChatToast, closeActionMenu]);

  const runVoiceTranscript = useCallback(async (msg: LocalChatMessage) => {
    if (!msg?.id || !user?.id || !targetId) return;
    const msgId = msg.id;
    const uid = user.id;
    const peer = targetId;
    const sessionSnap = prevRoomSessionRef.current;
    setVoiceTranscripts((prev) => ({
      ...prev,
      [msgId]: { status: 'loading', visible: true },
    }));
    const res = await transcribeExistingVoiceMessage(msg);
    // 若在途期间该语音消息已被撤回或删除，放弃写回磁盘与内存态防止残留僵尸卡片
    const stillExists = messagesRef.current.some(
      (m) => (m.id === msgId || m.clientKey === msgId) && m.type !== 'action',
    );
    if (!stillExists) {
      if (prevRoomSessionRef.current === sessionSnap) {
        setVoiceTranscripts((prev) => {
          if (!prev[msgId]) return prev;
          const next = { ...prev };
          delete next[msgId];
          return next;
        });
      }
      return;
    }
    if (res.ok) {
      void upsertVoiceTranscriptCache(uid, peer, msgId, res.text, true);
    }
    if (prevRoomSessionRef.current !== sessionSnap) return;
    setVoiceTranscripts((prev) => {
      if (res.ok) {
        return {
          ...prev,
          [msgId]: { status: 'done', text: res.text, visible: true },
        };
      }
      return {
        ...prev,
        [msgId]: { status: 'error', error: res.message, visible: true },
      };
    });
  }, [user, targetId, messagesRef]);

  const handleTranscribeVoiceMessage = useCallback((msg: ChatActionMessage) => {
    if (!msg?.id) return;
    const current = voiceTranscriptsRef.current[msg.id];
    if (current?.status === 'done' && current.text) {
      const nextVisible = !current.visible;
      setVoiceTranscripts((prev) => ({
        ...prev,
        [msg.id]: { ...current, visible: nextVisible },
      }));
      if (user?.id && targetId) {
        void setVoiceTranscriptVisibilityCache(user.id, targetId, msg.id, nextVisible);
      }
      return;
    }
    if (current?.status === 'error' && current.visible) {
      setVoiceTranscripts((prev) => {
        const next = { ...prev };
        delete next[msg.id];
        return next;
      });
      return;
    }
    if (current?.status === 'loading') return;
    void runVoiceTranscript(msg);
  }, [runVoiceTranscript, user, targetId]);

  const handleHideTranscript = useCallback((msgId: string) => {
    setVoiceTranscripts((prev) => {
      const entry = prev[msgId];
      if (!entry) return prev;
      if (entry.status === 'done') {
        if (user?.id && targetId) {
          void setVoiceTranscriptVisibilityCache(user.id, targetId, msgId, false);
        }
        return { ...prev, [msgId]: { ...entry, visible: false } };
      }
      const next = { ...prev };
      delete next[msgId];
      return next;
    });
  }, [user, targetId]);

  const handleCopyTranscript = useCallback(async (text: string) => {
    if (!text) return;
    await Clipboard.setStringAsync(text);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    showChatToast('已复制文字');
  }, [showChatToast]);

  // 搜索/收藏页跳转进入聊天室时，首帧加载完即精准滚动到目标消息并高亮 1.5s
  useEffect(() => {
    if (!initialJumpMsgId || loading || messages.length === 0) return;
    const jumpKey = `${targetId}::${initialJumpMsgId}`;
    if (initialJumpDoneRef.current === jumpKey) return;
    initialJumpDoneRef.current = jumpKey;
    const t = setTimeout(() => {
      handleJumpToMessage(initialJumpMsgId);
    }, 120);
    return () => clearTimeout(t);
  }, [initialJumpMsgId, loading, messages.length, targetId, handleJumpToMessage]);

  // 仅在最后一条己方真实消息（非系统/拍一拍/失败态）展示圆形小头像「已读」回执
  const lastOwnMessageId = useMemo(() => {
    const hit = messages.find(
      (m) => m.isMe && !isCenteredMessage(m) && m.status !== 'failed' && m.status !== 'error',
    );
    return hit?.id ?? null;
  }, [messages]);

  const forwardFriendsList = useMemo(() => {
    if (Array.isArray(liveFriends) && liveFriends.length > 0) {
      return liveFriends.map((f) => ({
        id: f.id,
        name: f.remark?.trim() || f.nickname?.trim() || f.username?.trim() || 'Sync 好友',
        avatarUrl: f.avatarUrl ?? null,
      }));
    }
    return (getCachedFriendsListSync(user?.id) ?? []).map((f) => ({
      id: f.id,
      name: f.remark?.trim() || f.nickname?.trim() || f.username?.trim() || 'Sync 好友',
      avatarUrl: f.avatar_url ?? null,
    }));
  }, [liveFriends, user?.id]);

  const activeMenuTargetId = !menuScrollHidden ? (actionMessage?.id ?? null) : null;
  const flatListExtraData = useMemo(
    () => ({
      isDark,
      playingAudioId,
      audioPlayback,
      highlightedMsgId,
      voiceTranscripts,
      lastOwnMessageId,
      menuTargetId: activeMenuTargetId,
    }),
    [isDark, playingAudioId, audioPlayback, highlightedMsgId, voiceTranscripts, lastOwnMessageId, activeMenuTargetId],
  );

  return (
    <View
      ref={containerRef}
      collapsable={false}
      onLayout={(e) => {
        const { width: w, height: h } = e.nativeEvent.layout;
        if (w > 0 && h > 0) {
          containerSizeRef.current = { width: w, height: h };
          setContainerSize((prev) =>
            prev && Math.abs(prev.width - w) < 1 && Math.abs(prev.height - h) < 1
              ? prev
              : { width: w, height: h },
          );
        }
      }}
      style={[styles.container, { backgroundColor: effectiveBg }]}
    >
      {customPhotoBg ? (
        <>
          <Image
            source={{ uri: customPhotoBg.uri }}
            contentFit="cover"
            cachePolicy="memory-disk"
            transition={0}
            style={StyleSheet.absoluteFill}
          />
          <View
            pointerEvents="none"
            style={[
              StyleSheet.absoluteFill,
              { backgroundColor: `rgba(0, 0, 0, ${customPhotoBg.dimOpacity})` },
            ]}
          />
        </>
      ) : null}
      <SkeletonCrossfade
        loading={loading || isOwnerMismatch}
        delayMs={90}
        fadeMs={180}
        style={styles.chatArea}
        skeleton={<ChatMessagesSkeleton topPadding={headerTopOffset + 64} dark={isDark} />}
      >
        <View style={[styles.chatArea, !customPhotoBg && { backgroundColor: effectiveBg }]}>
          <FlatList
            ref={flatListRef} data={messages} keyExtractor={(item) => item.clientKey || item.id}
            extraData={flatListExtraData}
            onScrollToIndexFailed={({ index, averageItemLength }) => {
              flatListRef.current?.scrollToOffset({
                offset: Math.max(0, index * (averageItemLength || 76)),
                animated: true,
              });
              if (scrollRetryTimerRef.current) clearTimeout(scrollRetryTimerRef.current);
              scrollRetryTimerRef.current = setTimeout(() => {
                scrollRetryTimerRef.current = null;
                try {
                  flatListRef.current?.scrollToIndex({ index, animated: true, viewPosition: 0.45 });
                } catch {}
              }, 120);
            }}
            renderItem={({ item, index }) => {
              const itemTime = getMsgTime(item);
              const prevMsg = messages[index + 1];
              const nextMsg = messages[index - 1];
              const prevTime = getMsgTime(prevMsg);
              const nextTime = getMsgTime(nextMsg);

              const shouldShowTime = !prevMsg || (itemTime > 0 && prevTime > 0 && Math.abs(itemTime - prevTime) >= 15 * 60 * 1000);
              const nextShowsTime = Boolean(nextMsg && itemTime > 0 && nextTime > 0 && Math.abs(nextTime - itemTime) >= 15 * 60 * 1000);
              const timeText = shouldShowTime && itemTime > 0 ? formatWeChatTime(itemTime) : '';
              const isItemPlaying = playingAudioId === item.id;

              const itemCentered = isCenteredMessage(item);
              const prevCentered = isCenteredMessage(prevMsg);
              const nextCentered = isCenteredMessage(nextMsg);
              const showAvatar =
                !itemCentered &&
                (shouldShowTime || prevCentered || !prevMsg || prevMsg.isMe !== item.isMe);
              const isGroupedWithNext =
                !itemCentered &&
                !nextCentered &&
                !nextShowsTime &&
                Boolean(nextMsg && nextMsg.isMe === item.isMe);

              return (
                <View>
                  {!!timeText && (
                    <View style={styles.timeDividerContainer}>
                      <Text
                        style={[styles.timeDividerText, { color: palette.textSecondary }]}
                      >
                        {timeText}
                      </Text>
                    </View>
                  )}
                  <MessageBubble
                    item={item}
                    palette={palette}
                    peerName={targetName}
                    peerId={targetId}
                    peerAvatarUrl={peerAvatarUrl}
                    selfId={user?.id ?? null}
                    selfName={selfDisplayName}
                    selfAvatarUrl={selfAvatarUrl}
                    showAvatar={showAvatar}
                    isGroupedWithNext={isGroupedWithNext}
                    onPressPeerAvatar={handleOpenPeerProfile}
                    onDoubleTapPeerAvatar={handlePatPeer}
                    onDoubleTapSelfAvatar={handlePatSelf}
                    showReceipt={item.id === lastOwnMessageId}
                    isHighlighted={highlightedMsgId === item.id}
                    isMenuTarget={!menuScrollHidden && actionMessage?.id === item.id}
                    voiceTranscript={voiceTranscripts[item.id] ?? null}
                    onJumpToMessage={handleJumpToMessage}
                    onCopyTranscript={handleCopyTranscript}
                    onHideTranscript={handleHideTranscript}
                    onRetryTranscript={runVoiceTranscript}
                    onPreviewMedia={handleOpenMedia}
                    isPlaying={isItemPlaying}
                    audioProgress={isItemPlaying && audioPlayback?.id === item.id ? audioPlayback.progress : 0}
                    audioCurrentTime={isItemPlaying && audioPlayback?.id === item.id ? audioPlayback.currentTime : 0}
                    onToggleAudio={handleToggleAudio}
                    onAudioFinish={handleAudioFinish}
                    onLongPressMessage={handleLongPressMessage}
                    onJoinCinema={handleJoinCinema}
                    onAcceptPartner={handleAcceptPartner}
                    onRejectPartner={handleRejectPartner}
                    onResendMessage={handleResendMessage}
                    onRedialCall={handleStartCall}
                  />
                </View>
              );
            }}
            inverted
            onEndReached={() => { void loadMoreMessages(); }}
            onEndReachedThreshold={0.25}
            ListFooterComponent={
              loadingMore ? (
                <View style={{ paddingVertical: 14, alignItems: 'center' }}>
                  <ActivityIndicator size="small" color={palette.textSecondary} />
                </View>
              ) : undefined
            }
            contentContainerStyle={[
              styles.listContent,
              { paddingTop: bottomInputInset, paddingBottom: headerTopOffset + 64 },
            ]}
            showsVerticalScrollIndicator={false}
            keyboardDismissMode="on-drag"
            onScroll={handleListScroll}
            scrollEventThrottle={16}
            onScrollBeginDrag={handleListScrollBeginDrag}
            onScrollEndDrag={handleListScrollEndDrag}
            onMomentumScrollBegin={handleListMomentumScrollBegin}
            onMomentumScrollEnd={handleListMomentumScrollEnd}
            onTouchStart={handleListTouchStart}
            onTouchMove={handleListTouchMove}
            onTouchEnd={handleListTouchEnd}
            keyboardShouldPersistTaps="handled"
            initialNumToRender={15} maxToRenderPerBatch={10} windowSize={3}
            removeClippedSubviews={false}
            updateCellsBatchingPeriod={50}
          />
        </View>
      </SkeletonCrossfade>

      {/* 输入栏常驻于骨架层外，进房第 0 帧即刻渲染，永不闪空或因首帧加载消失 */}
      <ChatInputBar
        ref={chatInputRef}
        sessionKey={`${currentOwnerKey}::${targetId}`}
        palette={palette}
        isChatLoaded={!isOwnerMismatch}
        enterToSend={Boolean(appSettings.enterToSend)}
        replyTarget={replyTarget}
        onCancelReply={() => setReplyTarget(null)}
        onSendText={handleSendText}
        onStartRecord={handleStartRecordPress}
        onStopRecord={stopAndSendRecord}
        onCancelRecord={cancelRecord}
        onStopRecordForTranscribe={stopRecordForTranscribe}
        onSendRecordedAudio={handleSendRecordedAudio}
        onMaxRecordReached={handleMaxRecordReached}
        onPickMedia={handlePickMediaPress}
        onPickLocation={handlePickLocationPress}
        onNudge={handleNudge}
        audioRecorder={audioRecorder}
        onStartCall={handleStartCall}
        onPanelVisibilityChange={(visible) => {
          if (visible && actionMessageRef.current) closeActionMenu();
        }}
        onBottomInsetChange={setBottomInputInset}
      />

      {/* 顶部悬浮 Liquid Glass 导航栏：叠放于消息流之上，上滑时消息自然穿透到玻璃胶囊后方 */}
      <View style={[styles.header, { top: headerTopOffset }]} pointerEvents="box-none">
        {!isTabletMode ? (
          <SpringGlassPressable
            onPress={() => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
              onBack?.();
            }}
            accessibilityLabel="返回"
          >
            <GlassSurface dark={isDark} radius={22} style={[styles.headerCircleBtn, darkHeaderBorder]}>
              <SemanticIcon name="chevronBack" size={20} color={chatTheme.primaryText} />
            </GlassSurface>
          </SpringGlassPressable>
        ) : (
          <View style={styles.headerSpacer} pointerEvents="none" />
        )}

        <GlassSurface dark={isDark} radius={22} style={[styles.headerTitlePill, darkHeaderBorder]}>
          <Text numberOfLines={1} style={[styles.headerTitle, { color: chatTheme.primaryText }]}>
            {targetName || '好友'}
          </Text>
        </GlassSurface>

        <SpringGlassPressable
          onPress={openChatSettings}
          accessibilityLabel="聊天设置"
          accessibilityHint="打开单聊聊天设置"
        >
          <GlassSurface dark={isDark} radius={22} style={[styles.headerCircleBtn, darkHeaderBorder]}>
            <SemanticIcon name="ellipsis" size={20} color={chatTheme.primaryText} />
          </GlassSurface>
        </SpringGlassPressable>
      </View>

      {/* 统一居中 HUD 提示浮层（复制/收藏/保存/说话太短/警告等全部统一样式居中展示） */}
      {toastState ? (
        <View pointerEvents="none" style={styles.centerToastHost}>
          <View
            style={[
              styles.centerToastCard,
              {
                backgroundColor: isDark ? 'rgba(42, 44, 52, 0.96)' : 'rgba(28, 28, 30, 0.88)',
                borderColor: isDark ? 'rgba(255, 255, 255, 0.16)' : 'rgba(255, 255, 255, 0.1)',
              },
            ]}
          >
            <Ionicons
              name={toastState.kind === 'warning' ? 'alert-circle' : 'checkmark-circle'}
              size={26}
              color={toastState.kind === 'warning' ? '#FF9F0A' : '#30D158'}
            />
            <Text style={styles.centerToastText}>{toastState.text}</Text>
          </View>
        </View>
      ) : null}

      {/* Figma `304:1315` 撤回确认 & `304:1427` 删除确认 Liquid Glass 居中弹性确认卡片 */}
      <AppleSpringModal
        visible={confirmDialog !== null}
        variant="dialog"
        onClose={() => setConfirmDialog(null)}
        contentStyle={styles.confirmBoxWrap}
      >
        <GlassSurface dark={isDark} radius={24} style={styles.confirmCard}>
          <Text style={[styles.confirmTitle, { color: chatTheme.primaryText }]}>
            {confirmDialog?.kind === 'recall' ? '撤回这条消息？' : '删除这条消息？'}
          </Text>
          <Text style={[styles.confirmDesc, { color: chatTheme.secondaryText }]}>
            {confirmDialog?.kind === 'recall'
              ? '撤回后，双方将看到撤回提示。'
              : '仅从你的聊天记录中删除。'}
          </Text>
          <View style={[styles.confirmDivider, { backgroundColor: chatTheme.divider }]} />
          <View style={styles.confirmActions}>
            <Pressable
              onPress={() => setConfirmDialog(null)}
              style={({ pressed }) => [styles.confirmBtn, pressed && Platform.OS === 'ios' && { opacity: 0.6 }]}
            >
              <Text style={[styles.confirmCancelText, { color: chatTheme.primaryText }]}>
                取消
              </Text>
            </Pressable>
            <View style={[styles.confirmVertSep, { backgroundColor: chatTheme.divider }]} />
            <Pressable
              onPress={handleConfirmDialogAction}
              style={({ pressed }) => [styles.confirmBtn, pressed && Platform.OS === 'ios' && { opacity: 0.6 }]}
            >
              <Text
                style={[
                  styles.confirmDestructiveText,
                  {
                    color:
                      confirmDialog?.kind === 'delete'
                        ? chatTheme.danger
                        : chatTheme.accent,
                  },
                ]}
              >
                {confirmDialog?.kind === 'recall' ? '撤回' : '删除'}
              </Text>
            </Pressable>
          </View>
        </GlassSurface>
      </AppleSpringModal>

      <ChatMediaPickerSheet
        visible={mediaPickerVisible}
        onClose={() => setMediaPickerVisible(false)}
        onSendAssets={sendMediaAssets}
        onFallbackSystemPicker={pickAndSendMedia}
      />

      <Modal
        visible={previewState.visible}
        transparent={true}
        statusBarTranslucent
        navigationBarTranslucent
        supportedOrientations={['portrait', 'landscape', 'landscape-left', 'landscape-right']}
        animationType="none"
        onRequestClose={() => setPreviewState((p) => ({ ...p, visible: false }))}
      >
        {previewState.visible && (
          <InteractiveMediaViewer
            mediaList={previewState.mediaList}
            initialIndex={previewState.index}
            onClose={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); setPreviewState((p) => ({ ...p, visible: false })); }}
          />
        )}
      </Modal>
      <AppleSpringModal
        visible={forwardState !== null}
        variant="dialog"
        onClose={() => setForwardState(null)}
        contentStyle={styles.confirmBoxWrap}
      >
        <GlassSurface dark={isDark} radius={24} style={[styles.confirmCard, { paddingBottom: 12 }]}>
          <Text style={[styles.confirmTitle, { color: chatTheme.primaryText, marginBottom: 12 }]}>
            转发给好友
          </Text>
          <FlatList
            data={forwardFriendsList}
            keyExtractor={(f) => f.id}
            style={{ maxHeight: 280, width: '100%' }}
            ListEmptyComponent={
              <Text style={{ textAlign: 'center', color: chatTheme.secondaryText, paddingVertical: 18 }}>
                暂无可转发的好友
              </Text>
            }
            renderItem={({ item: friend }) => (
              <Pressable
                onPress={() => { void handleConfirmForwardToPeer(friend.id, friend.name); }}
                style={({ pressed }) => [
                  {
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 12,
                    paddingVertical: 10,
                    paddingHorizontal: 14,
                    borderTopWidth: StyleSheet.hairlineWidth,
                    borderTopColor: chatTheme.divider,
                    opacity: pressed ? 0.65 : 1,
                  },
                ]}
              >
                <ChatAvatar
                  seed={friend.id}
                  name={friend.name}
                  avatarUrl={friend.avatarUrl}
                  size={36}
                  radius={10}
                  dark={isDark}
                />
                <Text
                  numberOfLines={1}
                  style={{ flex: 1, fontSize: 15, fontWeight: '500', color: chatTheme.primaryText }}
                >
                  {friend.name}
                </Text>
              </Pressable>
            )}
          />
          <View style={[styles.confirmDivider, { backgroundColor: chatTheme.divider, marginTop: 6 }]} />
          <Pressable
            onPress={() => setForwardState(null)}
            style={({ pressed }) => [styles.confirmBtn, { width: '100%', opacity: pressed ? 0.6 : 1 }]}
          >
            <Text style={[styles.confirmCancelText, { color: chatTheme.secondaryText }]}>取消</Text>
          </Pressable>
        </GlassSurface>
      </AppleSpringModal>
      <ChatContextMenu
        actionMessage={actionMessage}
        temporarilyHidden={menuScrollHidden}
        bottomInset={bottomInputInset}
        viewportTop={chatViewportTop}
        viewportBottom={chatViewportBottom}
        onClose={closeActionMenu}
        onCopy={handleCopy}
        onSave={handleSaveToAlbum}
        onQuote={handleQuoteMessage}
        onForward={handleOpenForwardPicker}
        onTranscribeVoice={handleTranscribeVoiceMessage}
        isVoiceTranscriptVisible={Boolean(
          actionMessage &&
            voiceTranscripts[actionMessage.id]?.visible &&
            voiceTranscripts[actionMessage.id]?.status !== 'loading',
        )}
        onFavorite={handleFavorite}
        onDelete={handleDelete}
        onRecall={handleRecallMsg}
      />
      <ChatCallOverlay
        visible={callState.visible}
        initialKind={callState.kind}
        peerId={targetId}
        peerName={targetName || '好友'}
        peerAvatarUrl={peerAvatarUrl}
        onHangup={({ kind, durationSec, outcome }) => {
          setCallState((prev) => ({ ...prev, visible: false }));
          const label = kind === 'video' ? '视频通话' : '语音通话';
          const text =
            outcome === 'completed' && durationSec > 0
              ? `${label} ${formatDuration(durationSec)}`
              : outcome === 'no_answer'
                ? `${label} 对方未接听`
                : outcome === 'missed'
                  ? kind === 'video'
                    ? '未接视频来电'
                    : '未接语音来电'
                  : outcome === 'declined'
                    ? `已拒绝${label}`
                    : `${label}已取消`;
          const localCallMsgId = Crypto.randomUUID();
          const isMeRecord = outcome !== 'missed';
          saveAndSend({
            id: localCallMsgId,
            type: 'action',
            text,
            isMe: isMeRecord,
            status: isMeRecord ? 'sending' : 'sent',
            timestamp: Date.now(),
          });
          if (user?.id && targetId) {
            void sendAgoraChatMessage(user.id, targetId, {
              clientMsgId: localCallMsgId,
              type: 'action',
              text,
            }).then((sent) => {
              if (!sent.ok) {
                patchMessage(localCallMsgId, { status: 'failed' });
                return;
              }
              patchMessage(localCallMsgId, {
                id: sent.msgId || localCallMsgId,
                status: 'sent',
              });
            });
          }
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, position: 'relative' },
  header: {
    position: 'absolute',
    left: 0,
    right: 0,
    zIndex: 20,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    gap: 12,
  },
  headerCircleBtn: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerSpacer: { width: 44, height: 44 },
  headerTitlePill: {
    height: 44,
    paddingHorizontal: 22,
    maxWidth: 220,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: { fontSize: 17, fontWeight: '500' },
  chatArea: { flex: 1, position: 'relative' }, listContent: { paddingHorizontal: 12 },
  loadingContainer: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  timeDividerContainer: { alignItems: 'center', justifyContent: 'center', marginVertical: 10, width: '100%' },
  timeDividerText: { fontSize: 12, textAlign: 'center', fontWeight: '500' },
  centerToastHost: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 120,
    elevation: 20,
  },
  centerToastCard: {
    minWidth: 148,
    maxWidth: 240,
    paddingHorizontal: 22,
    paddingVertical: 16,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.28,
    shadowRadius: 20,
    elevation: 20,
  },
  centerToastText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '600',
    textAlign: 'center',
  },
  confirmBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.34)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  confirmBoxWrap: { width: '100%', maxWidth: 310 },
  confirmCard: {
    paddingTop: 22,
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 14 },
    shadowOpacity: 0.22,
    shadowRadius: 28,
    elevation: 12,
  },
  confirmTitle: {
    fontSize: 17,
    fontWeight: '600',
    textAlign: 'center',
    paddingHorizontal: 20,
  },
  confirmDesc: {
    fontSize: 13,
    lineHeight: 18,
    textAlign: 'center',
    marginTop: 8,
    marginBottom: 20,
    paddingHorizontal: 20,
  },
  confirmDivider: { height: StyleSheet.hairlineWidth, width: '100%' },
  confirmActions: { flexDirection: 'row', height: 48 },
  confirmBtn: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  confirmVertSep: { width: StyleSheet.hairlineWidth, height: '100%' },
  confirmCancelText: { fontSize: 16, fontWeight: '400' },
  confirmDestructiveText: { fontSize: 16, fontWeight: '600' },
});
// --- END OF FILE src/components/ChatRoomInner.tsx ---