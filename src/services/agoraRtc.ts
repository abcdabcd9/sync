import type { ComponentType } from 'react';
import { DeviceEventEmitter, PermissionsAndroid, Platform, type StyleProp, type ViewStyle } from 'react-native';
import { setAudioModeAsync } from 'expo-audio';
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

async function ensureAndroidCallPermissions(isVideo: boolean): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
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
  try {
    const granted = await ensureAndroidCallPermissions(opts.isVideo);
    if (mySeq !== joinSeq) return false;
    if (!granted) {
      console.warn('⚠️ Android 音视频通话权限未授予');
      return false;
    }
    await releaseCurrentEngine();
    if (mySeq !== joinSeq) return false;

    // 通知后台影院悬浮播放器自动暂停，避免电影原声串入通话麦克风
    DeviceEventEmitter.emit('SYNC_CALL_CONNECTED');

    const { appId, token, channelName, uid } = await convexClient.action(api.agora.getRtcToken, {
      channelName: opts.channelName,
      uid: 0,
    });
    if (mySeq !== joinSeq) return false;

    const engine = rtc.createAgoraRtcEngine();
    createdEngine = engine;
    engine.initialize({
      appId,
      channelProfile: rtc.ChannelProfileType.ChannelProfileCommunication,
    });

    const renewRtcToken = async () => {
      if (!convexClient || activeEngine !== engine || !activeChannelName) return;
      try {
        const refreshed = await convexClient.action(api.agora.getRtcToken, {
          channelName: activeChannelName,
          uid: 0,
        });
        if (activeEngine === engine && refreshed?.token) {
          engine.renewToken(refreshed.token);
        }
      } catch {}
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
    return true;
  } catch (e) {
    if (createdEngine) {
      try {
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

export function setRtcCameraEnabled(enabled: boolean): void {
  const apply = () => {
    try {
      if (!activeEngine) return;
      if (enabled) {
        activeEngine.enableVideo();
        activeEngine.muteLocalVideoStream(false);
        activeEngine.startPreview();
        activeEngine.updateChannelMediaOptions({
          publishCameraTrack: true,
          autoSubscribeVideo: true,
        });
      } else {
        activeEngine.muteLocalVideoStream(true);
        activeEngine.updateChannelMediaOptions({
          publishCameraTrack: false,
        });
      }
    } catch {}
  };

  if (enabled && Platform.OS === 'android') {
    void PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.CAMERA)
      .then((res) => {
        if (res === PermissionsAndroid.RESULTS.GRANTED) apply();
      })
      .catch(() => {});
    return;
  }
  apply();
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
}

export async function leaveAgoraRtcCall(): Promise<void> {
  joinSeq += 1;
  await releaseCurrentEngine();
}
