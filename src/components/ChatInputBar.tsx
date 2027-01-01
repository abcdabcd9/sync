// --- START OF FILE src/components/ChatInputBar.tsx ---
import type { ComponentRef } from 'react';
import type { AudioRecorder } from 'expo-audio';
import type { ThemeColors } from '../types/settings';
import type { ChatReplyQuote } from '../types/chat';
import React, { useState, useRef, useEffect, useCallback, forwardRef, useImperativeHandle } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, Animated, Easing, Keyboard, Platform,
  StyleSheet, ScrollView, AppState, Pressable, PanResponder,
  Alert, useWindowDimensions, type GestureResponderEvent, type PanResponderGestureState,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useAudioRecorderState } from 'expo-audio';
import { File } from 'expo-file-system';
import Svg, { Circle, Path } from 'react-native-svg';
import { useAppTheme } from '../context/ThemeContext';
import { haptic } from '../constants/haptics';
import { api } from '../../convex/_generated/api';
import { convexClient } from '../services/convex';
import { uploadLocalUriToConvex } from '../services/convexMedia';
import GlassSurface from './ui/GlassSurface';
import SemanticIcon from './ui/SemanticIcon';
import SpringGlassPressable from './ui/SpringGlassPressable';
import { chatColors } from './chat/chatDesign';
import { buildContextFadeSegments } from './chat/chatMessageHelpers';

// 🔒 语音转写由受鉴权的 Convex Action 代理 Groq Whisper：
//    客户端不持有任何 API Key，服务端负责鉴权与每日配额控制。
/** 从本地 URI 推断 MIME 类型 */
const inferAudioMime = (uri: string) => {
  const clean = String(uri || '').split('?')[0]!.split('#')[0]!;
  const ext = clean.includes('.') ? clean.split('.').pop()!.toLowerCase() : 'm4a';
  if (ext === 'aac') return 'audio/aac';
  if (ext === 'wav') return 'audio/wav';
  if (ext === 'mp3') return 'audio/mpeg';
  return 'audio/mp4';
};

/** 服务端稳定错误码 → 用户可读文案 */
const TRANSCRIBE_ERROR_TEXT: Partial<Record<string, string>> = {
  UNAUTHORIZED: '登录状态已失效，请重新登录后再试。',
  SERVER_CONFIG: '语音识别服务暂未配置密钥，请联系管理员。',
  NOT_CONFIGURED: '语音识别服务暂未配置，请联系管理员。',
  INVALID_INPUT: '录音内容不合法，请重新录制。',
  PAYLOAD_TOO_LARGE: '录音文件过大，请缩短录音时长。',
  UNSUPPORTED_FORMAT: '不支持的音频格式，请重新录制。',
  QUOTA_EXCEEDED: '今日识别次数已达上限，请明天再试。',
  QUOTA_UNAVAILABLE: '识别服务暂时不可用，请稍后再试。',
  TIMEOUT: '识别超时，请重试。',
  UPSTREAM_TIMEOUT: '识别超时，请重试。',
  UPSTREAM_ERROR: '识别失败，请重试。',
  INTERNAL_ERROR: '服务内部错误，请稍后再试。',
};

type TranscribeOutcome =
  | { ok: true; text: string }
  | { ok: false; message: string };

const transcribeAudioToText = async (audioUri: string): Promise<TranscribeOutcome> => {
  try {
    if (!audioUri) return { ok: false, message: '未获取到录音文件' };
    if (!convexClient) return { ok: false, message: '转写服务未连接' };
    if (!convexClient.connectionState().isWebSocketConnected) {
      return { ok: false, message: '当前离线，无法转文字，录音仍保留' };
    }

    let safeUri = String(audioUri).trim();
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(safeUri)) {
      safeUri = 'file://' + safeUri;
    }

    const audioFile = new File(safeUri);
    if (!audioFile.exists) {
      return { ok: false, message: '录音文件不存在' };
    }

    const uploaded = await uploadLocalUriToConvex(safeUri, 'chat', inferAudioMime(safeUri));
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    const data = await Promise.race([
      convexClient.action(api.transcribe.transcribeAudio, {
        storageId: uploaded.storageId,
        language: 'zh',
      }),
      new Promise<never>((_, reject) => {
        timeoutId = setTimeout(() => reject({ data: { code: 'UPSTREAM_TIMEOUT' } }), 28_000);
      }),
    ]).finally(() => {
      if (timeoutId) clearTimeout(timeoutId);
    });

    const text = data && typeof data.text === 'string' ? data.text.trim() : '';
    if (!text) {
      return { ok: false, message: '未识别出文字，录音仍保留' };
    }
    return { ok: true, text };
  } catch (error) {
    const code = (error as { data?: { code?: string } } | null)?.data?.code ?? '';
    console.warn('语音识别异常:', code || (error as { message?: unknown } | null)?.message || error);
    return { ok: false, message: TRANSCRIBE_ERROR_TEXT[code] || '识别失败，录音仍保留' };
  }
};

const PANEL_HEIGHT = 268;
const DRAFT_STORAGE_PREFIX = '@sync_chat_draft_v1_';
const memoryDraftCache = new Map<string, string>();

function buildDraftStorageKey(sessionKey: string | undefined): string | null {
  if (!sessionKey) return null;
  // sessionKey 形如 `${userId}::${authEpoch}::${targetId}`；持久化草稿按 userId + targetId 隔离，同账号长后台重启仍可恢复
  const parts = sessionKey.split('::');
  const userId = parts[0]?.trim();
  const targetId = parts[parts.length - 1]?.trim();
  if (!userId || !targetId) return null;
  return `${DRAFT_STORAGE_PREFIX}${userId}_${targetId}`;
}
const TRIGGER_DY_THRESHOLD = -42;

/** Figma `271:541` (`Lucide / smile`, 21×21) 原稿微笑轮廓图标 */
const LucideSmileIcon = ({ size = 21, color }: { size?: number; color: string }) => (
  <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
    <Circle cx={12} cy={12} r={9.5} stroke={color} strokeWidth={1.75} />
    <Path
      d="M8.2 14.3s1.4 2 3.8 2 3.8-2 3.8-2"
      stroke={color}
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <Circle cx={9} cy={9.6} r={1.05} fill={color} />
    <Circle cx={15} cy={9.6} r={1.05} fill={color} />
  </Svg>
);

type VoiceStage = 'idle' | 'recording' | 'cancelling' | 'toText' | 'transcribing' | 'failed';
type InputPanel = 'none' | 'emoji' | 'action';

const isActiveVoiceStage = (stage: VoiceStage): boolean =>
  stage === 'recording' || stage === 'cancelling' || stage === 'toText';

interface VoiceGestureBridge {
  canStart: () => boolean;
  canMove: () => boolean;
  onGrant: (evt: GestureResponderEvent) => void;
  onMove: (evt: GestureResponderEvent, gestureState: PanResponderGestureState) => void;
  onRelease: () => void;
  onTerminate: () => void;
}

function updateVoiceGestureBridge(bridge: VoiceGestureBridge, next: VoiceGestureBridge) {
  bridge.canStart = next.canStart;
  bridge.canMove = next.canMove;
  bridge.onGrant = next.onGrant;
  bridge.onMove = next.onMove;
  bridge.onRelease = next.onRelease;
  bridge.onTerminate = next.onTerminate;
}

function createVoicePanResponder(bridge: VoiceGestureBridge) {
  return PanResponder.create({
    onStartShouldSetPanResponder: () => bridge.canStart(),
    onStartShouldSetPanResponderCapture: () => bridge.canStart(),
    onMoveShouldSetPanResponder: () => bridge.canMove(),
    onMoveShouldSetPanResponderCapture: () => bridge.canMove(),
    onPanResponderTerminationRequest: () => false,
    onShouldBlockNativeResponder: () => true,
    onPanResponderGrant: (evt) => bridge.onGrant(evt),
    onPanResponderMove: (evt, gestureState) => bridge.onMove(evt, gestureState),
    onPanResponderRelease: () => bridge.onRelease(),
    onPanResponderTerminate: () => bridge.onTerminate(),
  });
}

// Figma `287:645` / `287:701` 底部胶囊内 27 根竖条波形基线高度比例
const WAVE_BASE_PATTERN = [
  0.25, 0.42, 0.3, 0.65, 0.45, 0.85, 0.55, 0.35, 0.72, 0.4,
  0.95, 0.62, 0.32, 0.78, 0.5, 0.88, 0.44, 0.68, 0.36, 0.82,
  0.52, 0.34, 0.74, 0.48, 0.6, 0.35, 0.26,
] as const;

interface InlineWaveBarProps {
  baseScale: number;
  isActive: boolean;
  micVolume: number;
  barColor: string;
}

const InlineWaveBar = ({ baseScale, isActive, micVolume, barColor }: InlineWaveBarProps) => {
  const [anim] = useState(() => new Animated.Value(baseScale * 0.55));

  useEffect(() => {
    if (isActive) {
      const normalized = Math.max(0, Math.min(1, (micVolume + 55) / 45));
      const jitter = normalized > 0.12 ? 0.45 + normalized * (0.45 + Math.random() * 0.35) : 0.35;
      const target = Math.max(0.18, Math.min(1, baseScale * jitter));
      Animated.timing(anim, { toValue: target, duration: 95, useNativeDriver: true }).start();
    } else {
      Animated.timing(anim, { toValue: baseScale * 0.45, duration: 120, useNativeDriver: true }).start();
    }
  }, [isActive, micVolume, baseScale, anim]);

  return (
    <Animated.View
      style={[styles.inlineWaveBar, { backgroundColor: barColor, transform: [{ scaleY: anim }] }]}
    />
  );
};

const InlineVoiceWaveform = ({
  audioRecorder,
  barColor,
}: {
  audioRecorder: AudioRecorder;
  barColor: string;
}) => {
  const recorderState = useAudioRecorderState(audioRecorder, 100);
  const micVolume = recorderState?.metering ?? -160;
  const isHardwareRecording = recorderState?.isRecording ?? false;

  return (
    <View style={styles.inlineWaveWrap}>
      {WAVE_BASE_PATTERN.map((base, idx) => (
        <InlineWaveBar
          key={idx}
          baseScale={base}
          isActive={isHardwareRecording}
          micVolume={micVolume}
          barColor={barColor}
        />
      ))}
    </View>
  );
};

function formatTimerClock(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

// Figma `286:619`（常用表情，4 行 × 8 列共 32 枚）
const SYSTEM_EMOJIS = [
  '😀', '😃', '😄', '😁', '😆', '😅', '😂', '🙂',
  '🙃', '😉', '😊', '🥰', '😍', '😘', '😋', '😎',
  '🤔', '😴', '😭', '🥺', '😤', '😳', '👍', '👏',
  '❤️', '💕', '🎉', '✨', '🍿', '🎬', '☀️', '🌙',
] as const;

const ACTION_POPOVER_ITEMS = [
  { id: 'photo', label: '照片与视频' },
  { id: 'audioCall', label: '语音通话' },
  { id: 'videoCall', label: '视频通话' },
  { id: 'location', label: '发送位置' },
] as const;

export interface ChatInputHandle {
  closePanels: () => void;
  focusInput: () => void;
}

interface ChatInputBarProps {
  sessionKey?: string;
  palette: ThemeColors;
  isChatLoaded: boolean;
  enterToSend?: boolean;
  replyTarget?: ChatReplyQuote | null;
  onCancelReply?: () => void;
  onSendText: (text: string) => void;
  onStartRecord: () => Promise<boolean> | boolean | void;
  onStopRecord: () => void | Promise<void>;
  onCancelRecord: () => void | Promise<void>;
  onStopRecordForTranscribe?: () => Promise<string | null>;
  onSendRecordedAudio?: (audioUri: string, durationSec: number) => void | Promise<void>;
  onMaxRecordReached?: () => void;
  onPickMedia: () => void | Promise<void>;
  onNudge?: () => void;
  onStartCall?: (kind: 'audio' | 'video') => void;
  onPickLocation?: () => void;
  audioRecorder: AudioRecorder;
  onPanelVisibilityChange?: (visible: boolean) => void;
  onBottomInsetChange?: (height: number) => void;
}

type GestureZone = { left: number; right: number; bottom: number };

/**
 * 聊天底部输入栏（严格还原 Figma `07 · 聊天与联系人` P3.1 / P3.2）：
 * - `287:645` 语音录制：底部胶囊内实时蓝色声波 + 计时，上方居中灰提示 + 水平并排 Liquid Glass「取消」「转文字」胶囊；
 * - `287:701` 滑动取消：底部胶囊内声波变红 + 计时，上方居中红提示「松开手指，取消发送」；
 * - `292:912` 语音识别中：上方灰提示「识别完成后可编辑，不会自动发送」，底部胶囊居中「正在转为文字…」；
 * - `292:787` 识别结果：自动写入文字输入框并聚焦键盘供编辑，绝不自动发送；
 * - `292:994` 识别失败：保留原录音，上方提示「识别失败，录音仍保留」+「取消 / 发送原语音」，底部胶囊显示「重试识别」。
 */
const ChatInputBar = forwardRef<ChatInputHandle, ChatInputBarProps>(({
  sessionKey,
  isChatLoaded,
  enterToSend = false,
  replyTarget,
  onCancelReply,
  onSendText,
  onStartRecord,
  onStopRecord,
  onCancelRecord,
  onStopRecordForTranscribe,
  onSendRecordedAudio,
  onMaxRecordReached,
  onPickMedia,
  onStartCall,
  onPickLocation,
  audioRecorder,
  onPanelVisibilityChange,
  onBottomInsetChange,
}, ref) => {
  const insets = useSafeAreaInsets();
  const { isDark } = useAppTheme();
  const chatTheme = isDark ? chatColors.dark : chatColors.light;
  const { width: winWidth } = useWindowDimensions();
  const restingPadding = insets.bottom > 0 ? insets.bottom + 8 : 16;
  const activePadding = 12;

  const textInputRef = useRef<ComponentRef<typeof TextInput> | null>(null);
  const draftKey = buildDraftStorageKey(sessionKey);
  const [inputText, setInputText] = useState(() => (draftKey ? memoryDraftCache.get(draftKey) ?? '' : ''));
  const inputTextRef = useRef(inputText);
  useEffect(() => {
    inputTextRef.current = inputText;
  }, [inputText]);
  const draftSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draftKeyRef = useRef<string | null>(draftKey);
  const hydratedDraftKeyRef = useRef<string | null>(
    draftKey && memoryDraftCache.has(draftKey) ? draftKey : null,
  );
  const pendingDraftFlushRef = useRef<{ key: string; text: string } | null>(null);

  const flushDraftNow = useCallback((key: string, text: string) => {
    if (!key) return;
    if (text.length > 0) {
      memoryDraftCache.set(key, text);
      void AsyncStorage.setItem(key, text).catch(() => {});
    } else {
      memoryDraftCache.delete(key);
      void AsyncStorage.removeItem(key).catch(() => {});
    }
  }, []);

  // 首帧挂载或切换会话时从本地持久化恢复未发完的草稿（防止水合前误删与跨会话泄漏）
  useEffect(() => {
    const prevKey = draftKeyRef.current;
    if (prevKey && prevKey !== draftKey) {
      // 切会话前立刻把旧会话草稿同步落盘，杜绝旧文本写入新会话键
      if (draftSaveTimerRef.current) {
        clearTimeout(draftSaveTimerRef.current);
        draftSaveTimerRef.current = null;
      }
      if (hydratedDraftKeyRef.current === prevKey) {
        flushDraftNow(prevKey, inputTextRef.current);
      }
      pendingDraftFlushRef.current = null;
    }
    draftKeyRef.current = draftKey;
    if (!draftKey) {
      hydratedDraftKeyRef.current = null;
      return;
    }
    const inMem = memoryDraftCache.get(draftKey);
    if (typeof inMem === 'string') {
      hydratedDraftKeyRef.current = draftKey;
      queueMicrotask(() => {
        if (draftKeyRef.current === draftKey) setInputText(inMem);
      });
      return;
    }
    hydratedDraftKeyRef.current = null;
    let cancelled = false;
    void AsyncStorage.getItem(draftKey)
      .then((saved) => {
        if (cancelled || draftKeyRef.current !== draftKey) return;
        hydratedDraftKeyRef.current = draftKey;
        if (saved && saved.length > 0) {
          memoryDraftCache.set(draftKey, saved);
          setInputText((cur) => (cur.length > 0 ? cur : saved));
        }
      })
      .catch(() => {
        if (!cancelled && draftKeyRef.current === draftKey) {
          hydratedDraftKeyRef.current = draftKey;
        }
      });
    return () => {
      cancelled = true;
    };
  }, [draftKey, flushDraftNow]);

  // 实时记忆当前草稿并防抖落盘；仅在当前 draftKey 水合完成或用户主动输入后才允许写/删，卸载时立即 flush
  useEffect(() => {
    if (!draftKey) return;
    if (hydratedDraftKeyRef.current !== draftKey && inputText.length === 0) return;
    hydratedDraftKeyRef.current = draftKey;
    if (inputText.length > 0) {
      memoryDraftCache.set(draftKey, inputText);
    } else {
      memoryDraftCache.delete(draftKey);
    }
    if (draftSaveTimerRef.current) clearTimeout(draftSaveTimerRef.current);
    const keySnapshot = draftKey;
    const textSnapshot = inputText;
    pendingDraftFlushRef.current = { key: keySnapshot, text: textSnapshot };
    draftSaveTimerRef.current = setTimeout(() => {
      draftSaveTimerRef.current = null;
      pendingDraftFlushRef.current = null;
      flushDraftNow(keySnapshot, textSnapshot);
    }, 280);
  }, [draftKey, inputText, flushDraftNow]);

  useEffect(() => () => {
    if (draftSaveTimerRef.current) {
      clearTimeout(draftSaveTimerRef.current);
      draftSaveTimerRef.current = null;
    }
    const pending = pendingDraftFlushRef.current;
    pendingDraftFlushRef.current = null;
    if (pending) {
      flushDraftNow(pending.key, pending.text);
    }
  }, [flushDraftNow]);
  const [inputMode, setInputMode] = useState<'text' | 'voice'>('text');
  const [voiceStage, setVoiceStage] = useState<VoiceStage>('idle');
  const voiceStageRef = useRef<VoiceStage>('idle');
  const [elapsedSec, setElapsedSec] = useState(0);
  const recordStartedAtRef = useRef(0);
  const elapsedTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // 识别失败时保留的原录音，供「重试识别」或「发送原语音」使用
  const preservedAudioRef = useRef<{ uri: string; durationSec: number } | null>(null);
  const [failedHint, setFailedHint] = useState('识别失败，录音仍保留');

  // 🛡️ T6/B03：转写代际令牌（防止过期异步结果覆盖新一轮操作）
  const transcribeGenRef = useRef(0);
  const bumpTranscribeGen = () => {
    transcribeGenRef.current += 1;
    return transcribeGenRef.current;
  };

  // ⏱️ 单次录音最长时间严格限制为 60 秒，最后 10 秒倒计时提示，到点自动发送/转文字
  const MAX_RECORD_SEC = 60;
  const MAX_RECORD_MS = MAX_RECORD_SEC * 1000;
  const maxRecordTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimers = useCallback(() => {
    if (maxRecordTimerRef.current) {
      clearTimeout(maxRecordTimerRef.current);
      maxRecordTimerRef.current = null;
    }
    if (elapsedTimerRef.current) {
      clearInterval(elapsedTimerRef.current);
      elapsedTimerRef.current = null;
    }
  }, []);

  const cancelPillRef = useRef<ComponentRef<typeof View> | null>(null);
  const toTextPillRef = useRef<ComponentRef<typeof View> | null>(null);
  const uiZonesRef = useRef<{ cancel: GestureZone | null; toText: GestureZone | null }>({
    cancel: null,
    toText: null,
  });

  const [activePanel, setActivePanel] = useState<InputPanel>('none');
  const activePanelRef = useRef<InputPanel>('none');
  const [bottomPaddingAnim] = useState(() => new Animated.Value(restingPadding));
  const inputRowHeightRef = useRef(44);
  const replyBarHeightRef = useRef(0);
  const [replyBarHeight, setReplyBarHeight] = useState(0);
  const isKeyboardOpenRef = useRef(false);
  const bottomOffsetRef = useRef(restingPadding);
  const insetRafRef = useRef<number | null>(null);
  const lastReportedInsetRef = useRef(-1);

  const reportBottomInset = useCallback(
    (nextBottomOffset?: number) => {
      if (typeof nextBottomOffset === 'number') {
        bottomOffsetRef.current = nextBottomOffset;
      }
      if (!onBottomInsetChange) return;
      if (insetRafRef.current !== null) return;
      // 合并同一帧内的 replyBar onLayout + keyboardShow，避免连续触发两次整表重排卡顿
      insetRafRef.current = requestAnimationFrame(() => {
        insetRafRef.current = null;
        const nextTotal =
          inputRowHeightRef.current + replyBarHeightRef.current + bottomOffsetRef.current + 18;
        if (nextTotal !== lastReportedInsetRef.current) {
          lastReportedInsetRef.current = nextTotal;
          onBottomInsetChange(nextTotal);
        }
      });
    },
    [onBottomInsetChange],
  );

  useEffect(() => {
    if (!replyTarget && replyBarHeightRef.current !== 0) {
      replyBarHeightRef.current = 0;
      queueMicrotask(() => setReplyBarHeight(0));
      reportBottomInset();
    }
  }, [replyTarget, reportBottomInset]);

  useEffect(() => {
    if (!isKeyboardOpenRef.current && activePanelRef.current === 'none') {
      reportBottomInset(restingPadding);
    }
  }, [restingPadding, reportBottomInset]);

  const callbacksRef = useRef({ onStartRecord, onStopRecord, onCancelRecord, onStopRecordForTranscribe, onMaxRecordReached });
  useEffect(() => {
    callbacksRef.current = { onStartRecord, onStopRecord, onCancelRecord, onStopRecordForTranscribe, onMaxRecordReached };
  });

  const measureActionZones = useCallback(() => {
    requestAnimationFrame(() => {
      cancelPillRef.current?.measureInWindow((px, py, w, h) => {
        if (w > 0 && h > 0) uiZonesRef.current.cancel = { left: px, right: px + w, bottom: py + h };
      });
      toTextPillRef.current?.measureInWindow((px, py, w, h) => {
        if (w > 0 && h > 0) uiZonesRef.current.toText = { left: px, right: px + w, bottom: py + h };
      });
    });
  }, []);

  const [voiceGestureBridge] = useState<VoiceGestureBridge>(() => ({
    canStart: () => true,
    canMove: () => false,
    onGrant: () => {},
    onMove: () => {},
    onRelease: () => {},
    onTerminate: () => {},
  }));

  const setStage = useCallback((next: VoiceStage) => {
    if (voiceStageRef.current === next) return;
    voiceStageRef.current = next;
    setVoiceStage(next);
    if (next === 'cancelling' || next === 'toText') {
      haptic.medium();
    } else if (next === 'recording') {
      haptic.light();
    }
  }, []);

  const closeAll = useCallback(() => {
    activePanelRef.current = 'none';
    setActivePanel('none');
    Keyboard.dismiss();
    if (onPanelVisibilityChange) onPanelVisibilityChange(false);
    reportBottomInset(restingPadding);
    Animated.spring(bottomPaddingAnim, {
      toValue: restingPadding,
      damping: 26,
      stiffness: 260,
      mass: 1,
      overshootClamping: true,
      useNativeDriver: false,
    }).start();
  }, [bottomPaddingAnim, restingPadding, onPanelVisibilityChange, reportBottomInset]);

  const focusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const focusRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inputModeRef = useRef<'text' | 'voice'>(inputMode);
  useEffect(() => {
    inputModeRef.current = inputMode;
  }, [inputMode]);

  useImperativeHandle(ref, () => ({
    closePanels: () => {
      if (activePanelRef.current !== 'none') closeAll();
    },
    focusInput: () => {
      if (voiceStageRef.current === 'failed' || voiceStageRef.current === 'transcribing') {
        bumpTranscribeGen();
        preservedAudioRef.current = null;
        voiceStageRef.current = 'idle';
        setVoiceStage('idle');
      }
      if (inputModeRef.current !== 'text') setInputMode('text');
      if (activePanelRef.current !== 'none') {
        activePanelRef.current = 'none';
        setActivePanel('none');
        onPanelVisibilityChange?.(false);
      }
      if (focusTimerRef.current) {
        clearTimeout(focusTimerRef.current);
        focusTimerRef.current = null;
      }
      if (focusRetryTimerRef.current) {
        clearTimeout(focusRetryTimerRef.current);
        focusRetryTimerRef.current = null;
      }
      // 同窗菜单关闭后下一帧直接聚焦输入栏（无 Modal 窗口竞争），并在 90ms 兜底检查一次确保键盘稳定弹起
      focusTimerRef.current = setTimeout(() => {
        focusTimerRef.current = null;
        textInputRef.current?.focus();
        focusRetryTimerRef.current = setTimeout(() => {
          focusRetryTimerRef.current = null;
          if (textInputRef.current && !textInputRef.current.isFocused()) {
            textInputRef.current.focus();
          }
        }, 90);
      }, Platform.OS === 'ios' ? 32 : 24);
    },
  }));

  useEffect(() => {
    activePanelRef.current = activePanel;
  }, [activePanel]);

  const prevSessionKeyRef = useRef(sessionKey);
  useEffect(() => {
    if (prevSessionKeyRef.current === sessionKey) return;
    prevSessionKeyRef.current = sessionKey;
    clearTimers();
    transcribeGenRef.current += 1;
    recordStartedAtRef.current = 0;
    preservedAudioRef.current = null;
    voiceStageRef.current = 'idle';
    activePanelRef.current = 'none';
    queueMicrotask(() => {
      const nextDraftKey = buildDraftStorageKey(sessionKey);
      setInputText(nextDraftKey ? memoryDraftCache.get(nextDraftKey) ?? '' : '');
      setVoiceStage('idle');
      setElapsedSec(0);
      setActivePanel('none');
    });
  }, [sessionKey, clearTimers]);

  useEffect(() => () => {
    clearTimers();
    transcribeGenRef.current += 1;
    if (focusTimerRef.current) {
      clearTimeout(focusTimerRef.current);
      focusTimerRef.current = null;
    }
    if (focusRetryTimerRef.current) {
      clearTimeout(focusRetryTimerRef.current);
      focusRetryTimerRef.current = null;
    }
    if (insetRafRef.current !== null) {
      cancelAnimationFrame(insetRafRef.current);
      insetRafRef.current = null;
    }
  }, [clearTimers]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextAppState) => {
      const stage = voiceStageRef.current;
      if (
        nextAppState.match(/inactive|background/) &&
        (stage === 'recording' || stage === 'cancelling' || stage === 'toText')
      ) {
        clearTimers();
        setStage('idle');
        callbacksRef.current.onCancelRecord();
      }
    });
    return () => subscription.remove();
  }, [clearTimers, setStage]);

  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';

    const keyboardShowListener = Keyboard.addListener(showEvent, (e) => {
      isKeyboardOpenRef.current = true;
      const kbHeight = e.endCoordinates.height;
      if (activePanelRef.current !== 'none') {
        activePanelRef.current = 'none';
        setActivePanel('none');
        if (onPanelVisibilityChange) onPanelVisibilityChange(false);
      }
      reportBottomInset(activePadding + kbHeight);
      if (Platform.OS === 'android') {
        // Android keyboardDidShow 在键盘已弹出时才回调：短促缓出对齐，避免长弹簧在 JS 线程反复触发全屏重排掉帧
        Animated.timing(bottomPaddingAnim, {
          toValue: activePadding + kbHeight,
          duration: 95,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: false,
        }).start();
      } else {
        Animated.spring(bottomPaddingAnim, {
          toValue: activePadding + kbHeight,
          damping: 26,
          stiffness: 260,
          mass: 1,
          overshootClamping: true,
          useNativeDriver: false,
        }).start();
      }
    });

    const keyboardHideListener = Keyboard.addListener(hideEvent, () => {
      isKeyboardOpenRef.current = false;
      if (activePanelRef.current === 'none') {
        reportBottomInset(restingPadding);
        if (Platform.OS === 'android') {
          Animated.timing(bottomPaddingAnim, {
            toValue: restingPadding,
            duration: 95,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: false,
          }).start();
        } else {
          Animated.spring(bottomPaddingAnim, {
            toValue: restingPadding,
            damping: 26,
            stiffness: 260,
            mass: 1,
            overshootClamping: true,
            useNativeDriver: false,
          }).start();
        }
      }
    });
    return () => {
      keyboardShowListener.remove();
      keyboardHideListener.remove();
    };
  }, [bottomPaddingAnim, restingPadding, onPanelVisibilityChange, reportBottomInset]);

  const togglePanel = (panelType: InputPanel) => {
    if (activePanel === panelType) {
      closeAll();
    } else {
      activePanelRef.current = panelType;
      setActivePanel(panelType);
      Keyboard.dismiss();
      if (onPanelVisibilityChange) onPanelVisibilityChange(true);
      const nextPad = panelType === 'emoji' ? PANEL_HEIGHT + 12 : restingPadding;
      reportBottomInset(nextPad);
      Animated.spring(bottomPaddingAnim, {
        toValue: nextPad,
        damping: 26,
        stiffness: 260,
        mass: 1,
        overshootClamping: true,
        useNativeDriver: false,
      }).start();
    }
  };

  const handleSend = (overrideText?: string) => {
    const raw = typeof overrideText === 'string' ? overrideText : inputText;
    const trimmed = raw.trim();
    if (!isChatLoaded || !trimmed) return;
    onSendText(trimmed);
    setInputText('');
  };

  const runTranscription = useCallback(async (audioUri: string, durationSec: number, existingGen?: number) => {
    preservedAudioRef.current = { uri: audioUri, durationSec };
    setStage('transcribing');
    const gen = existingGen ?? bumpTranscribeGen();
    const outcome = await transcribeAudioToText(audioUri);
    if (gen !== transcribeGenRef.current) return;

    if (outcome.ok) {
      // Figma `292:787`：识别完成后直接回填输入框并唤起键盘编辑，绝不自动发送
      preservedAudioRef.current = null;
      setStage('idle');
      setInputMode('text');
      setInputText((prev) => (prev ? `${prev}${outcome.text}` : outcome.text));
      haptic.success();
      if (focusTimerRef.current) clearTimeout(focusTimerRef.current);
      focusTimerRef.current = setTimeout(() => {
        focusTimerRef.current = null;
        textInputRef.current?.focus();
      }, 80);
    } else {
      // Figma `292:994`：识别失败，保留原录音，展示「取消 / 发送原语音 / 重试识别」
      setFailedHint(outcome.message || '识别失败，录音仍保留');
      setStage('failed');
      haptic.error();
    }
  }, [setStage]);

  const voiceStartYRef = useRef(0);
  const voiceGrantGenRef = useRef(0);

  const handleVoiceGrant = (evt: GestureResponderEvent) => {
    voiceStartYRef.current = evt.nativeEvent.pageY;
    uiZonesRef.current = { cancel: null, toText: null };
    if (activePanelRef.current !== 'none') {
      closeAll();
    }
    preservedAudioRef.current = null;
    recordStartedAtRef.current = Date.now();
    setElapsedSec(0);
    setStage('recording');
    const grantGen = ++voiceGrantGenRef.current;
    const startResult = callbacksRef.current.onStartRecord();
    if (startResult && typeof (startResult as Promise<boolean>).then === 'function') {
      void (startResult as Promise<boolean>).then((ok) => {
        if (ok === false && grantGen === voiceGrantGenRef.current && isActiveVoiceStage(voiceStageRef.current)) {
          clearTimers();
          recordStartedAtRef.current = 0;
          setStage('idle');
        }
      });
    } else if (startResult === false) {
      clearTimers();
      recordStartedAtRef.current = 0;
      setStage('idle');
      return;
    }
    bumpTranscribeGen();
    clearTimers();

    elapsedTimerRef.current = setInterval(() => {
      if (!recordStartedAtRef.current) return;
      const secs = Math.min(MAX_RECORD_SEC, Math.floor((Date.now() - recordStartedAtRef.current) / 1000));
      setElapsedSec(secs);
    }, 250);

    // 达到 60s 时限自动发送（若用户滑到「转文字」则转文字，仅「取消」态才丢弃）
    maxRecordTimerRef.current = setTimeout(() => {
      const stageAtLimit = voiceStageRef.current;
      clearTimers();
      recordStartedAtRef.current = 0;
      if (stageAtLimit === 'cancelling') {
        setStage('idle');
        callbacksRef.current.onCancelRecord();
      } else if (stageAtLimit === 'toText') {
        haptic.success();
        const gen = bumpTranscribeGen();
        setStage('transcribing');
        void (async () => {
          const audioUri = callbacksRef.current.onStopRecordForTranscribe
            ? await callbacksRef.current.onStopRecordForTranscribe()
            : null;
          if (gen !== transcribeGenRef.current) return;
          if (audioUri) {
            await runTranscription(audioUri, MAX_RECORD_SEC, gen);
          } else {
            setStage('idle');
          }
        })();
      } else if (stageAtLimit === 'recording') {
        setStage('idle');
        callbacksRef.current.onMaxRecordReached?.();
        callbacksRef.current.onStopRecord();
      }
    }, MAX_RECORD_MS);
  };

  const handleVoiceMove = (evt: GestureResponderEvent, gestureState: PanResponderGestureState) => {
    const stage = voiceStageRef.current;
    if (!isActiveVoiceStage(stage)) return;

    const rawPageX = evt.nativeEvent.pageX;
    const rawPageY = evt.nativeEvent.pageY;
    const moveX = rawPageX > 0 ? rawPageX : gestureState.moveX;
    const moveY = rawPageY > 0 ? rawPageY : gestureState.moveY;
    const dy =
      Number.isFinite(gestureState.dy) && gestureState.dy !== 0
        ? gestureState.dy
        : moveY - voiceStartYRef.current;
    const zones = uiZonesRef.current;

    const enteredUpperZone =
      dy < TRIGGER_DY_THRESHOLD ||
      (zones.cancel !== null && moveY > 0 && moveY <= zones.cancel.bottom + 14);

    if (enteredUpperZone) {
      const midX =
        zones.cancel && zones.toText
          ? (zones.cancel.right + zones.toText.left) / 2
          : winWidth / 2;
      if (moveX <= midX) setStage('cancelling');
      else setStage('toText');
    } else {
      setStage('recording');
    }
  };

  const handleVoiceRelease = () => {
    clearTimers();
    const finalStage = voiceStageRef.current;
    const durationSec = Math.max(
      1,
      Math.min(MAX_RECORD_SEC, Math.round((Date.now() - recordStartedAtRef.current) / 1000)),
    );
    recordStartedAtRef.current = 0;

    if (finalStage === 'cancelling') {
      bumpTranscribeGen();
      setStage('idle');
      callbacksRef.current.onCancelRecord();
    } else if (finalStage === 'toText') {
      haptic.success();
      const gen = bumpTranscribeGen();
      setStage('transcribing');
      void (async () => {
        let audioUri: string | null = null;
        if (callbacksRef.current.onStopRecordForTranscribe) {
          audioUri = await callbacksRef.current.onStopRecordForTranscribe();
        } else {
          try {
            await audioRecorder.stop();
          } catch {}
          audioUri = audioRecorder.uri ?? null;
        }
        if (gen !== transcribeGenRef.current) return;
        if (audioUri) {
          await runTranscription(audioUri, durationSec, gen);
        } else {
          preservedAudioRef.current = null;
          setStage('idle');
          haptic.error();
        }
      })();
    } else if (finalStage === 'recording') {
      bumpTranscribeGen();
      setStage('idle');
      callbacksRef.current.onStopRecord();
    }
  };

  const handleVoiceTerminate = () => {
    if (!isActiveVoiceStage(voiceStageRef.current)) return;
    clearTimers();
    bumpTranscribeGen();
    recordStartedAtRef.current = 0;
    setStage('idle');
    callbacksRef.current.onCancelRecord();
  };

  // 🛡️ 使用持久 PanResponder 代理 + 独立无卸载触摸层，避免 iOS Fabric 在
  //    切换「按住 说话」↔「波形」时因原生命中视图卸载而丢弃 touchesMoved/滑动失效。
  useEffect(() => {
    updateVoiceGestureBridge(voiceGestureBridge, {
      canStart: () => voiceStageRef.current === 'idle',
      canMove: () => isActiveVoiceStage(voiceStageRef.current),
      onGrant: handleVoiceGrant,
      onMove: handleVoiceMove,
      onRelease: handleVoiceRelease,
      onTerminate: handleVoiceTerminate,
    });
  });

  const [voicePanResponder] = useState(() => createVoicePanResponder(voiceGestureBridge));

  const handleDiscardFailedAudio = () => {
    haptic.light();
    bumpTranscribeGen();
    preservedAudioRef.current = null;
    setStage('idle');
  };

  const handleSendOriginalAudio = () => {
    const saved = preservedAudioRef.current;
    preservedAudioRef.current = null;
    setStage('idle');
    if (saved?.uri && onSendRecordedAudio) {
      haptic.success();
      onSendRecordedAudio(saved.uri, saved.durationSec);
    } else {
      Alert.alert('发送失败', '未能读取保留的录音文件，请重新录制。');
    }
  };

  const handleRetryTranscription = () => {
    const saved = preservedAudioRef.current;
    if (!saved?.uri) {
      setStage('idle');
      return;
    }
    haptic.light();
    runTranscription(saved.uri, saved.durationSec);
  };

  const handleActionPopoverPress = (id: (typeof ACTION_POPOVER_ITEMS)[number]['id']) => {
    if (id === 'photo') onPickMedia();
    else if (id === 'audioCall' && onStartCall) onStartCall('audio');
    else if (id === 'videoCall' && onStartCall) onStartCall('video');
    else if (id === 'location' && onPickLocation) onPickLocation();
    closeAll();
  };

  const visibleActionItems = ACTION_POPOVER_ITEMS.filter(
    (item) => item.id !== 'location' || Boolean(onPickLocation),
  );

  const emojiCols = 8;
  const emojiCellWidth = Math.floor((winWidth - 32) / emojiCols);

  const isActiveRecording =
    voiceStage === 'recording' || voiceStage === 'cancelling' || voiceStage === 'toText';
  const remainingRecordSec = Math.max(0, MAX_RECORD_SEC - elapsedSec);
  const isNearRecordLimit = isActiveRecording && remainingRecordSec <= 10;
  const dangerColor = chatTheme.danger;
  const accentColor = chatTheme.accent;
  const darkPillBorder = isDark
    ? { borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(255,255,255,0.16)' }
    : undefined;

  return (
    <>
      {activePanel === 'action' && (
        <View style={[styles.actionPopoverWrap, { bottom: restingPadding + 56 + replyBarHeight }]} pointerEvents="box-none">
          <GlassSurface dark={isDark} radius={20} style={[styles.actionPopoverCard, darkPillBorder]}>
            {visibleActionItems.map((item, idx) => (
              <Pressable
                key={item.id}
                onPress={() => handleActionPopoverPress(item.id)}
                accessibilityRole="button"
                accessibilityLabel={item.label}
                style={({ pressed }) => [
                  styles.actionPopoverRow,
                  idx < visibleActionItems.length - 1 && {
                    borderBottomWidth: 1,
                    borderBottomColor: chatTheme.divider,
                  },
                  pressed && styles.pressed,
                ]}
              >
                <Text style={[styles.actionPopoverText, { color: chatTheme.primaryText }]}>
                  {item.label}
                </Text>
              </Pressable>
            ))}
          </GlassSurface>
        </View>
      )}

      <Animated.View
        pointerEvents="box-none"
        style={[
          styles.inputContainer,
          {
            paddingBottom: activePanel === 'action' ? restingPadding : bottomPaddingAnim,
          },
        ]}
      >
        {/* ── Figma P3.2 行内语音状态区（紧贴输入栏正上方，无黑幕遮罩、无半圆底座） ── */}

        {/* 1. 语音录制 (`287:645`) / 滑动取消 / 悬停转文字：始终同时保留水平 Liquid Glass「取消」「转文字」胶囊，无高度跳变 */}
        {isActiveRecording && (
          <View style={styles.voiceTopSection} pointerEvents="none">
            <View style={styles.voiceActionRow} onLayout={measureActionZones}>
              <View ref={cancelPillRef} collapsable={false} style={styles.voiceActionSlot}>
                <GlassSurface
                  dark={isDark}
                  radius={24}
                  interactive={false}
                  style={[
                    styles.voiceGlassPill,
                    darkPillBorder,
                    voiceStage === 'cancelling' && {
                      borderWidth: 1.5,
                      borderColor: dangerColor,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.voicePillLabel,
                      { color: dangerColor },
                      voiceStage === 'cancelling' && styles.voicePillLabelStrong,
                    ]}
                  >
                    取消
                  </Text>
                </GlassSurface>
              </View>
              <View ref={toTextPillRef} collapsable={false} style={styles.voiceActionSlot}>
                <GlassSurface
                  dark={isDark}
                  radius={24}
                  interactive={false}
                  style={[
                    styles.voiceGlassPill,
                    darkPillBorder,
                    voiceStage === 'toText' && {
                      borderWidth: 1.5,
                      borderColor: accentColor,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.voicePillLabel,
                      { color: accentColor },
                      voiceStage === 'toText' && styles.voicePillLabelStrong,
                    ]}
                  >
                    转文字
                  </Text>
                </GlassSurface>
              </View>
            </View>
            <Text
              style={[
                voiceStage === 'cancelling' ? styles.voiceCancelHint : styles.voiceHintText,
                {
                  color:
                    voiceStage === 'cancelling'
                      ? dangerColor
                      : voiceStage === 'toText'
                        ? accentColor
                        : isNearRecordLimit
                          ? '#FF9F0A'
                          : chatTheme.secondaryText,
                },
              ]}
            >
              {voiceStage === 'cancelling'
                ? '松开手指，取消发送'
                : voiceStage === 'toText'
                  ? '松开转为文字'
                  : isNearRecordLimit
                    ? `还可录制 ${remainingRecordSec} 秒，最长 60 秒`
                    : '松开发送语音，上滑选择转文字或取消'}
            </Text>
          </View>
        )}

        {/* 3. 语音识别中 (`292:912`)：上方提示 + 随时可点「取消」中断 */}
        {voiceStage === 'transcribing' && (
          <View style={styles.voiceFailedSection}>
            <Text style={[styles.voiceHintText, { color: chatTheme.secondaryText }]}>
              识别完成后可编辑，不会自动发送
            </Text>
            <View style={styles.voiceFailedActions}>
              <Pressable
                onPress={handleDiscardFailedAudio}
                accessibilityRole="button"
                accessibilityLabel="取消语音转文字"
                style={({ pressed }) => [styles.voiceTextActionBtn, pressed && styles.pressed]}
              >
                <Text style={[styles.voiceTextActionLabel, { color: chatTheme.secondaryText }]}>
                  取消识别
                </Text>
              </Pressable>
            </View>
          </View>
        )}

        {/* 4. 发送前识别失败 (`292:994`)：上方「识别失败，录音仍保留」+「取消 / 发送原语音」 */}
        {voiceStage === 'failed' && (
          <View style={styles.voiceFailedSection}>
            <Text style={[styles.voiceHintText, { color: chatTheme.secondaryText }]}>
              {failedHint}
            </Text>
            <View style={styles.voiceFailedActions}>
              <Pressable
                onPress={handleDiscardFailedAudio}
                accessibilityRole="button"
                accessibilityLabel="取消录音"
                style={({ pressed }) => [styles.voiceTextActionBtn, pressed && styles.pressed]}
              >
                <Text style={[styles.voiceTextActionLabel, { color: chatTheme.secondaryText }]}>
                  取消
                </Text>
              </Pressable>
              <Pressable
                onPress={handleSendOriginalAudio}
                accessibilityRole="button"
                accessibilityLabel="发送原语音"
                style={({ pressed }) => [styles.voiceTextActionBtn, pressed && styles.pressed]}
              >
                <Text style={[styles.voiceTextActionLabel, { color: accentColor }]}>
                  发送原语音
                </Text>
              </Pressable>
            </View>
          </View>
        )}

        {/* ── 引用预览条（长按消息点「引用」后显示于输入框正上方，局部引用前后文淡化过渡） ── */}
        {replyTarget && !isActiveRecording && voiceStage === 'idle' ? (
          <View
            style={styles.replyBarWrap}
            onLayout={(e) => {
              const h = Math.round(e.nativeEvent.layout.height) + 6;
              if (h !== replyBarHeightRef.current) {
                replyBarHeightRef.current = h;
                setReplyBarHeight(h);
                reportBottomInset();
              }
            }}
          >
            <GlassSurface dark={isDark} radius={16} style={[styles.replyBarPill, darkPillBorder]}>
              <View style={[styles.replyBarAccent, { backgroundColor: accentColor }]} />
              <View style={styles.replyBarTextCol}>
                <Text
                  numberOfLines={4}
                  style={[styles.replyBarLabel, { color: chatTheme.secondaryText }]}
                >
                  {replyTarget.senderName ? (
                    <Text style={[styles.replyBarSender, { color: chatTheme.primaryText }]}>
                      {replyTarget.senderName}：
                    </Text>
                  ) : null}
                  {replyTarget.contextBefore
                    ? buildContextFadeSegments(replyTarget.contextBefore, 'in', isDark).map((seg, idx) => (
                        <Text key={`rb-${idx}`} style={{ color: seg.color }}>
                          {seg.text}
                        </Text>
                      ))
                    : null}
                  <Text
                    style={
                      replyTarget.contextBefore || replyTarget.contextAfter
                        ? [styles.replyBarExcerpt, { color: chatTheme.primaryText }]
                        : undefined
                    }
                  >
                    {replyTarget.preview}
                  </Text>
                  {replyTarget.contextAfter
                    ? buildContextFadeSegments(replyTarget.contextAfter, 'out', isDark).map((seg, idx) => (
                        <Text key={`ra-${idx}`} style={{ color: seg.color }}>
                          {seg.text}
                        </Text>
                      ))
                    : null}
                </Text>
              </View>
              <Pressable
                onPress={() => {
                  haptic.light();
                  onCancelReply?.();
                }}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                accessibilityRole="button"
                accessibilityLabel="取消引用"
                style={({ pressed }) => [styles.replyCloseBtn, pressed && styles.pressed]}
              >
                <SemanticIcon name="close" size={14} color={chatTheme.mutedText} />
              </Pressable>
            </GlassSurface>
          </View>
        ) : null}

        {/* ── 底部主输入栏（+ 圆形玻璃按钮 + Liquid Glass 胶囊，悬浮穿透背景） ── */}
        <View
          style={styles.inputBarRow}
          pointerEvents="box-none"
          onLayout={(e) => {
            const h = Math.round(e.nativeEvent.layout.height);
            if (h > 0 && h !== inputRowHeightRef.current) {
              inputRowHeightRef.current = h;
              reportBottomInset();
            }
          }}
        >
          <SpringGlassPressable
            disabled={isActiveRecording || voiceStage === 'transcribing'}
            scaleTo={0.86}
            onPress={() => {
              if (voiceStage === 'failed') handleDiscardFailedAudio();
              if (activePanel === 'action') closeAll();
              else {
                activePanelRef.current = 'action';
                setActivePanel('action');
                Keyboard.dismiss();
                if (onPanelVisibilityChange) onPanelVisibilityChange(true);
                // 同步复位底部内边距与动画值，防止键盘/表情切 `+` 菜单时列表留白卡死或关闭时输入栏上跳
                reportBottomInset(restingPadding);
                bottomPaddingAnim.setValue(restingPadding);
              }
            }}
            accessibilityRole="button"
            accessibilityLabel="更多功能"
          >
            <GlassSurface dark={isDark} radius={22} style={[styles.plusCircleBtn, darkPillBorder]}>
              <SemanticIcon
                name="add"
                size={22}
                color={activePanel === 'action' ? accentColor : chatTheme.primaryText}
              />
            </GlassSurface>
          </SpringGlassPressable>

          <GlassSurface
            dark={isDark}
            radius={22}
            interactive={inputMode !== 'voice' && voiceStage !== 'transcribing'}
            style={[
              styles.inputPill,
              darkPillBorder,
              (inputMode === 'voice' || voiceStage === 'transcribing' || voiceStage === 'failed') &&
                styles.inputPillCentered,
            ]}
          >
            {voiceStage === 'transcribing' ? (
              <View style={styles.centeredPillState}>
                <Text style={[styles.transcribingLabel, { color: chatTheme.secondaryText }]}>
                  正在转为文字…
                </Text>
              </View>
            ) : voiceStage === 'failed' ? (
              <Pressable
                onPress={handleRetryTranscription}
                accessibilityRole="button"
                accessibilityLabel="重试识别"
                style={({ pressed }) => [styles.centeredPillState, pressed && styles.pressed]}
              >
                <Text style={[styles.retryLabel, { color: accentColor }]}>重试识别</Text>
              </Pressable>
            ) : inputMode === 'voice' ? (
              <View style={styles.voicePillHost} collapsable={false}>
                {/* 视觉层全部 pointerEvents="none"，绝不成为原生命中视图 */}
                {isActiveRecording ? (
                  <View style={styles.recordingInlineRow} pointerEvents="none">
                    <InlineVoiceWaveform
                      audioRecorder={audioRecorder}
                      barColor={voiceStage === 'cancelling' ? dangerColor : accentColor}
                    />
                    <Text style={[styles.timerLabel, { color: chatTheme.primaryText }]}>
                      {formatTimerClock(elapsedSec)}
                    </Text>
                  </View>
                ) : (
                  <View style={styles.voiceIdleRow} pointerEvents="none">
                    <Text style={[styles.voiceRecordText, { color: chatTheme.primaryText }]}>
                      按住 说话
                    </Text>
                  </View>
                )}

                {/* 持久全尺寸触摸捕获层：录音期间不卸载，确保 iOS 滑动手势连续不中断 */}
                <View
                  collapsable={false}
                  style={StyleSheet.absoluteFill}
                  {...voicePanResponder.panHandlers}
                />

                {/* 键盘切换按钮作为兄弟叠放于最右侧，不干扰按住录音触摸层 */}
                {!isActiveRecording && (
                  <SpringGlassPressable
                    onPress={() => {
                      haptic.light();
                      setInputMode('text');
                    }}
                    scaleTo={0.84}
                    accessibilityRole="button"
                    accessibilityLabel="切换键盘输入"
                    hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                    style={styles.voiceSwitchBtnWrap}
                    contentStyle={styles.voiceSwitchBtnInner}
                  >
                    <SemanticIcon name="keyboard" size={20} color={chatTheme.primaryText} />
                  </SpringGlassPressable>
                )}
              </View>
            ) : (
              <>
                <TextInput
                  ref={textInputRef}
                  style={[styles.pillTextInput, { color: chatTheme.primaryText }]}
                  placeholder="输入消息"
                  placeholderTextColor={chatTheme.mutedText}
                  value={inputText}
                  onChangeText={setInputText}
                  multiline
                  maxLength={500}
                  returnKeyType={enterToSend ? 'send' : 'default'}
                  submitBehavior={enterToSend ? 'submit' : 'newline'}
                  enablesReturnKeyAutomatically={enterToSend}
                  onSubmitEditing={
                    enterToSend ? (e) => handleSend(e.nativeEvent.text) : undefined
                  }
                  onFocus={() => {
                    if (activePanelRef.current !== 'none') {
                      activePanelRef.current = 'none';
                      setActivePanel('none');
                      if (onPanelVisibilityChange) onPanelVisibilityChange(false);
                    }
                  }}
                />

                <View style={styles.pillTrailing}>
                  <SpringGlassPressable
                    scaleTo={0.84}
                    contentStyle={styles.inlineIconBtn}
                    onPress={() => togglePanel('emoji')}
                    accessibilityRole="button"
                    accessibilityLabel="表情"
                  >
                    <LucideSmileIcon
                      size={21}
                      color={activePanel === 'emoji' ? accentColor : chatTheme.primaryText}
                    />
                  </SpringGlassPressable>

                  {inputText.trim() ? (
                    <SpringGlassPressable
                      scaleTo={0.86}
                      contentStyle={[
                        styles.sendButton,
                        { backgroundColor: isChatLoaded ? chatTheme.bubbleOutBg : chatTheme.divider },
                      ]}
                      onPress={() => handleSend()}
                      disabled={!isChatLoaded}
                      accessibilityRole="button"
                      accessibilityLabel="发送消息"
                    >
                      <SemanticIcon name="send" size={16} color="#FFFFFF" />
                    </SpringGlassPressable>
                  ) : (
                    <SpringGlassPressable
                      scaleTo={0.84}
                      contentStyle={styles.inlineIconBtn}
                      onPress={() => {
                        haptic.light();
                        setInputMode('voice');
                        closeAll();
                      }}
                      accessibilityRole="button"
                      accessibilityLabel="切换语音输入"
                    >
                      <SemanticIcon name="mic" size={20} color={chatTheme.primaryText} />
                    </SpringGlassPressable>
                  )}
                </View>
              </>
            )}
          </GlassSurface>
        </View>

        {activePanel === 'emoji' && (
          <View
            style={[
              styles.panelContainer,
              {
                backgroundColor: chatTheme.pageBg,
                paddingTop: 0,
                height: PANEL_HEIGHT,
                bottom: 0,
              },
            ]}
          >
            <ScrollView
              showsVerticalScrollIndicator={false}
              contentContainerStyle={[styles.verticalScrollContainer, { paddingBottom: insets.bottom + 16 }]}
            >
              <Text style={[styles.emojiSectionTitle, { color: chatTheme.secondaryText }]}>
                常用表情
              </Text>
              <View style={styles.emojiVerticalGrid}>
                {SYSTEM_EMOJIS.map((emoji, index) => (
                  <TouchableOpacity
                    key={index}
                    style={[styles.emojiItemVertical, { width: emojiCellWidth }]}
                    onPress={() => {
                      haptic.light();
                      setInputText((prev) => prev + emoji);
                    }}
                    activeOpacity={Platform.OS === 'android' ? 1 : 0.5}
                  >
                    <Text style={styles.emojiText}>{emoji}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            </ScrollView>
          </View>
        )}
      </Animated.View>
    </>
  );
});
ChatInputBar.displayName = 'ChatInputBar';
export default React.memo(ChatInputBar);

const styles = StyleSheet.create({
  inputContainer: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 25,
    paddingHorizontal: 20,
    paddingTop: 8,
    backgroundColor: 'transparent',
  },
  inputBarRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 10 },
  plusCircleBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  inputPill: {
    flex: 1,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 16,
    paddingRight: 8,
    paddingVertical: 4,
  },
  inputPillCentered: {
    height: 44,
    paddingLeft: 0,
    paddingRight: 0,
    paddingVertical: 0,
  },
  pillTextInput: {
    flex: 1,
    fontSize: 15,
    lineHeight: 20,
    maxHeight: 112,
    paddingTop: Platform.OS === 'ios' ? 6 : 4,
    paddingBottom: Platform.OS === 'ios' ? 6 : 4,
  },
  voicePillHost: {
    flex: 1,
    width: '100%',
    height: 44,
    position: 'relative',
    alignItems: 'center',
    justifyContent: 'center',
  },
  voiceIdleRow: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    right: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  voiceSwitchBtnWrap: {
    position: 'absolute',
    right: 6,
    top: 5,
    width: 34,
    height: 34,
  },
  voiceSwitchBtnInner: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  recordingInlineRow: {
    ...StyleSheet.absoluteFill,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    gap: 12,
  },
  inlineWaveWrap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    height: 26,
    gap: 3.5,
  },
  inlineWaveBar: {
    width: 2.5,
    height: '100%',
    borderRadius: 1.5,
  },
  timerLabel: {
    fontSize: 15,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
    minWidth: 38,
    textAlign: 'right',
  },
  centeredPillState: {
    flex: 1,
    width: '100%',
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  transcribingLabel: {
    fontSize: 15,
    fontWeight: '400',
  },
  retryLabel: {
    fontSize: 16,
    fontWeight: '500',
  },
  voiceTopSection: {
    marginBottom: 18,
    gap: 14,
  },
  voiceActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  voiceActionSlot: {
    flex: 1,
  },
  voiceGlassPill: {
    width: '100%',
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.08,
    shadowRadius: 16,
    elevation: 4,
  },
  voicePillLabel: {
    fontSize: 16,
    fontWeight: '500',
  },
  voicePillLabelStrong: {
    fontWeight: '700',
  },
  voiceHintOnly: {
    alignItems: 'center',
    marginBottom: 14,
  },
  voiceHintText: {
    fontSize: 13,
    lineHeight: 20,
    textAlign: 'center',
  },
  voiceCancelHint: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '500',
    textAlign: 'center',
  },
  voiceFailedSection: {
    marginBottom: 12,
    gap: 12,
  },
  voiceFailedActions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    paddingHorizontal: 16,
  },
  voiceTextActionBtn: {
    paddingVertical: 6,
    paddingHorizontal: 16,
  },
  voiceTextActionLabel: {
    fontSize: 15,
    fontWeight: '500',
  },
  voiceRecordText: {
    fontSize: 15,
    fontWeight: '600',
    textAlign: 'center',
    includeFontPadding: false,
  },
  pillTrailing: { flexDirection: 'row', alignItems: 'center', gap: 4, marginLeft: 4 },
  inlineIconBtn: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  sendButton: { width: 32, height: 32, borderRadius: 16, justifyContent: 'center', alignItems: 'center' },
  actionPopoverWrap: { position: 'absolute', left: 20, zIndex: 40 },
  actionPopoverCard: {
    width: 208,
    paddingHorizontal: 18,
    paddingVertical: 4,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.16,
    shadowRadius: 24,
    elevation: 10,
  },
  actionPopoverRow: { height: 52, justifyContent: 'center' },
  actionPopoverText: { fontSize: 16, fontWeight: '500' },
  pressed: Platform.OS === 'ios' ? { opacity: 0.68 } : {},
  panelContainer: { position: 'absolute', left: 0, right: 0, paddingTop: 12 },
  verticalScrollContainer: { paddingHorizontal: 16, paddingTop: 12 },
  emojiSectionTitle: { fontSize: 13, fontWeight: '500', lineHeight: 16, marginLeft: 8, marginBottom: 14 },
  emojiVerticalGrid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-start' },
  emojiItemVertical: { height: 48, justifyContent: 'center', alignItems: 'center' },
  emojiText: { fontSize: 27 },
  replyBarWrap: {
    paddingLeft: 0,
    paddingBottom: 8,
  },
  replyBarPill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    paddingHorizontal: 13,
    gap: 9,
  },
  replyBarAccent: {
    width: 3,
    alignSelf: 'stretch',
    minHeight: 16,
    borderRadius: 1.5,
    flexShrink: 0,
    marginVertical: 2,
  },
  replyBarTextCol: {
    flex: 1,
    minWidth: 0,
    justifyContent: 'center',
  },
  replyBarSender: {
    fontWeight: '600',
  },
  replyBarExcerpt: {
    fontWeight: '500',
  },
  replyBarLabel: {
    fontSize: 13,
    lineHeight: 20,
    includeFontPadding: false,
    textAlignVertical: 'center',
  },
  replyCloseBtn: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
});
// --- END OF FILE src/components/ChatInputBar.tsx ---
