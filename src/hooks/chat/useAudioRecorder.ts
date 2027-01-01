import type { LocalChatMessage } from './useChatMessages';
// --- START OF FILE src/hooks/chat/useAudioRecorder.ts ---
import { useState, useCallback, useRef, useEffect } from 'react';
import { Alert, Linking, Platform } from 'react-native';
import * as Haptics from 'expo-haptics';
import * as Crypto from 'expo-crypto';
import {
  useAudioRecorder as useExpoAudioRecorder,
  RecordingPresets,
  setAudioModeAsync,
  requestRecordingPermissionsAsync,
} from 'expo-audio';

import { sendAgoraChatMessage } from '../../services/agoraChat';
import { isRtcCallActive } from '../../services/agoraRtc';
import { sendPushNotification } from '../../services/pushService';
import { uploadMediaFile } from './useMediaUpload';
import { persistMedia, resolveLocalMedia } from '../../services/mediaCache';
import { useOwnerKey } from '../useOwnerKey';

/** 录音选项：与迁移前 JS 完全一致（HIGH_QUALITY 展开 + 开启电平计量）。 */
export const AUDIO_OPTIONS = {
  ...RecordingPresets.HIGH_QUALITY,
  isMeteringEnabled: true,
};

/**
 * 音频会话模式（与迁移前 JS 完全一致，字段顺序不影响语义）。
 *
 * ⚠️ 这里刻意**不**声明本地 `AudioMode` 接口，而是复用 expo-audio 的
 * `AudioMode` 类型：`setAudioModeAsync` 的参数是 `Partial<AudioMode>`，
 * 其中 `interruptionMode` 是字面量联合类型 `InterruptionMode`。
 * 若自定义接口把 `interruptionMode` 写成 `string`，会因类型不兼容而报错；
 * 复用官方类型可保证「零运行时改动」且类型正确。
 */
export const buildAudioMode = (
  allowsRecording: boolean,
): Parameters<typeof setAudioModeAsync>[0] => ({
  allowsRecording,
  playsInSilentMode: true,
  shouldPlayInBackground: true,
  interruptionMode: 'mixWithOthers',
  shouldRouteThroughEarpiece: false,
});

/** `useAudioRecorder` 的入参（与迁移前 JS 解构签名严格一致）。 */
export interface AudioRecorderUser {
  id: string;
}

export interface AudioRecorderOptions {
  targetId: string | null | undefined;
  user: AudioRecorderUser | null | undefined;
  saveAndSend: (msg: LocalChatMessage) => void;
  patchMessage?: (id: string, patch: Record<string, unknown>) => void;
  onShortRecord?: () => void;
}

export interface AudioRecorderApi {
  isRecording: boolean;
  recordingDuration: number;
  startRecord: () => Promise<boolean>;
  stopAndSendRecord: () => void;
  cancelRecord: () => void;
  stopRecordForTranscribe: () => Promise<string | null>;
  audioRecorder: ReturnType<typeof useExpoAudioRecorder>;
}

export function useAudioRecorder({
  targetId,
  user,
  saveAndSend,
  patchMessage,
  onShortRecord,
}: AudioRecorderOptions): AudioRecorderApi {
  const [isRecording, setIsRecording] = useState(false);
  const [recordingDuration, setRecordingDuration] = useState(0);
  const { ownerKey, isOwnerKeyCurrent } = useOwnerKey();

  const recordStartTimeRef = useRef(0);
  const recordIntentActiveRef = useRef(false);
  const recordSessionIdRef = useRef(0);
  const durationTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const recorder = useExpoAudioRecorder(AUDIO_OPTIONS);

  const clearDurationTimer = useCallback(() => {
    if (durationTimerRef.current) {
      clearInterval(durationTimerRef.current);
      durationTimerRef.current = null;
    }
  }, []);

  const startDurationTimer = useCallback(() => {
    clearDurationTimer();
    setRecordingDuration(0);
    durationTimerRef.current = setInterval(() => {
      if (!recordStartTimeRef.current) return;
      setRecordingDuration(Math.floor((Date.now() - recordStartTimeRef.current) / 1000));
    }, 200);
  }, [clearDurationTimer]);

  const resetAudioSession = useCallback(() => {
    if (!isRtcCallActive() && typeof setAudioModeAsync === 'function') {
      setAudioModeAsync(buildAudioMode(false)).catch(() => {});
    }
  }, []);

  // 卸载时中止可能挂起的录音会话，仅当没有活跃的 Agora RTC 通话才复位 allowsRecording
  useEffect(() => {
    return () => {
      recordSessionIdRef.current += 1;
      clearDurationTimer();
      try {
        if (recordStartTimeRef.current) {
          void recorder.stop();
        }
      } catch {}
      recordStartTimeRef.current = 0;
      recordIntentActiveRef.current = false;
      resetAudioSession();
    };
  }, [clearDurationTimer, recorder, resetAudioSession]);

  const startRecord = useCallback(async (): Promise<boolean> => {
    const sessionId = ++recordSessionIdRef.current;
    try {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
      recordStartTimeRef.current = 0;
      recordIntentActiveRef.current = true;

      // 延迟到用户真正按住说话时再申请麦克风权限并开启录音会话，避免刚进聊天室就弹权限弹窗
      const perm = await requestRecordingPermissionsAsync();
      if (sessionId !== recordSessionIdRef.current) return false;
      if (!perm?.granted) {
        recordIntentActiveRef.current = false;
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
        Alert.alert('需要麦克风权限', '请在系统设置中允许 Sync 访问麦克风后再发送语音消息。', [
          { text: '取消', style: 'cancel' },
          { text: '前往设置', onPress: () => void Linking.openSettings() },
        ]);
        return false;
      }

      if (typeof setAudioModeAsync === 'function') {
        await setAudioModeAsync(buildAudioMode(true));
        if (Platform.OS === 'ios') {
          await new Promise((resolve) => setTimeout(resolve, 40));
        }
      }

      if (sessionId !== recordSessionIdRef.current) {
        recordIntentActiveRef.current = false;
        resetAudioSession();
        return false;
      }

      await recorder.prepareToRecordAsync();
      if (sessionId !== recordSessionIdRef.current) {
        recordIntentActiveRef.current = false;
        resetAudioSession();
        return false;
      }

      recordStartTimeRef.current = Date.now();
      recorder.record();

      setIsRecording(true);
      startDurationTimer();
      return true;
    } catch (e) {
      if (sessionId !== recordSessionIdRef.current) return false;
      console.warn('录音引擎启动失败:', e);
      recordStartTimeRef.current = 0;
      recordIntentActiveRef.current = false;
      setIsRecording(false);
      clearDurationTimer();
      resetAudioSession();
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      return false;
    }
  }, [recorder, startDurationTimer, clearDurationTimer, resetAudioSession]);

  const stopAndSendRecord = useCallback(() => {
    recordSessionIdRef.current += 1;
    const uid = user?.id;
    const tid = targetId;
    const hadIntent = recordIntentActiveRef.current;
    recordIntentActiveRef.current = false;
    if (!uid || !tid || !recordStartTimeRef.current) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      resetAudioSession();
      if (hadIntent) {
        onShortRecord?.();
      }
      return;
    }

    const durationSec = Math.min(60, Math.round((Date.now() - recordStartTimeRef.current) / 1000));
    recordStartTimeRef.current = 0;
    const ownerKeySnapshot = ownerKey;

    setIsRecording(false);
    setRecordingDuration(0);
    clearDurationTimer();

    void (async () => {
      try {
        try {
          await recorder.stop();
        } catch {}
        // 录音完成后立即复位 AVAudioSession，避免后续全屏视频/影院音量偏小或走错通道
        resetAudioSession();
        if (!isOwnerKeyCurrent(ownerKeySnapshot)) return;

        const tempUri = recorder.uri;
        if (durationSec < 1 || !tempUri) {
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
          onShortRecord?.();
          return;
        }

        const msgId = Crypto.randomUUID();
        const localUri = await persistMedia(tempUri, msgId, 'audio');
        if (!isOwnerKeyCurrent(ownerKeySnapshot)) return;
        const stableUploadUri = localUri || tempUri;

        saveAndSend({
          id: msgId,
          type: 'audio',
          mediaUrl: stableUploadUri,
          localUri: stableUploadUri,
          duration: durationSec,
          isMe: true,
          status: 'sending',
          timestamp: Date.now(),
        });
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);

        const audioResult = await uploadMediaFile(stableUploadUri, 'audio', uid);
        if (!isOwnerKeyCurrent(ownerKeySnapshot)) return;
        if (!audioResult?.path) {
          console.warn('离线/语音上传失败，已标记为待重发');
          patchMessage?.(msgId, { status: 'failed' });
          return;
        }

        // 先落盘远端路径，若发送阶段断网，手动重发时无需重复上传音频文件
        patchMessage?.(msgId, { remotePath: audioResult.path });

        const sent = await sendAgoraChatMessage(uid, tid, {
          clientMsgId: msgId,
          type: 'audio',
          mediaUrl: audioResult.path,
          duration: durationSec,
        });
        if (!isOwnerKeyCurrent(ownerKeySnapshot)) return;

        if (!sent.ok) {
          console.warn('语音消息发送失败，已标记为待重发:', sent.error);
          patchMessage?.(msgId, { status: 'failed' });
          return;
        }

        const finalId = sent.msgId || msgId;
        const sandboxUri =
          (finalId !== msgId && stableUploadUri
            ? await persistMedia(stableUploadUri, finalId, 'audio')
            : null) ||
          localUri ||
          (await resolveLocalMedia(finalId, 'audio'));
        if (!isOwnerKeyCurrent(ownerKeySnapshot)) return;
        patchMessage?.(msgId, {
          id: finalId,
          mediaUrl: audioResult.path,
          remotePath: audioResult.path,
          localUri: sandboxUri || stableUploadUri,
          status: 'sent',
        });

        void sendPushNotification(tid, '', '[语音]', {
          type: 'chat',
          targetId: uid,
        });
      } catch (e) {
        console.error('停止录音异常:', e);
        resetAudioSession();
      }
    })();
  }, [recorder, user?.id, targetId, ownerKey, isOwnerKeyCurrent, saveAndSend, patchMessage, clearDurationTimer, resetAudioSession, onShortRecord]);

  const cancelRecord = useCallback(() => {
    recordSessionIdRef.current += 1;
    recordStartTimeRef.current = 0;
    recordIntentActiveRef.current = false;
    setIsRecording(false);
    setRecordingDuration(0);
    clearDurationTimer();
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    void (async () => {
      try {
        await recorder.stop();
      } catch {}
      resetAudioSession();
    })();
  }, [recorder, clearDurationTimer, resetAudioSession]);

  const stopRecordForTranscribe = useCallback(async (): Promise<string | null> => {
    recordSessionIdRef.current += 1;
    const hadStarted = recordStartTimeRef.current > 0;
    recordStartTimeRef.current = 0;
    recordIntentActiveRef.current = false;
    setIsRecording(false);
    setRecordingDuration(0);
    clearDurationTimer();
    try {
      await recorder.stop();
    } catch {}
    resetAudioSession();
    return hadStarted ? (recorder.uri ?? null) : null;
  }, [recorder, clearDurationTimer, resetAudioSession]);

  return {
    isRecording,
    recordingDuration,
    startRecord,
    stopAndSendRecord,
    cancelRecord,
    stopRecordForTranscribe,
    audioRecorder: recorder,
  };
}

export default useAudioRecorder;
// --- END OF FILE src/hooks/chat/useAudioRecorder.ts ---
