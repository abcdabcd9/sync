import type { ComponentType } from 'react';
import { DeviceEventEmitter, PermissionsAndroid, Platform, type StyleProp, type ViewStyle } from 'react-native';
import { requestRecordingPermissionsAsync, setAudioModeAsync } from 'expo-audio';
import { Camera } from 'expo-camera';
import type { IRtcEngine, IRtcEngineEventHandler } from 'react-native-agora';
import { api } from '../../convex/_generated/api';
import { convexClient } from './convex';
import { hasNativeModule, isExpoGoRuntime } from './nativeRuntime';

type AgoraRtcModule = typeof import('react-native-agora');

export interface AgoraSurfaceViewProps {
  style?: StyleProp<ViewStyle>;
  zOrderMediaOverlay?: boolean;
  canvas: { uid: number };
}

let cachedRtcModule: AgoraRtcModule | null | undefined;

function loadAgoraRtcModule(): AgoraRtcModule | null {
  if (cachedRtcModule !== undefined) return cachedRtcModule;
  if (isExpoGoRuntime() || !hasNativeModule('AgoraRtcNg')) {
    cachedRtcModule = null;
    return null;
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    cachedRtcModule = require('react-native-agora') as AgoraRtcModule;
  } catch {
    cachedRtcModule = null;
  }
  return cachedRtcModule;
}

/**
 * 当前运行环境是否包含原生 Agora RTC 引擎（Expo Go 自动返回 false 并优雅降级）。
 */
export function isAgoraRtcAvailable(): boolean {
  return loadAgoraRtcModule() !== null;
}

/**
 * 懒加载返回 `RtcSurfaceView` 组件；Expo Go 环境下返回 null（绝不触发原生模块崩溃）。
 */
export function getAgoraRtcSurfaceView(): ComponentType<AgoraSurfaceViewProps> | null {
  const mod = loadAgoraRtcModule();
  if (!mod?.RtcSurfaceView) return null;
  return mod.RtcSurfaceView as unknown as ComponentType<AgoraSurfaceViewProps>;
}

async function ensureCallPermissions(isVideo: boolean): Promise<boolean> {
  if (Platform.OS === 'android') {
    try {
      const perms: (typeof PermissionsAndroid.PERMISSIONS)[keyof typeof PermissionsAndroid.PERMISSIONS][] = [
        PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
      ];
      if (isVideo) {
        perms.push(PermissionsAndroid.PERMISSIONS.CAMERA);
      }
      if (typeof Platform.Version === 'number' && Platform.Version >= 31 && PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT) {
        perms.push(PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT);
      }
      const results = await PermissionsAndroid.requestMultiple(perms);
      const micOk = results[PermissionsAndroid.PERMISSIONS.RECORD_AUDIO] === PermissionsAndroid.RESULTS.GRANTED;
      const camOk = !isVideo || results[PermissionsAndroid.PERMISSIONS.CAMERA] === PermissionsAndroid.RESULTS.GRANTED;
      return micOk && camOk;
    } catch {
      return false;
    }
  }
  if (Platform.OS === 'ios') {
    try {
      const mic = await requestRecordingPermissionsAsync();
      if (!mic.granted) return false;
      if (isVideo) {
        const cam = await Camera.requestCameraPermissionsAsync();
        if (!cam.granted) return false;
      }
      return true;
    } catch {
      return false;
    }
  }
  return true;
}

async function ensureCameraPermission(): Promise<boolean> {
  try {
    if (Platform.OS === 'android') {
      const res = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.CAMERA);
      return res === PermissionsAndroid.RESULTS.GRANTED;
    }
    if (Platform.OS === 'ios') {
      const res = await Camera.requestCameraPermissionsAsync();
      return Boolean(res.granted);
    }
    return true;
  } catch {
    return false;
  }
}

let activeEngine: IRtcEngine | null = null;
let activeHandler: IRtcEngineEventHandler | null = null;
let activeChannelName: string | null = null;
let joinSeq = 0;

/** 当前是否处于活跃或正在建立的 RTC 音视频通话中（供全局来电拦截与录音卸载保护判断） */
export function isRtcCallActive(): boolean {
  return activeEngine !== null;
}

export interface JoinRtcCallOptions {
  channelName: string;
  isVideo: boolean;
  onJoinSuccess?: () => void;
  onRemoteUserJoined?: (remoteUid: number) => void;
  onRemoteUserOffline?: (remoteUid: number) => void;
  onConnectionStateChanged?: (reconnecting: boolean) => void;
  onError?: (code: number, msg: string) => void;
}

export async function joinAgoraRtcCall(opts: JoinRtcCallOptions): Promise<boolean> {
  if (!convexClient) return false;
  const rtc = loadAgoraRtcModule();
  if (!rtc) return false;
  const mySeq = ++joinSeq;
  let createdEngine: IRtcEngine | null = null;
  let createdHandler: IRtcEngineEventHandler | null = null;
  try {
    if (!convexClient.connectionState().isWebSocketConnected) {
      return false;
    }
    const granted = await ensureCallPermissions(opts.isVideo);
    if (mySeq !== joinSeq) return false;
    if (!granted) {
      console.warn('⚠️ 音视频通话权限未授予');
      return false;
    }
    await releaseCurrentEngine();
    if (mySeq !== joinSeq) return false;

    // 通知后台影院悬浮播放器自动暂停，避免电影原声串入通话麦克风
    DeviceEventEmitter.emit('SYNC_CALL_CONNECTED');

    const { appId, token, channelName, uid } = await Promise.race([
      convexClient.action(api.agora.getRtcToken, {
        channelName: opts.channelName,
        uid: 0,
      }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('RTC_TOKEN_TIMEOUT')), 8000)),
    ]);
    if (mySeq !== joinSeq) return false;

    const engine = rtc.createAgoraRtcEngine();
    createdEngine = engine;
    engine.initialize({
      appId,
      channelProfile: rtc.ChannelProfileType.ChannelProfileCommunication,
    });

    let renewInFlight = false;
    const renewRtcToken = async () => {
      if (renewInFlight || !convexClient || activeEngine !== engine || !activeChannelName) return;
      if (!convexClient.connectionState().isWebSocketConnected) return;
      renewInFlight = true;
      let timer: ReturnType<typeof setTimeout> | null = null;
      try {
        const refreshed = await Promise.race([
          convexClient.action(api.agora.getRtcToken, {
            channelName: activeChannelName,
            uid: 0,
          }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('RTC_RENEW_TIMEOUT')), 8000);
          }),
        ]);
        if (activeEngine === engine && refreshed?.token) {
          engine.renewToken(refreshed.token);
        }
      } catch {
        // 断网或超时静默忽略，待声网重连回调再次续签
      } finally {
        if (timer) clearTimeout(timer);
        renewInFlight = false;
      }
    };

    const handler: IRtcEngineEventHandler = {
      onJoinChannelSuccess: () => {
        try {
          engine.setEnableSpeakerphone(opts.isVideo);
        } catch {}
        opts.onJoinSuccess?.();
      },
      onUserJoined: (_connection, remoteUid) => {
        opts.onRemoteUserJoined?.(remoteUid);
      },
      onUserOffline: (_connection, remoteUid) => {
        opts.onRemoteUserOffline?.(remoteUid);
      },
      onTokenPrivilegeWillExpire: () => {
        void renewRtcToken();
      },
      onRequestToken: () => {
        void renewRtcToken();
      },
      onConnectionStateChanged: (_connection, state) => {
        // 4 = ConnectionStateReconnecting, 3 = ConnectionStateConnected
        opts.onConnectionStateChanged?.(Number(state) === 4);
      },
      onConnectionLost: () => {
        opts.onConnectionStateChanged?.(true);
      },
      onError: (err, msg) => {
        opts.onError?.(err, msg);
      },
    };
    engine.registerEventHandler(handler);
    createdHandler = handler;
    engine.enableAudio();
    try {
      engine.setDefaultAudioRouteToSpeakerphone(opts.isVideo);
    } catch {}
    if (opts.isVideo) {
      engine.enableVideo();
      engine.startPreview();
      engine.setEnableSpeakerphone(true);
    } else {
      engine.disableVideo();
      engine.setEnableSpeakerphone(false);
    }

    engine.joinChannel(token, channelName, uid, {
      clientRoleType: rtc.ClientRoleType.ClientRoleBroadcaster,
      autoSubscribeAudio: true,
      autoSubscribeVideo: opts.isVideo,
      publishMicrophoneTrack: true,
      publishCameraTrack: opts.isVideo,
    });

    activeEngine = engine;
    activeHandler = handler;
    activeChannelName = channelName;
    createdEngine = null;
    createdHandler = null;
    return true;
  } catch (e) {
    if (createdEngine) {
      try {
        if (createdHandler) {
          createdEngine.unregisterEventHandler(createdHandler);
        }
        createdEngine.stopPreview();
        createdEngine.leaveChannel();
        createdEngine.release();
      } catch {}
    }
    console.warn('⚠️ Agora RTC 启动失败:', (e as { message?: string } | null)?.message ?? e);
    return false;
  }
}

export function setRtcMicMuted(muted: boolean): void {
  try {
    activeEngine?.muteLocalAudioStream(muted);
  } catch {}
}

export function setRtcSpeakerEnabled(enabled: boolean): void {
  try {
    activeEngine?.setEnableSpeakerphone(enabled);
  } catch {}
}

/** 通话中远端升级为视频时，本端先开启视频解码与订阅（不强行开启本端摄像头） */
export function enableRtcRemoteVideoSubscription(): void {
  try {
    if (!activeEngine) return;
    activeEngine.enableVideo();
    activeEngine.muteLocalVideoStream(true);
    activeEngine.updateChannelMediaOptions({
      autoSubscribeVideo: true,
    });
  } catch {}
}

export async function setRtcCameraEnabled(enabled: boolean): Promise<boolean> {
  const targetEngine = activeEngine;
  if (!targetEngine) return false;
  if (enabled) {
    const granted = await ensureCameraPermission();
    if (!granted) return false;
  }
  try {
    // 权限弹窗等待期间若已挂断或切入另一通纯语音通话，绝不误开新通话摄像头
    if (!activeEngine || activeEngine !== targetEngine) return false;
    if (enabled) {
      targetEngine.enableVideo();
      targetEngine.muteLocalVideoStream(false);
      targetEngine.startPreview();
      targetEngine.updateChannelMediaOptions({
        publishCameraTrack: true,
        autoSubscribeVideo: true,
      });
    } else {
      targetEngine.muteLocalVideoStream(true);
      targetEngine.updateChannelMediaOptions({
        publishCameraTrack: false,
      });
    }
    return true;
  } catch {
    return false;
  }
}

export function switchRtcCamera(): void {
  try {
    activeEngine?.switchCamera();
  } catch {}
}

async function releaseCurrentEngine(): Promise<void> {
  const engine = activeEngine;
  const handler = activeHandler;
  activeEngine = null;
  activeHandler = null;
  activeChannelName = null;
  if (!engine) return;
  try {
    if (handler) engine.unregisterEventHandler(handler);
    engine.stopPreview();
    engine.leaveChannel();
    engine.release();
  } catch {}
  // 恢复全局媒体播放音频模式，防止通话结束后 iOS 影院/语音消息卡在听筒低音量模式
  setAudioModeAsync({
    playsInSilentMode: true,
    shouldPlayInBackground: true,
    interruptionMode: 'mixWithOthers',
    shouldRouteThroughEarpiece: false,
    allowsRecording: false,
  }).catch(() => {});
  // 通知影院全局播放器通话已结束，按需恢复被通话暂停的观影
  DeviceEventEmitter.emit('SYNC_CALL_ENDED');
}

export async function leaveAgoraRtcCall(): Promise<void> {
  joinSeq += 1;
  await releaseCurrentEngine();
}
