// --- START OF FILE src/components/ChatRoomInner.tsx ---
import type { LocalChatMessage } from '../hooks/chat/useChatMessages';
import type { ChatActionMessage } from './ChatContextMenu';
import type { ChatInputHandle } from './ChatInputBar';
import React, { useState, useRef, useCallback, useEffect } from 'react';
import { View, Text, StyleSheet, FlatList, Keyboard, Modal, Alert, Platform, Pressable } from 'react-native';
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
import { useRouter } from 'expo-router';

import { supabase } from '../services/supabase';
import { useAuth } from '../hooks/useAuth';
import { useHealthData } from '../hooks/useHealthData';
import { useAppTheme } from '../context/ThemeContext';
import { useChatMessages } from '../hooks/chat/useChatMessages';
import { useMediaUpload, uploadToSupabase } from '../hooks/chat/useMediaUpload';
import { useAudioRecorder } from '../hooks/chat/useAudioRecorder';
import { useChatPrefs } from '../hooks/chat/useChatPrefs';
import { useChatFavorites } from '../hooks/chat/useChatFavorites';
import { useAppSettings } from '../hooks/useAppSettings';
import { getSignedUrl, toStoragePath } from '../hooks/chat/useSignedMediaUrl';
import { downloadToSandbox, isLocalUri, normalizeFileUri, persistMedia, resolveLocalMedia } from '../services/mediaCache';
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

interface ChatRoomInnerProps {
  targetId: string;
  targetName?: string | null;
  isTabletMode?: boolean;
  pendingLocation?: { lat: string; lng: string; label: string } | null;
  onBack?: () => void;
}

export default function ChatRoomInner({ targetId, targetName, isTabletMode = false, pendingLocation = null, onBack }: ChatRoomInnerProps) {
  const { colors: palette, isDark } = useAppTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { user } = useAuth()!; // The chat room mounts inside AuthProvider.
  const { refreshPartner } = useHealthData()!; // The chat room mounts inside HealthProvider.

  // ===== 三大领域 Hook（消息 / 媒体 / 录音）=====
  const { messages, loading, messagesRef, saveAndSend, patchMessage, revokeMessage, deleteMessage, ownerKey: messagesOwnerKey } = useChatMessages(targetId, user);
  // 🆔 R1-D2：渲染期 owner 一致性校验。
  //    useChatMessages 暴露的 ownerKey 是「当前数据所属身份」；useOwnerKey() 返回的是
  //    「此刻渲染身份」。两者不一致说明切号瞬间 state 尚未清空 —— 必须遮罩，
  //    绝不能仅依赖 useEffect 的后续清理（首帧仍会闪现旧账号消息）。
  const { ownerKey: currentOwnerKey } = useOwnerKey();
  const isOwnerMismatch = messagesOwnerKey !== currentOwnerKey;
  const { pickAndSendMedia, sendMediaAssets } = useMediaUpload({ targetId, user, saveAndSend, patchMessage, deleteMessage });
  const [mediaPickerVisible, setMediaPickerVisible] = useState(false);
  const [moreMenuVisible, setMoreMenuVisible] = useState(false);
  const [confirmDialog, setConfirmDialog] = useState<{ kind: 'recall' | 'delete'; id: string } | null>(null);
  const [toastText, setToastText] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showChatToast = useCallback((msg: string) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToastText(msg);
    toastTimerRef.current = setTimeout(() => {
      setToastText(null);
      toastTimerRef.current = null;
    }, 1800);
  }, []);
  useEffect(() => () => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
  }, []);
  const { startRecord, stopAndSendRecord, cancelRecord, stopRecordForTranscribe, audioRecorder } = useAudioRecorder({ targetId, user, saveAndSend, patchMessage });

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
  const [playingAudioId, setPlayingAudioId] = useState<string | null>(null);
  const [audioPlayback, setAudioPlayback] = useState<{
    id: string;
    progress: number;
    currentTime: number;
  } | null>(null);
  const [bottomInputInset, setBottomInputInset] = useState(() => (insets.bottom > 0 ? insets.bottom + 70 : 78));

  const globalAudioPlayer = useAudioPlayer(null);
  const flatListRef = useRef<FlatList<LocalChatMessage> | null>(null);
  const chatInputRef = useRef<ChatInputHandle | null>(null);

  useEffect(() => () => {
    try { globalAudioPlayer?.pause(); globalAudioPlayer?.replace(null); } catch {}
  }, [globalAudioPlayer]);

  // ===== 文本发送 / 搭子邀请 =====
  const handleSendText = useCallback(async (text: string) => {
    if (!user || !targetId) return;
    const msgId = Crypto.randomUUID();
    saveAndSend({ id: msgId, type: 'text', text, isMe: true, timestamp: Date.now() });
    try {
      const { error } = await supabase!.from('messages').insert({ id: msgId, user_id: user!.id, receiver_id: targetId, type: 'text', text });
      if (error) throw error;
    } catch (e) {
      console.warn('离线/发送失败，已标记为待重发', (e as { message?: unknown } | null)?.message ?? e);
      patchMessage(msgId, { status: 'failed' });
      return;
    }
    sendPushNotification(targetId, '', text, { type: 'chat', targetId: user!.id });
  }, [user, targetId, saveAndSend, patchMessage]);

  // 📍 位置分享页回传：消费一次性 pendingLocation，发出位置消息并防止重复发送
  const sentLocationKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!pendingLocation || !user?.id || !targetId) return;
    const key = `${targetId}|${pendingLocation.lat}|${pendingLocation.lng}|${pendingLocation.label}`;
    if (sentLocationKeyRef.current === key) return;
    sentLocationKeyRef.current = key;
    const text = `[位置] ${pendingLocation.label} (${pendingLocation.lat}, ${pendingLocation.lng})`;
    void handleSendText(text);
  }, [pendingLocation, user?.id, targetId, handleSendText]);

  // ❗ 点击红色感叹号重发：幂等重发（先查后插，绝不覆盖云端已有消息）
  // 说明：authenticated 角色对 messages 表只有部分列的 UPDATE 权限，
  // 且 PostgreSQL 的 ON CONFLICT DO UPDATE 会校验冲突分支中所有引用列的权限，
  // 因此这里禁止使用 upsert（会因 user_id/receiver_id/subtype 无 UPDATE 权限而报 42501）。
  const handleResendMessage = useCallback(async (msg: LocalChatMessage) => {
    if (!msg || !user || !targetId) return;
    patchMessage(msg.id, { status: 'sending' });
    try {
      // ===== 媒体消息：重发前必须先拿到「有效的远程对象路径」 =====
      // 铁律：messages.media_url / thumbnail_url 只允许存 Storage 相对路径，
      //       绝不允许把 file:// / content:// 等本地 URI 落库（对端永远读不到）。
      const isMediaMsg = msg.type === 'image' || msg.type === 'video'
        || msg.type === 'audio' || msg.subtype === 'SYNC_AUDIO';

      // 只接受「非本地 URI」的已有值作为可复用远程路径
      const reusableRemote = (v: unknown) => (typeof v === 'string' && v && !isLocalUri(v) ? v : null);

      let mediaUrl = reusableRemote(msg.mediaUrl) || reusableRemote(msg.remotePath);
      let thumbnailUrl = reusableRemote(msg.thumbnailUrl) || reusableRemote(msg.remoteThumbPath);

      if (isMediaMsg && !mediaUrl) {
        // 1) 定位本地文件：内存/磁盘沙盒优先，其次消息上记录的本地 URI
        const mediaKind = msg.type === 'video' ? 'video' : (msg.type === 'audio' ? 'audio' : 'image');
        let localPath = null;
        try {
          localPath = await resolveLocalMedia(msg.id, mediaKind);
        } catch {}
        if (!localPath) {
          const candidate = msg.localUri || msg.uri;
          if (isLocalUri(candidate)) localPath = candidate;
        }

        // 2) 本地文件已丢失（系统清理临时目录 / 用户清缓存）→ 明确告知，不伪造成功
        if (!localPath) {
          throw new Error('MEDIA_LOCAL_MISSING');
        }

        // 3) 用与正常发送完全一致的 ArrayBuffer 上传通道补传
        const prefix = msg.type === 'video' ? 'vid' : (msg.type === 'audio' ? 'audio' : 'img');
        const uploaded = await uploadToSupabase(localPath, prefix, user!.id);
        if (!uploaded?.path) {
          throw new Error('MEDIA_UPLOAD_FAILED');
        }
        mediaUrl = uploaded.path;

        // 4) 视频/图片缩略图：本地有则一并补传；失败不影响主媒体可读性
        if (!thumbnailUrl && (msg.type === 'video' || msg.type === 'image')) {
          let localThumb = null;
          try {
            localThumb = await resolveLocalMedia(msg.id, 'thumb');
          } catch {}
          if (!localThumb && isLocalUri(msg.localThumbUri)) localThumb = msg.localThumbUri;
          if (localThumb) {
            const thumbUploaded = await uploadToSupabase(localThumb, 'thumb', user!.id);
            if (thumbUploaded?.path) thumbnailUrl = thumbUploaded.path;
          }
        }
      }

      // 1) 先查云端是否已存在该 UUID（应对「请求已到达但响应丢失」的场景）
      const { data: existing, error: selectErr } = await supabase!
        .from('messages')
        .select('id, user_id, receiver_id, type, text, media_url, thumbnail_url, duration')
        .eq('id', msg.id)
        .maybeSingle();

      if (selectErr) throw selectErr;

      if (existing) {
        // 2) 已存在：严格校验归属与内容，绝不篡改云端已有消息
        const sameOwner = existing.user_id === user!.id && existing.receiver_id === targetId;
        const sameType = (existing.type || 'text') === (msg.type || 'text');
        const sameText = (existing.text || '') === (msg.text || '');
        if (!sameOwner || !sameType || !sameText) {
          throw new Error('云端已存在同 ID 但内容不一致的消息，已中止重发以避免覆盖');
        }
        // 云端已有行：以云端 media_url 为准。若云端存的是本地 URI（历史脏数据），
        // 则用本次补传得到的有效远程路径覆盖本地展示，但绝不写回数据库。
        const cloudMedia = reusableRemote(existing.media_url) || mediaUrl;
        const cloudThumb = reusableRemote(existing.thumbnail_url) || thumbnailUrl;
        // 媒体消息若云端行没有任何可读远程路径，视为「看似成功但不可读」，保持失败态
        if (isMediaMsg && !cloudMedia) {
          throw new Error('MEDIA_REMOTE_INVALID');
        }
        patchMessage(msg.id, {
          status: 'sent',
          mediaUrl: cloudMedia,
          thumbnailUrl: cloudThumb,
          remotePath: cloudMedia,
          remoteThumbPath: cloudThumb,
          resendBlocked: null,
          duration: existing.duration ?? msg.duration,
        });
        return;
      }

      // 3) 不存在：执行纯 INSERT（仅插入，不触发任何 UPDATE 分支）
      const { error: insertErr } = await supabase!.from('messages').insert({
        id: msg.id,
        user_id: user!.id,
        receiver_id: targetId,
        type: msg.type || 'text',
        text: msg.text || '',
        media_url: mediaUrl,
        thumbnail_url: thumbnailUrl,
        subtype: msg.subtype || null,
        duration: msg.duration || 0, // ⚡ 重发必须带上语音时长，否则会显示 0 秒
      });

      if (insertErr) {
        // 4) 唯一键冲突（23505）：说明并发/竞态下已被写入，重新读取并校验，不重复插入
        if (insertErr.code === '23505') {
          const { data: raced, error: raceErr } = await supabase!
            .from('messages')
            .select('id, user_id, receiver_id, type, text, media_url, thumbnail_url, duration')
            .eq('id', msg.id)
            .maybeSingle();
          if (raceErr) throw raceErr;
          if (!raced) throw insertErr;
          const sameOwner = raced.user_id === user!.id && raced.receiver_id === targetId;
          const sameType = (raced.type || 'text') === (msg.type || 'text');
          const sameText = (raced.text || '') === (msg.text || '');
          if (!sameOwner || !sameType || !sameText) {
            throw new Error('并发写入的消息内容不一致，已中止重发以避免覆盖');
          }
          const racedMedia = reusableRemote(raced.media_url) || mediaUrl;
          const racedThumb = reusableRemote(raced.thumbnail_url) || thumbnailUrl;
          if (isMediaMsg && !racedMedia) {
            throw new Error('MEDIA_REMOTE_INVALID');
          }
          patchMessage(msg.id, {
            status: 'sent',
            mediaUrl: racedMedia,
            thumbnailUrl: racedThumb,
            remotePath: racedMedia,
            remoteThumbPath: racedThumb,
            resendBlocked: null,
            duration: raced.duration ?? msg.duration,
          });
          return;
        }
        throw insertErr;
      }

      // 5) 仅在确认持久化成功后标记为已发送
      patchMessage(msg.id, {
        status: 'sent',
        mediaUrl,
        thumbnailUrl,
        remotePath: mediaUrl,
        remoteThumbPath: thumbnailUrl,
        resendBlocked: null,
        duration: msg.duration,
      });
      if (msg.type === 'text' && msg.text) {
        sendPushNotification(targetId, '', msg.text, { type: 'chat', targetId: user!.id });
      }
    } catch (e) {
      const code = (e as { message?: unknown } | null)?.message || '';
      console.warn('重发依然失败，保持失败状态', code);
      // 本地媒体文件已被系统清理：明确告知无法重发，引导重新选择/录制
      if (code === 'MEDIA_LOCAL_MISSING') {
        patchMessage(msg.id, {
          status: 'failed',
          resendBlocked: 'local_missing',
        });
        Alert.alert(
          '无法重发',
          '原始媒体文件已从本机清理，无法再次上传。请重新选择或重新录制后发送。',
        );
        return;
      }
      if (code === 'MEDIA_UPLOAD_FAILED') {
        patchMessage(msg.id, { status: 'failed', resendBlocked: null });
        Alert.alert('重发失败', '媒体上传未成功，请检查网络后重试。');
        return;
      }
      if (code === 'MEDIA_REMOTE_INVALID') {
        patchMessage(msg.id, { status: 'failed', resendBlocked: 'remote_invalid' });
        Alert.alert('无法重发', '云端媒体对象不可用，请重新选择或重新录制后发送。');
        return;
      }
      patchMessage(msg.id, { status: 'failed' });
    }
  }, [user, targetId, patchMessage]);

  const handleAcceptPartner = async (msg: LocalChatMessage) => {
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    // 🔒 授权关系只能由服务端 RPC 建立（partner_authorizations 表对客户端只读）。
    //    T6/A02：卡片消息 id 即授权记录 id（bind_partner 用 request_partner 返回值作为卡片 id），
    //    因此这里直接把 msg.id 作为 auth_id 传入，卡片与授权事实一一对应。
    const { error: bindError } = await supabase!.rpc('accept_partner_invite', {
      auth_id: msg.id,
    });
    if (bindError) {
      console.error('绑定健康搭子失败:', bindError);
      Alert.alert('绑定失败', '请检查网络后重试');
      return;
    }

    // T6/A08：accept 对「过期邀请」不抛错而是把状态落库为 expired 并返回。
    //   这里回查授权状态，区分「成功」与「已过期」，避免把过期当成绑定成功。
    const { data: authRow } = await supabase!
      .from('partner_authorizations')
      .select('status')
      .eq('id', msg.id)
      .single();
    if (authRow?.status !== 'accepted') {
      Alert.alert('邀请已失效', '该邀请已过期或被取消，请让对方重新发起邀请。');
      return;
    }

    // T6.1/FIX-01：卡片 subtype 已由 accept_partner_invite 在同一事务内改为
    //   SYNC_PARTNER_ACCEPTED，客户端不再写任何 SYNC_PARTNER_* 字段。
    //   这里只补一条普通系统提示消息（subtype 为 NULL，属正常业务写入）。
    await supabase!.from('messages').insert({ id: Crypto.randomUUID(), user_id: user!.id, receiver_id: targetId, type: 'system', text: '我已同意你的健康搭子邀请，互相监督吧！' });
    sendPushNotification(targetId, '', '已同意成为你的健康搭子！', { type: 'chat', targetId: user!.id });
    await refreshPartner(targetId);
  };

  const handleRejectPartner = async (msg: LocalChatMessage) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    // 🔒 拒绝走服务端 RPC（状态机在服务端）。
    //    T6.1/FIX-01：卡片 subtype 由 reject_partner_invite 在同一事务内改为
    //    SYNC_PARTNER_REJECTED。旧实现在 RPC 返回后由客户端再 UPDATE messages，
    //    会被迁移 21 的列权限/触发器拒绝（客户端不能改 subtype），
    //    导致卡片永远停在「待处理」。现在客户端不再直写。
    const { error: rejectError } = await supabase!.rpc('reject_partner_invite', {
      auth_id: msg.id,
    });
    if (rejectError) {
      console.error('拒绝搭子邀请失败:', rejectError);
      Alert.alert('操作失败', '请检查网络后重试');
      return;
    }
  };

  const handleNudge = useCallback(() => {
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    handleSendText('向对方发送了震动提醒');
  }, [handleSendText]);

  // ===== 语音播放 =====
  const handleToggleAudio = useCallback(async (id: string, url: string, options: { isLocal?: boolean } = {}) => {
    if (playingAudioId === id) {
      globalAudioPlayer.pause();
      setPlayingAudioId(null);
      setAudioPlayback(null);
      return;
    }
    if (!url) return;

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

    wasCinemaPlayingRef.current = cinemaPlayer ? cinemaPlayer.playing : false;
    setPlayingAudioId(id);
    setAudioPlayback({ id, progress: 0, currentTime: 0 });
    try {
      globalAudioPlayer.replace(playUri);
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
  }, [globalAudioPlayer, playingAudioId, cinemaPlayer, appSettings.earpieceMode]);

  useEffect(() => {
    if (!globalAudioPlayer || !playingAudioId) return undefined;
    let ticks = 0;
    let playStarted = false;
    const interval = setInterval(() => {
      ticks++;
      const cur = globalAudioPlayer.currentTime || 0;
      const dur = globalAudioPlayer.duration || 0;
      if (cur > 0.02 && dur > 0) {
        playStarted = true;
        const progress = Math.max(0, Math.min(1, cur / dur));
        setAudioPlayback({ id: playingAudioId, progress, currentTime: cur });
      }
      if (playStarted && (!globalAudioPlayer.playing || (dur > 0 && cur >= dur - 0.12))) {
        globalAudioPlayer.pause();
        setPlayingAudioId(null);
        setAudioPlayback(null);
        if (wasCinemaPlayingRef.current && cinemaPlayer && !cinemaPlayer.playing) cinemaPlayer.play();
      }
      if (!playStarted && ticks > 58) {
        setPlayingAudioId(null);
        setAudioPlayback(null);
        globalAudioPlayer.pause();
      }
    }, 60);
    return () => clearInterval(interval);
  }, [globalAudioPlayer, playingAudioId, cinemaPlayer, appSettings.earpieceMode]);

  const handleAudioFinish = useCallback(() => {
    setPlayingAudioId(null);
    setAudioPlayback(null);
  }, []);
  const dismissAllPanels = () => { Keyboard.dismiss(); chatInputRef.current?.closePanels(); };

  // ===== 长按菜单 / 全屏预览 =====
  const handleOpenMedia = useCallback((tappedItem: LocalChatMessage) => {
    Keyboard.dismiss();
    const mediaMessages = messagesRef.current.filter((m) => m.type === 'image' || m.type === 'video').reverse();
    const index = mediaMessages.findIndex((m) => m.id === tappedItem.id);
    if (index !== -1) setPreviewState({ visible: true, index, mediaList: mediaMessages });
  }, [messagesRef]);

  const handleLongPressMessage = useCallback((msg: ChatActionMessage) => { Keyboard.dismiss(); setActionMessage(msg); }, []);

  const handleCopy = async (text: string | null | undefined) => {
    await Clipboard.setStringAsync(text!);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setActionMessage(null);
    showChatToast('已复制');
  };

  const handleSaveToAlbum = async (rawValue: string | null | undefined) => {
    try {
      if (!rawValue) return;
      const { status } = await requestPermissionsAsync();
      if (status !== 'granted') {
        Alert.alert('无法保存', '请在系统设置中允许访问相册。');
        return;
      }

      const storagePath = toStoragePath(rawValue);
      const url = storagePath ? await getSignedUrl(storagePath) : null;
      if (!url) {
        Alert.alert('保存失败', '媒体地址无效或已失效，请稍后重试。');
        return;
      }

      let localUri = url;
      let tempFile = null;
      if (url.startsWith('http')) {
        const pathOnly = url.split('?')[0]!.split('#')[0]!;
        const rawExt = pathOnly.split('/').pop()?.split('.').pop()?.toLowerCase() || '';
        const ext = /^[a-z0-9]{2,5}$/.test(rawExt) ? rawExt : 'jpg';
        const target = new File(Paths.cache, `save_${Date.now()}.${ext}`);
        tempFile = await File.downloadFileAsync(url, target, { idempotent: true });
        localUri = tempFile.uri;
      }

      await Asset.create(localUri);
      if (tempFile) { try { tempFile.delete(); } catch {} }

      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      Alert.alert('已保存', '媒体已保存到系统相册。');
    } catch (e) {
      console.warn('保存到相册失败:', e);
      Alert.alert('保存失败', '媒体保存失败，请稍后重试。');
    } finally {
      setActionMessage(null);
    }
  };

  const handleFavorite = useCallback(() => {
    const msg = actionMessage;
    if (!msg) { setActionMessage(null); return; }
    const added = favorites.addFavorite(msg, { peerId: targetId, peerName: targetName || '' });
    if (added) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      showChatToast('已收藏');
    } else {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
      showChatToast('已在收藏中');
    }
    setActionMessage(null);
  }, [actionMessage, favorites, targetId, targetName, showChatToast]);
  const handleDelete = useCallback((id: string) => {
    setActionMessage(null);
    setConfirmDialog({ kind: 'delete', id });
  }, []);
  const handleRecallMsg = useCallback((id: string) => {
    setActionMessage(null);
    setConfirmDialog({ kind: 'recall', id });
  }, []);
  const handleConfirmDialogAction = useCallback(async () => {
    const current = confirmDialog;
    setConfirmDialog(null);
    if (!current) return;
    if (current.kind === 'recall') {
      await revokeMessage(current.id);
    } else {
      await deleteMessage(current.id);
    }
  }, [confirmDialog, revokeMessage, deleteMessage]);

  const [callState, setCallState] = useState<{ visible: boolean; kind: CallKind }>({
    visible: false,
    kind: 'audio',
  });

  const handleStartCall = useCallback((type: 'audio' | 'video') => {
    Keyboard.dismiss();
    setCallState({ visible: true, kind: type });
  }, []);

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
      saveAndSend({
        id: msgId,
        type: 'audio',
        mediaUrl: localUri || tempUri,
        localUri: localUri || tempUri,
        duration: Math.max(1, durationSec),
        isMe: true,
        timestamp: Date.now(),
      });
      const audioResult = await uploadToSupabase(tempUri, 'audio', user.id);
      if (!audioResult?.path) {
        patchMessage(msgId, { status: 'failed' });
        return;
      }
      const { error: insertError } = await supabase!.from('messages').insert({
        id: msgId,
        user_id: user.id,
        receiver_id: targetId,
        type: 'audio',
        media_url: audioResult.path,
        duration: Math.max(1, durationSec),
      });
      if (insertError) {
        patchMessage(msgId, { status: 'failed' });
        return;
      }
      const sandboxUri = localUri || (await resolveLocalMedia(msgId, 'audio'));
      patchMessage(msgId, {
        remotePath: audioResult.path,
        localUri: sandboxUri || localUri || tempUri,
      });
      sendPushNotification(targetId, '', '[语音消息]', {
        type: 'chat',
        targetId: user.id,
      });
    },
    [user, targetId, saveAndSend, patchMessage],
  );

  const chatTheme = isDark ? chatColors.dark : chatColors.light;
  const effectiveBg =
    chatBackgroundColor === palette.background ? chatTheme.pageBg : chatBackgroundColor;
  const headerTopOffset = isTabletMode ? Math.max(insets.top + 54, 68) : insets.top + 8;

  return (
    <View style={[styles.container, { backgroundColor: effectiveBg }]}>
      {customPhotoBg ? (
        <>
          <Image source={{ uri: customPhotoBg.uri }} contentFit="cover" style={StyleSheet.absoluteFill} />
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
            ref={flatListRef} data={messages} keyExtractor={(item) => item.id}
            renderItem={({ item, index }) => {
              const itemTime = getMsgTime(item);
              const prevMsg = messages[index + 1];
              const prevTime = getMsgTime(prevMsg);

              const shouldShowTime = !prevMsg || (itemTime > 0 && prevTime > 0 && Math.abs(itemTime - prevTime) >= 15 * 60 * 1000);
              const timeText = shouldShowTime && itemTime > 0 ? formatWeChatTime(itemTime) : '';
              const isItemPlaying = playingAudioId === item.id;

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
                    item={item} palette={palette} onPreviewMedia={handleOpenMedia}
                    isPlaying={isItemPlaying}
                    audioProgress={isItemPlaying && audioPlayback?.id === item.id ? audioPlayback.progress : 0}
                    audioCurrentTime={isItemPlaying && audioPlayback?.id === item.id ? audioPlayback.currentTime : 0}
                    onToggleAudio={handleToggleAudio} onAudioFinish={handleAudioFinish}
                    onLongPressMessage={handleLongPressMessage} onJoinCinema={(roomId) => router.push({ pathname: '/cinema', params: { roomId } })}
                    onAcceptPartner={handleAcceptPartner} onRejectPartner={handleRejectPartner}
                    onResendMessage={handleResendMessage}
                    onRedialCall={handleStartCall}
                  />
                </View>
              );
            }}
            inverted
            contentContainerStyle={[
              styles.listContent,
              { paddingTop: bottomInputInset, paddingBottom: headerTopOffset + 64 },
            ]}
            showsVerticalScrollIndicator={false}
            keyboardDismissMode="on-drag"
            onScrollBeginDrag={dismissAllPanels} onTouchStart={dismissAllPanels} keyboardShouldPersistTaps="handled"
            initialNumToRender={15} maxToRenderPerBatch={10} windowSize={3}
            removeClippedSubviews={false}
            updateCellsBatchingPeriod={50}
          />
          <ChatInputBar
            ref={chatInputRef} palette={palette} isChatLoaded={true} onSendText={handleSendText}
            onStartRecord={() => { setPlayingAudioId(null); setAudioPlayback(null); startRecord(); }} onStopRecord={stopAndSendRecord} onCancelRecord={cancelRecord}
            onStopRecordForTranscribe={stopRecordForTranscribe}
            onSendRecordedAudio={handleSendRecordedAudio}
            onPickMedia={() => {
              Keyboard.dismiss();
              setMediaPickerVisible(true);
            }} onNudge={handleNudge} audioRecorder={audioRecorder}
            onStartCall={handleStartCall}
            onBottomInsetChange={setBottomInputInset}
          />
        </View>
      </SkeletonCrossfade>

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
            <GlassSurface dark={isDark} radius={22} style={styles.headerCircleBtn}>
              <SemanticIcon name="chevronBack" size={20} color={chatTheme.primaryText} />
            </GlassSurface>
          </SpringGlassPressable>
        ) : (
          <View style={styles.headerSpacer} pointerEvents="none" />
        )}

        <SpringGlassPressable
          scaleTo={0.94}
          onPress={openChatSettings}
          accessibilityLabel={`${targetName || '好友'}，查看聊天设置`}
        >
          <GlassSurface dark={isDark} radius={22} style={styles.headerTitlePill}>
            <Text numberOfLines={1} style={[styles.headerTitle, { color: chatTheme.primaryText }]}>
              {targetName || '好友'}
            </Text>
          </GlassSurface>
        </SpringGlassPressable>

        <SpringGlassPressable
          onPress={() => {
            Keyboard.dismiss();
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
            setMoreMenuVisible((v) => !v);
          }}
          accessibilityLabel="更多菜单"
          accessibilityHint="打开单聊更多菜单"
        >
          <GlassSurface dark={isDark} radius={22} style={styles.headerCircleBtn}>
            <SemanticIcon name="ellipsis" size={20} color={chatTheme.primaryText} />
          </GlassSurface>
        </SpringGlassPressable>
      </View>

      {/* Figma `308:1283` 单聊右上角更多菜单浮层 */}
      <Modal
        visible={moreMenuVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setMoreMenuVisible(false)}
      >
        <Pressable style={StyleSheet.absoluteFill} onPress={() => setMoreMenuVisible(false)}>
          <View style={[styles.moreMenuAnchor, { top: headerTopOffset + 52 }]}>
            <GlassSurface dark={isDark} radius={20} style={styles.moreMenuCard}>
              {[
                {
                  label: '联系人详情',
                  onPress: () => {
                    setMoreMenuVisible(false);
                    router.push({
                      pathname: '/contact_profile',
                      params: { id: targetId, nickname: targetName || '' },
                    });
                  },
                },
                {
                  label: '聊天设置',
                  onPress: () => {
                    setMoreMenuVisible(false);
                    openChatSettings();
                  },
                },
                {
                  label: '搜索聊天记录',
                  onPress: () => {
                    setMoreMenuVisible(false);
                    router.push({
                      pathname: '/chat/chat_search',
                      params: { targetId, targetName: targetName || '' },
                    });
                  },
                },
                {
                  label: '拍一拍对方',
                  onPress: () => {
                    setMoreMenuVisible(false);
                    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
                    void handleSendText(`[拍一拍] 你 拍了拍 ${targetName || '好友'}`);
                  },
                },
                {
                  label: '消息收藏',
                  onPress: () => {
                    setMoreMenuVisible(false);
                    router.push('/chat/favorites');
                  },
                },
              ].map((entry, idx, arr) => (
                <Pressable
                  key={entry.label}
                  onPress={() => {
                    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                    entry.onPress();
                  }}
                  style={({ pressed }) => [
                    styles.moreMenuRow,
                    idx < arr.length - 1 && {
                      borderBottomWidth: StyleSheet.hairlineWidth,
                      borderBottomColor: chatTheme.divider,
                    },
                    pressed && Platform.OS === 'ios' && { opacity: 0.65 },
                  ]}
                >
                  <Text style={[styles.moreMenuLabel, { color: chatTheme.primaryText }]}>
                    {entry.label}
                  </Text>
                </Pressable>
              ))}
            </GlassSurface>
          </View>
        </Pressable>
      </Modal>

      {/* Figma `304:1203` / `304:1259` 复制成功 / 收藏成功 胶囊轻提示 */}
      {toastText ? (
        <View pointerEvents="none" style={[styles.toastHost, { top: headerTopOffset + 60 }]}>
          <GlassSurface dark={isDark} radius={22} style={styles.toastPill}>
            <Ionicons name="checkmark" size={16} color={chatTheme.accent} />
            <Text style={[styles.toastText, { color: chatTheme.primaryText }]}>{toastText}</Text>
          </GlassSurface>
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

      <Modal visible={previewState.visible} transparent={true} animationType="none" onRequestClose={() => setPreviewState((p) => ({ ...p, visible: false }))}>
        {previewState.visible && (
          <InteractiveMediaViewer
            mediaList={previewState.mediaList}
            initialIndex={previewState.index}
            onClose={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); setPreviewState((p) => ({ ...p, visible: false })); }}
          />
        )}
      </Modal>
      <ChatContextMenu actionMessage={actionMessage} onClose={() => setActionMessage(null)} onCopy={handleCopy} onSave={handleSaveToAlbum} onFavorite={handleFavorite} onDelete={handleDelete} onRecall={handleRecallMsg} />
      <ChatCallOverlay
        visible={callState.visible}
        initialKind={callState.kind}
        peerName={targetName || '好友'}
        onHangup={({ kind, durationSec, outcome }) => {
          setCallState((prev) => ({ ...prev, visible: false }));
          const label = kind === 'video' ? '视频通话' : '语音通话';
          const text =
            outcome === 'completed' && durationSec > 0
              ? `${label} ${formatDuration(durationSec)}`
              : outcome === 'missed'
                ? kind === 'video'
                  ? '未接视频来电'
                  : '未接语音来电'
                : outcome === 'declined'
                  ? `已拒绝${label}`
                  : `${label}已取消`;
          saveAndSend({
            id: Crypto.randomUUID(),
            type: 'action',
            text,
            isMe: outcome !== 'missed',
            timestamp: Date.now(),
          });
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
  chatArea: { flex: 1, position: 'relative' }, listContent: { paddingHorizontal: 16 },
  loadingContainer: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  timeDividerContainer: { alignItems: 'center', justifyContent: 'center', marginVertical: 10, width: '100%' },
  timeDividerText: { fontSize: 12, textAlign: 'center', fontWeight: '500' },
  moreMenuAnchor: {
    position: 'absolute',
    right: 16,
    width: 196,
    zIndex: 100,
  },
  moreMenuCard: {
    paddingHorizontal: 16,
    paddingVertical: 4,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.2,
    shadowRadius: 24,
    elevation: 12,
  },
  moreMenuRow: {
    height: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  moreMenuLabel: { fontSize: 16, fontWeight: '500' },
  toastHost: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
    zIndex: 90,
  },
  toastPill: {
    height: 40,
    paddingHorizontal: 18,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.14,
    shadowRadius: 16,
    elevation: 6,
  },
  toastText: { fontSize: 14, fontWeight: '500' },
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