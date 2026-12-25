// --- START OF FILE src/components/ChatInputBar.tsx ---
import type { ComponentRef } from 'react';
import type { AudioRecorder } from 'expo-audio';
import type { ThemeColors } from '../types/settings';
import React, { useState, useRef, useEffect, useCallback, forwardRef, useImperativeHandle } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, Animated, Keyboard, Platform,
  StyleSheet, ScrollView, AppState, Pressable, ActivityIndicator,
  Alert, useWindowDimensions, type GestureResponderEvent
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAudioRecorderState } from 'expo-audio';
import { File } from 'expo-file-system';
import { useAppTheme } from '../context/ThemeContext';
import { supabase } from '../services/supabase';
import GlassSurface from './ui/GlassSurface';
import SemanticIcon from './ui/SemanticIcon';
import { chatColors } from './chat/chatDesign';

// 🔒 语音转写改由受鉴权的 Edge Function 代理：
//    客户端不再持有 Groq API Key，也不再直连 api.groq.com。
//    服务端负责身份校验、字节/格式/时长限制、配额与超时重试。
const TRANSCRIBE_FN = 'transcribe-audio';

/** 从本地 URI 推断扩展名（expo-audio 在 iOS 产出 .m4a，Android 可能是 .m4a / .3gp / .aac） */
const inferAudioExt = (uri: string) => {
  const clean = String(uri || '').split('?')[0]!.split('#')[0]!;
  const ext = clean.includes('.') ? clean.split('.').pop()!.toLowerCase() : '';
  return /^[a-z0-9]{2,5}$/.test(ext) ? ext : 'm4a';
};

/**
 * 🎙️ 语音转文字（Groq Whisper）
 *
 * ⚠️ 关键点（Android 上「网络连接异常」的真根因）：
 *  1. Android 的录音 URI 可能是 `content://` 或裸路径，绝不能无脑拼 `file://`，
 *     否则拼成 `file://content://...` → fetch 直接抛错 → 被 catch 吞成「网络异常」。
 *  2. FormData 的 file part 必须带正确的 `type`（MIME）。Groq 对 `audio/m4a`
 *     之外的未知类型会 400，而旧代码把 400 也报成「网络异常」。
 *  3. 必须把真实错误（HTTP 状态 + 响应体）透出到 UI，否则永远无法定位。
 *
 * 🚨 SDK 58 真根因（"Unsupported form data part implementation"）：
 *   Expo SDK 58 把全局 `fetch` 换成了 `expo/fetch`（winter fetch）。
 *   它的 `convertFormDataAsync()`（node_modules/expo/src/winter/fetch/convertFormData.ts:77）
 *   只接受三种 part：
 *     a) `string`
 *     b) `instanceof Blob`
 *     c) 带 `bytes()` 方法的对象
 *   RN 传统写法 `formData.append('file', { uri, type, name })` 三者都不是
 *   → 直接抛 `Unsupported FormDataPart implementation`。
 *   修复：改用 `expo-file-system` 的 `File`（`class File implements Blob`，
 *   且原生实现了 `bytes()`），直接 append 即可被 expo/fetch 正确序列化。
 */
/** 服务端稳定错误码 → 用户可读文案（不解析上游原文） */
const TRANSCRIBE_ERROR_TEXT: Partial<Record<string, string>> = {
  UNAUTHORIZED: '登录状态已失效，请重新登录后再试。',
  NOT_CONFIGURED: '语音识别服务暂未配置，请联系管理员。',
  INVALID_INPUT: '录音内容不合法，请重新录制。',
  PAYLOAD_TOO_LARGE: '录音文件过大，请缩短录音时长。',
  UNSUPPORTED_FORMAT: '不支持的音频格式，请重新录制。',
  QUOTA_EXCEEDED: '识别次数已达上限，请稍后再试。',
  QUOTA_UNAVAILABLE: '识别服务暂时不可用，请稍后再试。',
  UPSTREAM_TIMEOUT: '识别超时，请重试。',
  UPSTREAM_ERROR: '识别失败，请重试。',
  INTERNAL_ERROR: '服务内部错误，请稍后再试。',
};

const transcribeAudioToText = async (audioUri: string) => {
  try {
    if (!audioUri) return '未获取到录音文件，请重试。';

    // 只对「裸路径」补 file://；content:// / ph:// / 已是 file:// 的一律原样使用
    let safeUri = String(audioUri).trim();
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(safeUri)) {
      safeUri = 'file://' + safeUri;
    }

    const ext = inferAudioExt(safeUri);

    // expo-file-system 的 File 实现了 Blob 接口（含 bytes()），
    // 是 expo/fetch 唯一能正确序列化的二进制 part 形式。
    // MIME 由 File.type 自动提供（原生按扩展名推断），无需手动传。
    const audioFile = new File(safeUri);
    if (!audioFile.exists) {
      return '录音文件不存在，请重新录制。';
    }

    const formData = new FormData();
    formData.append('file', audioFile, `voice.${ext}`);

    // 🔒 调用受鉴权的 Edge Function：supabase.functions.invoke 会自动附带
    //    当前会话的 access_token，服务端据此校验身份并执行配额/限制。
    const { data, error } = await supabase!.functions.invoke(TRANSCRIBE_FN, {
      body: formData,
    });

    if (error) {
      // FunctionsHttpError 携带服务端返回的稳定错误码
      let code = '';
      try {
        const ctx = error.context;
        if (ctx && typeof ctx.json === 'function') {
          const payload = await ctx.json();
          code = payload?.error?.code || '';
        }
      } catch {}
      console.warn('语音识别失败:', code || error.message);
      return TRANSCRIBE_ERROR_TEXT[code] || '识别失败，请重试。';
    }

    const text = data && typeof data.text === 'string' ? data.text : '';
    return text || '未能识别出文字，请手动输入...';
  } catch (error) {
    // 真正的网络/文件读取异常：把 message 透出，不再一律「网络连接异常」
    console.warn('语音识别异常:', (error as { message?: unknown } | null)?.message || error);
    return `识别失败：${(error as { message?: unknown } | null)?.message || '网络连接异常'}，请重试。`;
  }
};

const PANEL_HEIGHT = 280;
const isIOS = Platform.OS === 'ios';
const SEMI_CIRCLE_HEIGHT = isIOS ? 150 : 90;
const PILLS_BOTTOM_OFFSET = isIOS ? 150 : 120;
const BUBBLE_BOTTOM_OFFSET = isIOS ? 260 : 210;
const TRIGGER_DY_THRESHOLD = isIOS ? -140 : -126;

/**
 * 单根波形柱（独立组件）
 *
 * ⚠️ 修复 P0-1：原实现把 useRef / useEffect 写在 VoiceWaveform 的 bars.map() 回调里，
 *    属于「在循环中调用 Hooks」，严重违反 Rules of Hooks，并发渲染下行为不可预测。
 *    现抽离为独立组件，Hook 全部在组件顶层调用，数量恒定（每个 WaveBar 实例各一套）。
 */
type RecordPhase = 'normal' | 'cancelling' | 'toText' | 'editingText';
type InputPanel = 'none' | 'emoji' | 'action';
interface WaveBarProps {
  index: number;
  isHardwareRecording: boolean;
  recordState: RecordPhase;
  micVolume: number;
  barColor: string;
}

const WaveBar = ({ index, isHardwareRecording, recordState, micVolume, barColor }: WaveBarProps) => {
  // ⚠️ 必须用 useState 惰性初始化：useRef(new Animated.Value()).current 会在渲染期读 ref，
  //    违反 react-hooks/refs 规则（React 19）。与 auth.js / chat.js 的既有写法保持一致。
  const [anim] = useState(() => new Animated.Value(0.15));
  const distanceToCenter = Math.abs(index - 7);
  const maxHeight = 1 - (distanceToCenter * 0.12);

  useEffect(() => {
    if (isHardwareRecording && recordState === 'normal') {
      const isSpeaking = micVolume > -45;
      if (isSpeaking) {
        const val = Math.random() * 0.6 + 0.3;
        Animated.timing(anim, { toValue: val * maxHeight, duration: 100, useNativeDriver: true }).start();
      } else {
        Animated.timing(anim, { toValue: 0.15, duration: 100, useNativeDriver: true }).start();
      }
    } else {
      Animated.spring(anim, { toValue: 0.15, friction: 7, tension: 60, useNativeDriver: true }).start();
    }
    // 依赖补全：anim / maxHeight 也参与闭包，必须纳入 deps
  }, [isHardwareRecording, recordState, micVolume, anim, maxHeight]);

  return (
    <Animated.View
      style={[styles.waveBar, { backgroundColor: barColor, transform: [{ scaleY: anim }] }]}
    />
  );
};

const VoiceWaveform = ({ recordState, palette, isDark, audioRecorder }: {
  recordState: RecordPhase;
  palette: ThemeColors;
  isDark: boolean;
  audioRecorder: AudioRecorder;
}) => {
  const recorderState = useAudioRecorderState(audioRecorder, 100);
  const micVolume = recorderState?.metering ?? -160;
  const isHardwareRecording = recorderState?.isRecording ?? false;
  const bars = Array.from({ length: 15 });

  const mutedColor = isDark ? 'rgba(255, 255, 255, 0.4)' : 'rgba(0, 0, 0, 0.25)';
  const barColor = recordState === 'normal' ? (palette.primary || '#0A84FF') : mutedColor;

  return (
    <View style={styles.waveformContainer}>
      {bars.map((_, index) => (
        <WaveBar
          key={index}
          index={index}
          isHardwareRecording={isHardwareRecording}
          recordState={recordState}
          micVolume={micVolume}
          barColor={barColor}
        />
      ))}
    </View>
  );
};

const SYSTEM_EMOJIS = ['😀','😂','🥰','😎','😭','😡','🥺','🥳','🤔','🙌','👏','👍','🤝','❤️','🔥','✨','🎉','🎂','🎁','☕️','🍔','🍟','🍕','🚀','🌟','月','☀️','☁️','🌧','❄️','🐶','🐱','🐼','🐷','🙉','🌹','🍎','🍉','🚗','✈️','🏀','⚽️','🎮','🎧','📱','💡','💸','💣','💊','💯'];

const ACTION_POPOVER_ITEMS = [
  { id: 'photo', label: '照片与视频' },
  { id: 'audioCall', label: '语音通话' },
  { id: 'videoCall', label: '视频通话' },
] as const;

export interface ChatInputHandle { closePanels: () => void }

interface ChatInputBarProps {
  palette: ThemeColors;
  isChatLoaded: boolean;
  onSendText: (text: string) => void;
  onStartRecord: () => void;
  onStopRecord: () => void | Promise<void>;
  onCancelRecord: () => void | Promise<void>;
  onPickMedia: () => void | Promise<void>;
  onNudge?: () => void;
  onStartCall?: (kind: 'audio' | 'video') => void;
  onPickLocation?: () => void;
  audioRecorder: AudioRecorder;
  onPanelVisibilityChange?: (visible: boolean) => void;
}

type GestureZone = { left: number; right: number; bottom: number };

const ChatInputBar = forwardRef<ChatInputHandle, ChatInputBarProps>(({ palette, isChatLoaded, onSendText, onStartRecord, onStopRecord, onCancelRecord, onPickMedia, onNudge, onStartCall, onPickLocation, audioRecorder, onPanelVisibilityChange }, ref) => {
  const insets = useSafeAreaInsets();
  const { isDark } = useAppTheme();
  const chatTheme = isDark ? chatColors.dark : chatColors.light;
  const { width: winWidth, height: winHeight } = useWindowDimensions();
  const restingPadding = insets.bottom > 0 ? insets.bottom + 8 : 16; 
  const activePadding = 12;
  
  const overlayBg = isDark ? 'rgba(0,0,0,0.6)' : 'rgba(0,0,0,0.3)';
  const unifiedGlassBg = isDark ? 'rgba(30, 30, 30, 0.85)' : 'rgba(255, 255, 255, 0.9)';
  const unifiedGlassBorder = isDark ? 'rgba(255, 255, 255, 0.15)' : 'rgba(0, 0, 0, 0.08)'; 
  const glassBaseText = isDark ? '#FFFFFF' : '#000000'; 
  const cancelRed = '#FF3B30'; 
  
  const [inputText, setInputText] = useState('');
  const [inputMode, setInputMode] = useState('text');
  
  const [isRecording, setIsRecording] = useState(false);
  const [overlayVisible, setOverlayVisible] = useState(false); 
  const [recordState, setRecordState] = useState<RecordPhase>('normal');
  const recordStateRef = useRef<RecordPhase>('normal');
  const [transcribedText, setTranscribedText] = useState('');
  const [isTranscribing, setIsTranscribing] = useState(false);

  // 🛡️ T6/B03：转写代际令牌。
  //    每次开始新录音 / 取消 / 关闭编辑态都会自增；在途的转写结果若代际不匹配，
  //    说明用户已开始新一轮操作，必须丢弃，避免过期结果覆盖当前输入。
  const transcribeGenRef = useRef(0);
  const bumpTranscribeGen = () => {
    transcribeGenRef.current += 1;
    return transcribeGenRef.current;
  };

  // 🛡️ T6/B03：客户端录音时长上限（与服务端 TRANSCRIBE_MAX_DURATION_SEC 对齐）。
  //    到达上限自动停止录音并提示，避免录出必然被服务端拒绝的超长音频。
  //
  // 🔒 T6.1/FIX-03：必须比服务端上限**留出余量**。
  //    服务端 maxDurationSec = 120 是「解码后的音频时长」硬上限；
  //    而客户端计时的是「录音墙钟时间」，编码封装（m4a 容器头/尾部、
  //    采样对齐补齐）会让落盘文件的真实时长略大于计时值。
  //    若两者都取 120s，恰好录满 2 分钟时文件会以 120.x 秒被服务端 413 拒绝，
  //    用户侧表现为「录满 2 分钟必然失败」。这里取 115s，留 5s 封装余量。
  const MAX_RECORD_MS = 115 * 1000;
  const recordTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearRecordTimer = () => {
    if (recordTimerRef.current) {
      clearTimeout(recordTimerRef.current);
      recordTimerRef.current = null;
    }
  };

  const cancelPillRef = useRef<ComponentRef<typeof View> | null>(null);
  const toTextPillRef = useRef<ComponentRef<typeof View> | null>(null);
  const uiZonesRef = useRef<{ cancel: GestureZone | null; toText: GestureZone | null }>({ cancel: null, toText: null });
  const [activePanel, setActivePanel] = useState<InputPanel>('none');
  const activePanelRef = useRef<InputPanel>('none');
  
  const [bottomPaddingAnim] = useState(() => new Animated.Value(restingPadding));
  const [editKeyboardOffsetAnim] = useState(() => new Animated.Value(0));
  const [cancelScaleAnim] = useState(() => new Animated.Value(1));
  const [textScaleAnim] = useState(() => new Animated.Value(1));

  const callbacksRef = useRef({ onStartRecord, onStopRecord, onCancelRecord });
  useEffect(() => { callbacksRef.current = { onStartRecord, onStopRecord, onCancelRecord }; });

  const measureActionZones = () => {
    setTimeout(() => {
      cancelPillRef.current?.measure((x, y, w, h, px, py) => { if (py > 0) uiZonesRef.current.cancel = { left: px, right: px + w, bottom: py + h }; });
      toTextPillRef.current?.measure((x, y, w, h, px, py) => { if (py > 0) uiZonesRef.current.toText = { left: px, right: px + w, bottom: py + h }; });
    }, 100);
  };

  const closeAll = () => {
    activePanelRef.current = 'none';
    setActivePanel('none');
    Keyboard.dismiss();
    if (onPanelVisibilityChange) onPanelVisibilityChange(false);
    Animated.spring(bottomPaddingAnim, { toValue: restingPadding, damping: 26, stiffness: 260, mass: 1, overshootClamping: true, useNativeDriver: false }).start();
  };

  useImperativeHandle(ref, () => ({ closePanels: () => { if (activePanelRef.current !== 'none') closeAll(); } }));

  const updateRecordState = useCallback((newState: RecordPhase) => {
    if (recordStateRef.current !== newState) {
      recordStateRef.current = newState;
      setRecordState(newState);
      if (newState === 'cancelling') {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
        Animated.spring(cancelScaleAnim, { toValue: 1.15, friction: 6, tension: 50, useNativeDriver: true }).start();
        Animated.spring(textScaleAnim, { toValue: 0.9, friction: 6, tension: 50, useNativeDriver: true }).start();
      } else if (newState === 'toText') {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
        Animated.spring(textScaleAnim, { toValue: 1.15, friction: 6, tension: 50, useNativeDriver: true }).start();
        Animated.spring(cancelScaleAnim, { toValue: 0.9, friction: 6, tension: 50, useNativeDriver: true }).start();
      } else if (newState === 'normal') {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        Animated.spring(cancelScaleAnim, { toValue: 1, friction: 6, tension: 50, useNativeDriver: true }).start();
        Animated.spring(textScaleAnim, { toValue: 1, friction: 6, tension: 50, useNativeDriver: true }).start();
      }
    }
  }, [cancelScaleAnim, textScaleAnim]);

  useEffect(() => { activePanelRef.current = activePanel; }, [activePanel]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', nextAppState => {
      if (nextAppState.match(/inactive|background/) && overlayVisible) {
        setOverlayVisible(false); setIsRecording(false); updateRecordState('normal'); callbacksRef.current.onCancelRecord(); 
      }
    });
    return () => subscription.remove();
  }, [overlayVisible, updateRecordState]);

  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';

    const keyboardShowListener = Keyboard.addListener(showEvent, (e) => {
      const kbHeight = e.endCoordinates.height;
      const baseBottomOffset = insets.bottom + BUBBLE_BOTTOM_OFFSET - 80;
      let overlap = kbHeight - baseBottomOffset + 20; 
      let shift = overlap > 0 ? -overlap : 0; 
      if (Platform.OS === 'ios' && shift < 0) shift = shift - 35;

      Animated.spring(editKeyboardOffsetAnim, { toValue: shift, friction: 8, tension: 60, useNativeDriver: true }).start();

      if (recordStateRef.current !== 'editingText') {
        activePanelRef.current = 'none'; setActivePanel('none'); 
        if(onPanelVisibilityChange) onPanelVisibilityChange(false);
        Animated.spring(bottomPaddingAnim, { toValue: activePadding + kbHeight, damping: 26, stiffness: 260, mass: 1, overshootClamping: true, useNativeDriver: false }).start();
      }
    });

    const keyboardHideListener = Keyboard.addListener(hideEvent, () => {
      Animated.spring(editKeyboardOffsetAnim, { toValue: 0, friction: 8, tension: 60, useNativeDriver: true }).start();
      if (activePanelRef.current === 'none' && recordStateRef.current !== 'editingText') {
        Animated.spring(bottomPaddingAnim, { toValue: restingPadding, damping: 26, stiffness: 260, mass: 1, overshootClamping: true, useNativeDriver: false }).start();
      }
    });
    return () => { keyboardShowListener.remove(); keyboardHideListener.remove(); };
  }, [bottomPaddingAnim, restingPadding, insets.bottom, editKeyboardOffsetAnim, onPanelVisibilityChange]);

  const togglePanel = (panelType: InputPanel) => {
    if (activePanel === panelType) { closeAll(); } else {
      activePanelRef.current = panelType; setActivePanel(panelType); Keyboard.dismiss();
      if(onPanelVisibilityChange) onPanelVisibilityChange(true);
      Animated.spring(bottomPaddingAnim, { toValue: PANEL_HEIGHT, damping: 26, stiffness: 260, mass: 1, overshootClamping: true, useNativeDriver: false }).start();
    }
  };

  const handleSend = () => { if (!inputText.trim()) return; onSendText(inputText.trim()); setInputText(''); };
  const handleSendEditedText = () => { if (transcribedText.trim()) onSendText(transcribedText.trim()); setOverlayVisible(false); updateRecordState('normal'); };
  const handleCancelEditedText = () => { setOverlayVisible(false); updateRecordState('normal'); };

  const voiceStartYRef = useRef(0);

  const handleVoiceGrant = (evt: GestureResponderEvent) => {
    voiceStartYRef.current = evt.nativeEvent.pageY;
    if (activePanelRef.current !== 'none') {
      activePanelRef.current = 'none';
      setActivePanel('none');
      if (onPanelVisibilityChange) onPanelVisibilityChange(false);
      Keyboard.dismiss();
      Animated.spring(bottomPaddingAnim, { toValue: restingPadding, damping: 26, stiffness: 260, mass: 1, overshootClamping: true, useNativeDriver: false }).start();
    }
    setOverlayVisible(true);
    setIsRecording(true);
    updateRecordState('normal');
    callbacksRef.current.onStartRecord();
    bumpTranscribeGen();
    clearRecordTimer();
    recordTimerRef.current = setTimeout(() => {
      recordTimerRef.current = null;
      setOverlayVisible(false);
      setIsRecording(false);
      updateRecordState('normal');
      callbacksRef.current.onCancelRecord();
      Alert.alert('录音时间过长', '单次语音最长约 2 分钟，请分段录制。');
    }, MAX_RECORD_MS);
  };

  const handleVoiceMove = (evt: GestureResponderEvent) => {
    const moveX = evt.nativeEvent.pageX;
    const moveY = evt.nativeEvent.pageY;
    const dy = moveY - voiceStartYRef.current;
    const zones = uiZonesRef.current;
    if (zones.cancel && zones.toText && moveY > 0) {
      const hitThreshold = Math.max(zones.cancel.bottom, zones.toText.bottom);
      if (moveY <= hitThreshold) {
        if (moveX < zones.cancel.right + 30) updateRecordState('cancelling');
        else if (moveX > zones.toText.left - 30) updateRecordState('toText');
        else updateRecordState('normal');
      } else {
        updateRecordState('normal');
      }
    } else {
      if (dy < TRIGGER_DY_THRESHOLD) {
        if (moveX < winWidth * 0.45) updateRecordState('cancelling');
        else if (moveX > winWidth * 0.55) updateRecordState('toText');
        else updateRecordState('normal');
      } else {
        updateRecordState('normal');
      }
    }
  };

  const handleVoiceRelease = () => {
    setIsRecording(false);
    clearRecordTimer();
    const finalState = recordStateRef.current;
    if (finalState === 'cancelling') {
      bumpTranscribeGen();
      setOverlayVisible(false);
      callbacksRef.current.onCancelRecord();
      updateRecordState('normal');
    } else if (finalState === 'toText') {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      try { audioRecorder.stop(); } catch {}
      const audioUri = audioRecorder.uri;
      updateRecordState('editingText');
      setIsTranscribing(true);
      setTranscribedText('');
      const gen = bumpTranscribeGen();
      if (audioUri) {
        transcribeAudioToText(audioUri).then((text) => {
          if (gen !== transcribeGenRef.current) return;
          if (recordStateRef.current === 'editingText') {
            setTranscribedText(text);
            setIsTranscribing(false);
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
          }
        }).catch(() => {
          if (gen !== transcribeGenRef.current) return;
          if (recordStateRef.current === 'editingText') {
            setTranscribedText('识别失败，请重试。');
            setIsTranscribing(false);
          }
        });
      } else {
        setIsTranscribing(false);
        setTranscribedText('未获取到录音文件，请重试。');
      }
    } else {
      bumpTranscribeGen();
      setOverlayVisible(false);
      callbacksRef.current.onStopRecord();
      updateRecordState('normal');
    }
  };

  const handleVoiceTerminate = () => {
    clearRecordTimer();
    bumpTranscribeGen();
    setIsRecording(false);
    setOverlayVisible(false);
    callbacksRef.current.onCancelRecord();
    updateRecordState('normal');
  };

  const handleActionPopoverPress = (id: (typeof ACTION_POPOVER_ITEMS)[number]['id']) => {
    if (id === 'photo') onPickMedia();
    else if (id === 'audioCall' && onStartCall) onStartCall('audio');
    else if (id === 'videoCall' && onStartCall) onStartCall('video');
    closeAll();
  };

  const emojiCols = Math.max(6, Math.floor((winWidth - 32) / 48));
  const emojiCellWidth = Math.floor((winWidth - 32) / emojiCols);

  return (
    <>
      {activePanel === 'action' && (
        <View style={[styles.actionPopoverWrap, { bottom: insets.bottom + 68 }]} pointerEvents="box-none">
          <GlassSurface dark={isDark} radius={20} style={styles.actionPopoverCard}>
            {ACTION_POPOVER_ITEMS.map((item, idx) => (
              <Pressable
                key={item.id}
                onPress={() => handleActionPopoverPress(item.id)}
                accessibilityRole="button"
                accessibilityLabel={item.label}
                style={({ pressed }) => [
                  styles.actionPopoverRow,
                  idx < ACTION_POPOVER_ITEMS.length - 1 && {
                    borderBottomWidth: StyleSheet.hairlineWidth,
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

      <Animated.View style={[styles.inputContainer, { backgroundColor: chatTheme.pageBg, paddingBottom: activePanel === 'action' ? restingPadding : bottomPaddingAnim }]}>
        <View style={styles.inputBarRow}>
          <Pressable
            onPress={() => {
              if (activePanel === 'action') closeAll();
              else {
                activePanelRef.current = 'action';
                setActivePanel('action');
                Keyboard.dismiss();
                if (onPanelVisibilityChange) onPanelVisibilityChange(true);
              }
            }}
            accessibilityRole="button"
            accessibilityLabel="更多功能"
            style={({ pressed }) => [pressed && styles.pressed]}
          >
            <GlassSurface dark={isDark} radius={22} style={styles.plusCircleBtn}>
              <SemanticIcon
                name="add"
                size={22}
                color={activePanel === 'action' ? chatTheme.accent : chatTheme.primaryText}
              />
            </GlassSurface>
          </Pressable>

          <GlassSurface dark={isDark} radius={22} style={styles.inputPill}>
            {inputMode === 'text' ? (
              <TextInput
                style={[styles.pillTextInput, { color: chatTheme.primaryText }]}
                placeholder="输入消息"
                placeholderTextColor={chatTheme.mutedText}
                value={inputText}
                onChangeText={setInputText}
                multiline
                maxLength={500}
                onFocus={() => {
                  activePanelRef.current = 'none';
                  setActivePanel('none');
                  if (onPanelVisibilityChange) onPanelVisibilityChange(false);
                }}
              />
            ) : (
              <View
                style={[
                  styles.pillVoiceHold,
                  isRecording && { backgroundColor: isDark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.06)' },
                ]}
                onStartShouldSetResponder={() => true}
                onMoveShouldSetResponder={() => true}
                onResponderGrant={handleVoiceGrant}
                onResponderMove={handleVoiceMove}
                onResponderRelease={handleVoiceRelease}
                onResponderTerminate={handleVoiceTerminate}
              >
                <Text style={[styles.voiceRecordText, { color: chatTheme.primaryText }]}>
                  {isRecording ? '松开 发送' : '按住 说话'}
                </Text>
              </View>
            )}

            <View style={styles.pillTrailing}>
              <Pressable
                style={({ pressed }) => [styles.inlineIconBtn, pressed && styles.pressed]}
                onPress={() => {
                  if (inputMode === 'voice') setInputMode('text');
                  togglePanel('emoji');
                }}
                accessibilityRole="button"
                accessibilityLabel="表情"
              >
                <SemanticIcon
                  name="emoji"
                  size={21}
                  color={activePanel === 'emoji' ? chatTheme.accent : chatTheme.primaryText}
                />
              </Pressable>

              {inputText.trim() && inputMode === 'text' ? (
                <Pressable
                  style={({ pressed }) => [
                    styles.sendButton,
                    { backgroundColor: isChatLoaded ? chatTheme.bubbleOutBg : chatTheme.divider },
                    pressed && styles.pressed,
                  ]}
                  onPress={handleSend}
                  disabled={!isChatLoaded}
                  accessibilityRole="button"
                  accessibilityLabel="发送消息"
                >
                  <SemanticIcon name="send" size={16} color="#FFFFFF" />
                </Pressable>
              ) : (
                <Pressable
                  style={({ pressed }) => [styles.inlineIconBtn, pressed && styles.pressed]}
                  onPress={() => {
                    const nextMode = inputMode === 'text' ? 'voice' : 'text';
                    setInputMode(nextMode);
                    if (nextMode === 'voice') {
                      closeAll();
                    }
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={inputMode === 'text' ? '切换语音输入' : '切换键盘输入'}
                >
                  <SemanticIcon
                    name={inputMode === 'text' ? 'mic' : 'keyboard'}
                    size={20}
                    color={chatTheme.primaryText}
                  />
                </Pressable>
              )}
            </View>
          </GlassSurface>
        </View>

        {activePanel === 'emoji' && (
          <View style={[styles.panelContainer, { backgroundColor: chatTheme.pageBg, paddingTop: 0, height: PANEL_HEIGHT + insets.bottom, bottom: -insets.bottom }]}>
            <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={[styles.verticalScrollContainer, { paddingBottom: insets.bottom + 20 }]}>
               <View style={styles.emojiVerticalGrid}>
                 {SYSTEM_EMOJIS.map((emoji, index) => (
                   <TouchableOpacity key={index} style={[styles.emojiItemVertical, { width: emojiCellWidth }]} onPress={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); setInputText(prev => prev + emoji); }} activeOpacity={0.5}><Text style={styles.emojiText}>{emoji}</Text></TouchableOpacity>
                 ))}
               </View>
            </ScrollView>
          </View>
        )}
      </Animated.View>

      {overlayVisible && (
        <View style={[styles.overlayContainer, { backgroundColor: overlayBg, position: 'absolute', bottom: -insets.bottom, left: 0, right: 0, height: winHeight + insets.bottom, zIndex: 9999 }]}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => { if(recordState==='editingText') Keyboard.dismiss(); }} />

          {recordState === 'editingText' ? (
            <Animated.View style={[styles.editModeWrapper, { bottom: insets.bottom + BUBBLE_BOTTOM_OFFSET - 80, transform: [{ translateY: editKeyboardOffsetAnim }] }]} pointerEvents="box-none">
              <View style={[styles.editTextBox, { backgroundColor: unifiedGlassBg, borderColor: unifiedGlassBorder }]}>
                {isTranscribing ? (
                  <View style={styles.transcribingCenter}><ActivityIndicator size="small" color={palette.primary} style={{ marginBottom: 12 }} /><Text style={{ color: palette.textSecondary, fontSize: 15 }}>AI 正在转换文字...</Text></View>
                ) : (
                  <TextInput style={[styles.editTextInput, { color: glassBaseText }]} value={transcribedText} onChangeText={setTranscribedText} multiline autoFocus={false} placeholder="识别为空，请手动输入..." placeholderTextColor={palette.textSecondary} />
                )}
              </View>
              <View style={styles.editActionsRow}>
                <TouchableOpacity style={[styles.editActionBtn, { backgroundColor: palette.card, borderWidth: 1, borderColor: palette.cardBorder }]} onPress={handleCancelEditedText}><Text style={{ color: palette.textPrimary, fontWeight: '600', fontSize: 16 }}>取消</Text></TouchableOpacity>
                <View style={{ width: 16 }} />
                <TouchableOpacity style={[styles.editActionBtn, { backgroundColor: palette.primary }]} onPress={handleSendEditedText}><Text style={{ color: '#FFFFFF', fontWeight: '600', fontSize: 16 }}>完成并发送</Text></TouchableOpacity>
              </View>
            </Animated.View>
          ) : (
            <>
              <View style={[styles.bubbleWrapper, { bottom: insets.bottom + BUBBLE_BOTTOM_OFFSET }]} pointerEvents="none">
                <View style={[styles.recordBubble, { backgroundColor: unifiedGlassBg, borderColor: unifiedGlassBorder }]}>
                  {recordState === 'cancelling' ? (
                    <Text style={[styles.bubbleFeedbackText, { color: cancelRed }]}>松开手指，取消发送</Text>
                  ) : recordState === 'toText' ? (
                    <View style={{ alignItems: 'center' }}><Ionicons name="text" size={24} color={palette.primary} style={{ marginBottom: 4 }} /><Text style={[styles.bubbleFeedbackText, { color: palette.primary, fontSize: 15 }]}>继续说话，松开智能识别</Text></View>
                  ) : (
                    <VoiceWaveform recordState={recordState} palette={palette} isDark={isDark} audioRecorder={audioRecorder} />
                  )}
                </View>
              </View>

              <View style={[styles.actionPillsRow, { bottom: insets.bottom + PILLS_BOTTOM_OFFSET }]} onLayout={measureActionZones} pointerEvents="none">
                <Animated.View style={[styles.pillLeftWrapper, { transform: [{ scale: cancelScaleAnim }, { rotate: '-12deg' }] }]}>
                  <View ref={cancelPillRef} style={[styles.actionPill, { backgroundColor: recordState === 'cancelling' ? cancelRed : unifiedGlassBg, borderColor: recordState === 'cancelling' ? cancelRed : unifiedGlassBorder }]}>
                    <Ionicons name="close" size={20} color={recordState === 'cancelling' ? '#FFFFFF' : glassBaseText} style={styles.pillIcon} /><Text style={[styles.pillText, { color: recordState === 'cancelling' ? '#FFFFFF' : glassBaseText }]}>取消</Text>
                  </View>
                </Animated.View>

                <Animated.View style={[styles.pillRightWrapper, { transform: [{ scale: textScaleAnim }, { rotate: '12deg' }] }]}>
                  <View ref={toTextPillRef} style={[styles.actionPill, { backgroundColor: recordState === 'toText' ? palette.primary : unifiedGlassBg, borderColor: recordState === 'toText' ? palette.primary : unifiedGlassBorder }]}>
                    <Ionicons name="text" size={20} color={recordState === 'toText' ? '#FFFFFF' : glassBaseText} style={styles.pillIcon} /><Text style={[styles.pillText, { color: recordState === 'toText' ? '#FFFFFF' : glassBaseText }]}>转文字</Text>
                  </View>
                </Animated.View>
              </View>

              <View style={[styles.bottomSemiCircle, { height: SEMI_CIRCLE_HEIGHT, borderTopLeftRadius: isIOS ? SEMI_CIRCLE_HEIGHT * 0.6 : SEMI_CIRCLE_HEIGHT * 0.8, borderTopRightRadius: isIOS ? SEMI_CIRCLE_HEIGHT * 0.6 : SEMI_CIRCLE_HEIGHT * 0.8, backgroundColor: isDark ? 'rgba(30, 30, 32, 0.98)' : 'rgba(250, 250, 250, 0.98)', paddingBottom: insets.bottom + (isIOS ? 10 : 0) }]} pointerEvents="none">
                <Text style={[styles.arcText, { color: isDark ? 'rgba(235,235,245,0.7)' : 'rgba(60,60,67,0.7)' }]}>{recordState === 'cancelling' ? '松开取消' : recordState === 'toText' ? '松开识别文字' : '向上滑动'}</Text>
              </View>
            </>
          )}
        </View>
      )}
    </>
  );
});
ChatInputBar.displayName = 'ChatInputBar';
export default ChatInputBar;

const styles = StyleSheet.create({
  inputContainer: { paddingHorizontal: 16, paddingTop: 8 },
  inputBarRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 10 },
  plusCircleBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  inputPill: { flex: 1, minHeight: 44, flexDirection: 'row', alignItems: 'center', paddingLeft: 16, paddingRight: 8, paddingVertical: 4 },
  pillTextInput: { flex: 1, fontSize: 16, lineHeight: 20, maxHeight: 112, paddingTop: Platform.OS === 'ios' ? 6 : 4, paddingBottom: Platform.OS === 'ios' ? 6 : 4 },
  pillVoiceHold: { flex: 1, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  voiceRecordText: { fontSize: 15, fontWeight: '600' },
  pillTrailing: { flexDirection: 'row', alignItems: 'center', gap: 4, marginLeft: 4 },
  inlineIconBtn: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  sendButton: { width: 32, height: 32, borderRadius: 16, justifyContent: 'center', alignItems: 'center' },
  actionPopoverWrap: { position: 'absolute', left: 16, zIndex: 40 },
  actionPopoverCard: { width: 208, paddingHorizontal: 18, paddingVertical: 4, shadowColor: '#000', shadowOffset: { width: 0, height: 10 }, shadowOpacity: 0.16, shadowRadius: 24, elevation: 10 },
  actionPopoverRow: { height: 52, justifyContent: 'center' },
  actionPopoverText: { fontSize: 16, fontWeight: '500' },
  pressed: { opacity: 0.68 },
  panelContainer: { position: 'absolute', left: 0, right: 0, paddingTop: 12 }, verticalScrollContainer: { paddingHorizontal: 16, paddingTop: 12 }, emojiVerticalGrid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-start' }, emojiItemVertical: { height: 45, justifyContent: 'center', alignItems: 'center', marginBottom: 12 }, emojiText: { fontSize: 30 }, 
  overlayContainer: { flex: 1 }, bubbleWrapper: { position: 'absolute', left: 0, right: 0, width: '100%', alignItems: 'center', justifyContent: 'center' }, recordBubble: { minWidth: 180, paddingHorizontal: 28, height: 72, borderRadius: 36, borderWidth: StyleSheet.hairlineWidth, justifyContent: 'center', alignItems: 'center', shadowColor: '#000', shadowOffset: { width: 0, height: 12 }, shadowOpacity: 0.15, shadowRadius: 24, elevation: 10 }, bubbleFeedbackText: { fontSize: 17, fontWeight: '600', letterSpacing: 0.3, textAlign: 'center' }, waveformContainer: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4.5, height: 40 }, waveBar: { width: 3.5, height: '100%', borderRadius: 2 }, actionPillsRow: { position: 'absolute', left: 0, right: 0, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 32 }, pillLeftWrapper: { flex: 0.46 }, pillRightWrapper: { flex: 0.46 }, actionPill: { flexDirection: 'row', height: 54, borderRadius: 27, borderWidth: StyleSheet.hairlineWidth, justifyContent: 'center', alignItems: 'center', shadowColor: '#000', shadowOffset: { width: 0, height: 8 }, shadowOpacity: 0.12, shadowRadius: 16, elevation: 6 }, pillIcon: { marginRight: 6 }, pillText: { fontSize: 16, fontWeight: '600', letterSpacing: 0.2 }, bottomSemiCircle: { position: 'absolute', bottom: 0, width: '100%', alignItems: 'center', justifyContent: 'center', shadowColor: '#000', shadowOffset: { width: 0, height: -4 }, shadowOpacity: 0.05, shadowRadius: 12, elevation: 5 }, arcText: { fontSize: 14, fontWeight: '500', letterSpacing: 1.2, textTransform: 'uppercase' }, editModeWrapper: { position: 'absolute', left: 0, right: 0, width: '100%', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24 }, editTextBox: { width: '100%', minHeight: 120, maxHeight: 200, borderRadius: 24, borderWidth: StyleSheet.hairlineWidth, padding: 16, shadowColor: '#000', shadowOffset: { width: 0, height: 12 }, shadowOpacity: 0.2, shadowRadius: 24, elevation: 10, marginBottom: 20 }, editTextInput: { flex: 1, fontSize: 17, lineHeight: 24, textAlignVertical: 'top' }, editActionsRow: { flexDirection: 'row', justifyContent: 'center', width: '100%' }, editActionBtn: { flex: 1, height: 52, borderRadius: 26, justifyContent: 'center', alignItems: 'center', shadowColor: '#000', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.15, shadowRadius: 8, elevation: 5 }, transcribingCenter: { flex: 1, justifyContent: 'center', alignItems: 'center' }
});
// --- END OF FILE src/components/ChatInputBar.tsx ---