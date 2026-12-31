import { PermissionsAndroid, Platform } from 'react-native';
import {
  ChannelProfileType,
  ClientRoleType,
  createAgoraRtcEngine,
  type IRtcEngine,
  type IRtcEngineEventHandler,
} from 'react-native-agora';
import { api } from '../../convex/_generated/api';
import { convexClient } from './convex';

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

export interface JoinRtcCallOptions {
  channelName: string;
  isVideo: boolean;
  onJoinSuccess?: () => void;
  onRemoteUserJoined?: (remoteUid: number) => void;
  onRemoteUserOffline?: (remoteUid: number) => void;
  onError?: (code: number, msg: string) => void;
}

export async function joinAgoraRtcCall(opts: JoinRtcCallOptions): Promise<boolean> {
  if (!convexClient) return false;
  try {
    const granted = await ensureAndroidCallPermissions(opts.isVideo);
    if (!granted) {
      console.warn('⚠️ Android 音视频通话权限未授予');
      return false;
    }
    await leaveAgoraRtcCall();

    const { appId, token, channelName, uid } = await convexClient.action(api.agora.getRtcToken, {
      channelName: opts.channelName,
      uid: 0,
    });

    const engine = createAgoraRtcEngine();
    engine.initialize({
      appId,
      channelProfile: ChannelProfileType.ChannelProfileCommunication,
    });

    const handler: IRtcEngineEventHandler = {
      onJoinChannelSuccess: () => {
        opts.onJoinSuccess?.();
      },
      onUserJoined: (_connection, remoteUid) => {
        opts.onRemoteUserJoined?.(remoteUid);
      },
      onUserOffline: (_connection, remoteUid) => {
        opts.onRemoteUserOffline?.(remoteUid);
      },
      onError: (err, msg) => {
        opts.onError?.(err, msg);
      },
    };
    engine.registerEventHandler(handler);
    engine.enableAudio();
    if (opts.isVideo) {
      engine.enableVideo();
      engine.startPreview();
      engine.setEnableSpeakerphone(true);
    } else {
      engine.disableVideo();
      engine.setEnableSpeakerphone(false);
    }

    engine.joinChannel(token, channelName, uid, {
      clientRoleType: ClientRoleType.ClientRoleBroadcaster,
      autoSubscribeAudio: true,
      autoSubscribeVideo: opts.isVideo,
      publishMicrophoneTrack: true,
      publishCameraTrack: opts.isVideo,
    });

    activeEngine = engine;
    activeHandler = handler;
    return true;
  } catch (e) {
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
  try {
    if (!activeEngine) return;
    if (enabled) {
      activeEngine.enableVideo();
      activeEngine.muteLocalVideoStream(false);
      activeEngine.startPreview();
    } else {
      activeEngine.muteLocalVideoStream(true);
    }
  } catch {}
}

export function switchRtcCamera(): void {
  try {
    activeEngine?.switchCamera();
  } catch {}
}

export async function leaveAgoraRtcCall(): Promise<void> {
  const engine = activeEngine;
  const handler = activeHandler;
  activeEngine = null;
  activeHandler = null;
  if (!engine) return;
  try {
    if (handler) engine.unregisterEventHandler(handler);
    engine.stopPreview();
    engine.leaveChannel();
    engine.release();
  } catch {}
}
