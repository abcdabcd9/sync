import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  BackHandler,
  Platform,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQuery } from 'convex/react';

import { api } from '../../../convex/_generated/api';
import type { Id } from '../../../convex/_generated/dataModel';
import { convexClient } from '../../services/convex';
import {
  enableRtcRemoteVideoSubscription,
  getAgoraRtcSurfaceView,
  isAgoraRtcAvailable,
  joinAgoraRtcCall,
  leaveAgoraRtcCall,
  setRtcCameraEnabled,
  setRtcMicMuted,
  setRtcSpeakerEnabled,
  switchRtcCamera,
} from '../../services/agoraRtc';
import { sendPushNotification } from '../../services/pushService';
import { useAppTheme } from '../../context/ThemeContext';
import { haptic } from '../../constants/haptics';
import GlassSurface from '../ui/GlassSurface';
import { useSharedTypography } from '../ui/sharedTypography';
import ChatAvatar from './ChatAvatar';
import { chatColors } from './chatDesign';

export type CallKind = 'audio' | 'video';
export type CallDirection = 'outgoing' | 'incoming';
export type CallOutcome = 'completed' | 'cancelled' | 'missed' | 'declined' | 'no_answer';

export interface ChatCallOverlayProps {
  visible: boolean;
  initialKind: CallKind;
  direction?: CallDirection;
  peerId?: string;
  peerName: string;
  peerAvatarUrl?: string | null;
  /** 接听来电时传入由 Convex `calls.getIncomingCall` 提供的信令 ID 与频道名 */
  incomingCallId?: Id<'callSignals'>;
  incomingChannelName?: string;
  /** 根布局全局来电使用非 Modal 顶层浮层，避免与其他 Modal（相册/看大图/菜单）冲突导致 iOS 漏接 */
  asOverlay?: boolean;
  onHangup: (summary: { kind: CallKind; durationSec: number; outcome: CallOutcome }) => void;
}

function formatCallClock(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

const RTC_SUPPORTED = isAgoraRtcAvailable();
const SafeRtcSurfaceView = getAgoraRtcSurfaceView();

/**
 * 语音通话 / 视频通话全套交互界面（接入真实 Agora RTC 音视频引擎 + Convex 实时信令）：
 * - 呼出：创建 Convex `callSignals` + 发送推送提醒对方 + 加入 Agora RTC 频道等待对方接听；
 * - 来电：全 App 任意页面自动弹出，点击接听立刻加入同一 RTC 频道并开启真实语音/视频流；
 * - 通话中：真实 `RtcSurfaceView` 远端全屏画面 + 本地右上画中画预览 + 静音/扬声器/摄像头/翻转镜头实时控制。
 */
export default function ChatCallOverlay({
  visible,
  initialKind,
  direction = 'outgoing',
  peerId,
  peerName,
  peerAvatarUrl,
  incomingCallId,
  incomingChannelName,
  asOverlay = false,
  onHangup,
}: ChatCallOverlayProps) {
  const { isDark } = useAppTheme();
  const palette = isDark ? chatColors.dark : chatColors.light;
  const font = useSharedTypography();
  const insets = useSafeAreaInsets();

  const [kind, setKind] = useState<CallKind>(initialKind);
  const [phase, setPhase] = useState<'incoming' | 'calling' | 'connected' | 'ended'>('calling');
  const [outcome, setOutcome] = useState<CallOutcome>('cancelled');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [muted, setMuted] = useState(false);
  const [speakerOn, setSpeakerOn] = useState(false);
  const [cameraOn, setCameraOn] = useState(true);
  const [frontCamera, setFrontCamera] = useState(true);
  const [minimized, setMinimized] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);

  const [activeCallId, setActiveCallId] = useState<Id<'callSignals'> | null>(null);
  const [remoteUid, setRemoteUid] = useState<number | null>(null);
  const [rtcJoined, setRtcJoined] = useState(false);

  const activeCallIdRef = useRef<Id<'callSignals'> | null>(null);
  const phaseRef = useRef(phase);
  const userEndedBeforeStartRef = useRef(false);
  const selfAcceptedCallIdRef = useRef<Id<'callSignals'> | null>(null);
  const acceptingInFlightRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  // 实时订阅本通通话信令（感知对方接听 / 拒绝 / 挂断 / 其他设备已接听）
  const callSignal = useQuery(
    api.calls.getCallById,
    visible && activeCallId ? { callId: activeCallId } : 'skip',
  );

  const enterRtcChannel = useCallback(async (channelName: string, isVideo: boolean): Promise<boolean> => {
    const ok = await joinAgoraRtcCall({
      channelName,
      isVideo,
      onJoinSuccess: () => {
        setRtcJoined(true);
        setReconnecting(false);
      },
      onRemoteUserJoined: (uid) => {
        setRemoteUid(uid);
        setReconnecting(false);
        setPhase((curr) => (curr === 'calling' || curr === 'incoming' ? 'connected' : curr));
      },
      onRemoteUserOffline: () => {
        setRemoteUid(null);
        if (phaseRef.current === 'connected') {
          setOutcome('completed');
          setPhase('ended');
          void leaveAgoraRtcCall();
        }
      },
      onConnectionStateChanged: (isReconn) => {
        setReconnecting(isReconn);
      },
      onError: (_code, msg) => {
        console.warn('⚠️ Agora RTC 运行错误:', msg);
      },
    });
    if (!ok) {
      console.warn('⚠️ Agora RTC 引擎未就绪（请检查麦克风/摄像头权限或使用 Dev Build）');
    }
    return ok;
  }, []);

  // 打开通话界面时初始化状态 & 呼出建房（关闭时提前复位 phase，防止二次呼出闪现上次 'ended' 画面）
  useEffect(() => {
    if (!visible) {
      activeCallIdRef.current = null;
      userEndedBeforeStartRef.current = false;
      phaseRef.current = direction === 'incoming' ? 'incoming' : 'calling';
      const clearTimer = setTimeout(() => {
        setActiveCallId(null);
        setPhase(direction === 'incoming' ? 'incoming' : 'calling');
        setFrontCamera(true);
      }, 0);
      return () => clearTimeout(clearTimer);
    }
    let cancelled = false;
    userEndedBeforeStartRef.current = false;
    phaseRef.current = direction === 'incoming' ? 'incoming' : 'calling';

    const initTimer = setTimeout(() => {
      if (cancelled) return;
      setKind(initialKind);
      setPhase(direction === 'incoming' ? 'incoming' : 'calling');
      setOutcome('cancelled');
      setElapsedSec(0);
      setMuted(false);
      setSpeakerOn(initialKind === 'video');
      setCameraOn(true);
      setFrontCamera(true);
      setMinimized(false);
      setReconnecting(false);
      setRemoteUid(null);
      setRtcJoined(false);
      if (direction === 'outgoing') {
        activeCallIdRef.current = null;
        setActiveCallId(null);
      }
    }, 0);

    if (direction === 'incoming' && incomingCallId) {
      activeCallIdRef.current = incomingCallId;
      setTimeout(() => {
        if (!cancelled) setActiveCallId(incomingCallId);
      }, 0);
    } else if (direction === 'outgoing' && peerId && convexClient) {
      if (!RTC_SUPPORTED) {
        return () => {
          cancelled = true;
          clearTimeout(initTimer);
        };
      }
      if (!convexClient.connectionState().isWebSocketConnected) {
        const offlineTimer = setTimeout(() => {
          if (cancelled) return;
          setOutcome('cancelled');
          setPhase('ended');
          Alert.alert('无法发起通话', '当前处于离线状态，请检查网络连接后重试。');
        }, 0);
        return () => {
          cancelled = true;
          clearTimeout(initTimer);
          clearTimeout(offlineTimer);
        };
      }
      void (async () => {
        try {
          const { callId, channelName } = await Promise.race([
            convexClient.mutation(api.calls.startCall, {
              calleeId: peerId as Id<'users'>,
              kind: initialKind,
            }),
            new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error('START_CALL_TIMEOUT')), 8000),
            ),
          ]);
          // 若主叫在 startCall 返回前已挂断/退出，立刻撤回服务端振铃信令，避免幽灵来电
          if (cancelled || userEndedBeforeStartRef.current || phaseRef.current === 'ended') {
            convexClient
              .mutation(api.calls.updateCallStatus, { callId, status: 'cancelled' })
              .catch(() => {});
            return;
          }
          activeCallIdRef.current = callId;
          setActiveCallId(callId);
          void sendPushNotification(
            peerId,
            '',
            initialKind === 'video' ? '邀请你进行视频通话' : '邀请你进行语音通话',
            { type: 'call', callId, channelName, kind: initialKind },
          );
          const joined = await enterRtcChannel(channelName, initialKind === 'video');
          if (!joined && !cancelled && (phaseRef.current as string) !== 'ended') {
            convexClient
              .mutation(api.calls.updateCallStatus, { callId, status: 'cancelled' })
              .catch(() => {});
            setOutcome('cancelled');
            setPhase('ended');
            Alert.alert('无法发起通话', '请检查麦克风/摄像头权限或网络状态后重试。');
          }
        } catch (err) {
          console.warn('发起通话失败:', (err as { message?: string } | null)?.message ?? err);
          if (!cancelled && phaseRef.current !== 'ended') {
            setOutcome('cancelled');
            setPhase('ended');
            Alert.alert('无法发起通话', '网络连接超时，请稍后重试。');
          }
        }
      })();
    }

    return () => {
      cancelled = true;
      clearTimeout(initTimer);
      void leaveAgoraRtcCall();
      const cid = activeCallIdRef.current;
      if (cid && convexClient && (phaseRef.current === 'calling' || phaseRef.current === 'connected')) {
        convexClient
          .mutation(api.calls.updateCallStatus, {
            callId: cid,
            status: phaseRef.current === 'connected' ? 'ended' : 'cancelled',
          })
          .catch(() => {});
      }
    };
  }, [visible, initialKind, direction, peerId, incomingCallId, enterRtcChannel]);

  // 响应 Convex 信令变更（对方拒绝/取消/挂断、他端已接听、未接来电取消自动收起、通话中语音升视频）
  useEffect(() => {
    if (!visible || !callSignal) return;
    // 通话中对方开启视频：本端自动启用远端视频流订阅并切换视频画布（本端摄像头默认关闭由用户自选开启）
    if (callSignal.kind === 'video' && kind === 'audio' && phase === 'connected') {
      const t = setTimeout(() => {
        enableRtcRemoteVideoSubscription();
        setRtcSpeakerEnabled(true);
        setSpeakerOn(true);
        setCameraOn(false);
        setKind('video');
      }, 0);
      return () => clearTimeout(t);
    }
    // 被叫多端在线时，另一台设备已接听：本端立刻静默收起来电页，避免双端同时入房
    // 严格排除本机自己刚发起接听的来电（防止 enterRtcChannel 等待权限/令牌期间误自毁挂断）
    if (
      direction === 'incoming' &&
      phase === 'incoming' &&
      callSignal.status === 'accepted' &&
      selfAcceptedCallIdRef.current !== callSignal._id
    ) {
      const t = setTimeout(() => {
        void leaveAgoraRtcCall();
        onHangup({ kind, durationSec: 0, outcome: 'cancelled' });
      }, 0);
      return () => clearTimeout(t);
    }
    if (callSignal.status === 'declined' && phase !== 'ended') {
      const t = setTimeout(() => {
        setOutcome('declined');
        setPhase('ended');
        void leaveAgoraRtcCall();
      }, 0);
      return () => clearTimeout(t);
    }
    if ((callSignal.status === 'cancelled' || callSignal.status === 'ended') && phase !== 'ended') {
      const t = setTimeout(() => {
        void leaveAgoraRtcCall();
        // 全局来电浮层未接听时主叫取消/45秒超时：直接自动收起，不阻挡当前首页/影院界面
        if (direction === 'incoming' && phase === 'incoming') {
          onHangup({ kind, durationSec: 0, outcome: 'missed' });
          return;
        }
        // 主叫 45s 无人接听超时标记为 no_answer（己方气泡显示「对方未接听」而非左侧「未接来电」）
        setOutcome(phase === 'connected' ? 'completed' : direction === 'outgoing' ? 'no_answer' : 'missed');
        setPhase('ended');
      }, 0);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [visible, callSignal, phase, direction, kind, onHangup]);

  // 通话计时
  useEffect(() => {
    if (!visible || phase !== 'connected') return;
    const interval = setInterval(() => {
      setElapsedSec((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(interval);
  }, [visible, phase]);

  // 非 Modal 顶层浮层模式下接管 Android 硬件返回键
  useEffect(() => {
    if (!visible || !asOverlay || minimized) return undefined;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (phaseRef.current === 'ended') {
        void leaveAgoraRtcCall();
        onHangup({ kind, durationSec: elapsedSec, outcome });
      } else {
        setMinimized(true);
      }
      return true;
    });
    return () => sub.remove();
  }, [visible, asOverlay, minimized, kind, elapsedSec, outcome, onHangup]);

  if (!visible) return null;

  const isVideo = kind === 'video';
  const statusText = !RTC_SUPPORTED
    ? 'Expo Go 预览模式暂不支持实时音视频通话，请使用开发版或正式版'
    : reconnecting && phase === 'connected'
      ? '网络切换中，正在重连…'
      : phase === 'incoming'
        ? isVideo
          ? '视频通话邀请'
          : '语音通话邀请'
        : phase === 'calling'
          ? '正在等待对方接受邀请…'
          : phase === 'ended'
            ? outcome === 'completed'
              ? '通话已结束'
              : outcome === 'declined'
                ? '已拒绝通话'
                : outcome === 'no_answer'
                  ? '对方未接听'
                  : '未接通'
            : formatCallClock(elapsedSec);

  const handleTransitionToEnded = (nextOutcome: CallOutcome) => {
    haptic.medium();
    userEndedBeforeStartRef.current = true;
    setMinimized(false);
    setOutcome(nextOutcome);
    setPhase('ended');
    void leaveAgoraRtcCall();
    const cid = activeCallIdRef.current;
    if (cid && convexClient) {
      const nextSignalStatus =
        nextOutcome === 'declined'
          ? 'declined'
          : nextOutcome === 'cancelled'
            ? 'cancelled'
            : 'ended';
      convexClient
        .mutation(api.calls.updateCallStatus, { callId: cid, status: nextSignalStatus })
        .catch(() => {});
    }
  };

  const handleAcceptIncoming = async () => {
    const isCallEnded = () => phaseRef.current === 'ended';
    if (acceptingInFlightRef.current || isCallEnded()) return;
    if (!RTC_SUPPORTED) {
      Alert.alert('当前环境不支持通话', 'Expo Go 预览模式不包含原生音视频引擎，请使用开发版或正式版接听。');
      handleTransitionToEnded('declined');
      return;
    }
    if (!convexClient?.connectionState().isWebSocketConnected) {
      Alert.alert('网络已断开', '当前处于离线状态，无法接听通话。');
      return;
    }
    acceptingInFlightRef.current = true;
    haptic.success();
    const cid = activeCallIdRef.current ?? incomingCallId ?? null;
    // 在调用 updateCallStatus 之前先标记本机接听，彻底防止服务端推送 accepted 触发「他端已接听」误挂断
    if (cid) selfAcceptedCallIdRef.current = cid;
    try {
      if (cid && convexClient) {
        let timer: ReturnType<typeof setTimeout> | null = null;
        try {
          await Promise.race([
            convexClient.mutation(api.calls.updateCallStatus, { callId: cid, status: 'accepted' }),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(new Error('ACCEPT_TIMEOUT')), 8000);
            }),
          ]);
        } catch {
          if (mountedRef.current && !isCallEnded()) {
            setOutcome('missed');
            setPhase('ended');
          }
          return;
        } finally {
          if (timer) clearTimeout(timer);
        }
      }
      if (!mountedRef.current || isCallEnded()) {
        return;
      }
      const ch = incomingChannelName ?? callSignal?.channelName;
      if (ch) {
        const joined = await enterRtcChannel(ch, kind === 'video');
        if (!mountedRef.current || isCallEnded()) {
          void leaveAgoraRtcCall();
          return;
        }
        if (!joined) {
          if (cid && convexClient && convexClient.connectionState().isWebSocketConnected) {
            convexClient.mutation(api.calls.updateCallStatus, { callId: cid, status: 'ended' }).catch(() => {});
          }
          setOutcome('missed');
          setPhase('ended');
          Alert.alert('无法接通', '请检查麦克风/摄像头权限或网络状态后重试。');
          return;
        }
      }
      if (mountedRef.current && !isCallEnded()) {
        setPhase('connected');
      }
    } finally {
      acceptingInFlightRef.current = false;
    }
  };

  const handleReturnToChat = () => {
    haptic.light();
    void leaveAgoraRtcCall();
    onHangup({ kind, durationSec: elapsedSec, outcome });
  };

  // Figma P6.3 最小化悬浮胶囊（置于导航栏下方，避免遮挡聊天室右上角「更多」按钮）
  if (minimized && phase !== 'ended') {
    return (
      <View
        pointerEvents="box-none"
        style={[styles.miniHost, { top: Math.max(insets.top + 64, 72) }]}
      >
        <Pressable
          onPress={() => {
            haptic.light();
            setMinimized(false);
          }}
          accessibilityRole="button"
          accessibilityLabel="展开通话"
          style={({ pressed }) => [pressed && styles.pressed]}
        >
          <GlassSurface dark={isDark} radius={22} style={styles.miniPill}>
            <View style={[styles.miniDot, { backgroundColor: '#34c759' }]} />
            <Ionicons
              name={kind === 'video' ? 'videocam' : 'call'}
              size={16}
              color={palette.accent}
            />
            <Text style={[styles.miniText, font('600'), { color: palette.primaryText }]}>
              {phase === 'connected' ? formatCallClock(elapsedSec) : '呼叫中'}
            </Text>
          </GlassSurface>
        </Pressable>
      </View>
    );
  }

  const remoteCanvasBg = isDark ? '#1e242d' : '#d6dee8';
  const localPreviewBg = isDark ? '#323a46' : '#a9b6c7';
  const showVideoCanvas = isVideo && (phase === 'calling' || phase === 'connected');

  const overlayBody = (
      <View
        style={[
          styles.root,
          { backgroundColor: showVideoCanvas ? remoteCanvasBg : palette.pageBg },
        ]}
      >
        {/* 远端真实视频全屏画面层（Agora RtcSurfaceView，Expo Go 下自动跳过） */}
        {showVideoCanvas && remoteUid !== null && SafeRtcSurfaceView ? (
          <SafeRtcSurfaceView
            style={StyleSheet.absoluteFill}
            canvas={{ uid: remoteUid }}
          />
        ) : null}

        {/* 顶部栏：通话中/呼出时展示最小化按钮 */}
        <View style={[styles.topBar, { paddingTop: Math.max(insets.top + 10, 20) }]}>
          {phase === 'calling' || phase === 'connected' ? (
            <Pressable
              onPress={() => {
                haptic.light();
                setMinimized(true);
              }}
              accessibilityRole="button"
              accessibilityLabel="最小化通话"
              style={({ pressed }) => [pressed && styles.pressed]}
            >
              <GlassSurface dark={isDark} radius={22} style={styles.miniBtn}>
                <Ionicons name="contract-outline" size={20} color={palette.primaryText} />
              </GlassSurface>
            </Pressable>
          ) : (
            <View style={styles.miniBtnSpacer} />
          )}
          <View style={styles.miniBtnSpacer} />
        </View>

        {showVideoCanvas ? (
          <>
            <View style={styles.videoHeaderInfo}>
              <Text style={[styles.peerTitle, font('700'), { color: remoteUid !== null ? '#ffffff' : palette.primaryText }]}>
                {peerName || '好友'}
              </Text>
              <Text style={[styles.statusLabel, font('400'), { color: remoteUid !== null ? 'rgba(255,255,255,0.84)' : palette.secondaryText }]}>
                {statusText}
              </Text>
            </View>

            {/* 右上本地画面预览小窗（104×144, radius 18） */}
            <View
              style={[
                styles.localPreview,
                {
                  top: Math.max(insets.top + 74, 118),
                  backgroundColor: localPreviewBg,
                },
              ]}
            >
              {cameraOn && rtcJoined && SafeRtcSurfaceView ? (
                <SafeRtcSurfaceView
                  style={StyleSheet.absoluteFill}
                  zOrderMediaOverlay
                  canvas={{ uid: 0 }}
                />
              ) : (
                <>
                  <Ionicons
                    name={cameraOn ? 'person' : 'videocam-off'}
                    size={34}
                    color="rgba(255,255,255,0.88)"
                  />
                  <Text style={[styles.localPreviewNote, font('500')]}>
                    {cameraOn ? (frontCamera ? '前置' : '后置') : '摄像头已关'}
                  </Text>
                </>
              )}
            </View>

            {remoteUid === null ? (
              <View style={styles.remoteCenterPlaceholder} pointerEvents="none">
                <Ionicons
                  name="videocam-outline"
                  size={64}
                  color={isDark ? 'rgba(255,255,255,0.24)' : 'rgba(92,110,132,0.45)'}
                />
              </View>
            ) : (
              <View style={styles.remoteCenterPlaceholder} pointerEvents="none" />
            )}
          </>
        ) : (
          <View style={styles.audioCenter}>
            <View style={styles.audioAvatarWrap}>
              <ChatAvatar
                seed={peerId || peerName || 'peer'}
                cacheEntityId={peerId ?? null}
                name={peerName || '好友'}
                avatarUrl={peerAvatarUrl}
                size={112}
                radius={28}
                dark={isDark}
              />
            </View>
            <Text style={[styles.peerTitle, font('700'), { color: palette.primaryText }]}>
              {peerName || '好友'}
            </Text>
            <Text style={[styles.statusLabel, font('400'), { color: palette.secondaryText }]}>
              {statusText}
            </Text>
            {phase === 'ended' && (
              <Text style={[styles.endedDurationLabel, font('400'), { color: palette.mutedText }]}>
                {elapsedSec > 0 ? `通话时长 ${formatCallClock(elapsedSec)}` : '对方未接听或已取消'}
              </Text>
            )}
          </View>
        )}

        {phase === 'incoming' ? (
          <View style={[styles.incomingControlsWrap, { paddingBottom: Math.max(insets.bottom + 40, 52) }]}>
            <View style={styles.incomingAction}>
              <Pressable
                onPress={() => handleTransitionToEnded('declined')}
                accessibilityRole="button"
                accessibilityLabel="拒绝通话"
                style={({ pressed }) => [styles.hangupCircle, pressed && styles.pressed]}
              >
                <Ionicons
                  name="call"
                  size={28}
                  color="#ffffff"
                  style={{ transform: [{ rotate: '135deg' }] }}
                />
              </Pressable>
              <Text style={[styles.controlLabel, font('500'), { color: palette.primaryText }]}>
                拒绝
              </Text>
            </View>

            <View style={styles.incomingAction}>
              <Pressable
                onPress={() => {
                  void handleAcceptIncoming();
                }}
                accessibilityRole="button"
                accessibilityLabel="接听通话"
                style={({ pressed }) => [styles.acceptCircle, pressed && styles.pressed]}
              >
                <Ionicons name={isVideo ? 'videocam' : 'call'} size={28} color="#ffffff" />
              </Pressable>
              <Text style={[styles.controlLabel, font('500'), { color: palette.primaryText }]}>
                接听
              </Text>
            </View>
          </View>
        ) : phase === 'ended' ? (
          <View style={[styles.endedFooter, { paddingBottom: Math.max(insets.bottom + 36, 48) }]}>
            <Pressable
              onPress={handleReturnToChat}
              accessibilityRole="button"
              accessibilityLabel="返回聊天"
              style={({ pressed }) => [pressed && styles.pressed]}
            >
              <GlassSurface dark={isDark} radius={26} style={styles.returnChatBtn}>
                <Text style={[styles.returnChatText, font('600'), { color: palette.primaryText }]}>
                  返回聊天
                </Text>
              </GlassSurface>
            </Pressable>
          </View>
        ) : (
          <View style={[styles.controlsWrap, { paddingBottom: Math.max(insets.bottom + 28, 40) }]}>
            <View style={styles.controlRow}>
              <View style={styles.controlItem}>
                <Pressable
                  onPress={() => {
                    haptic.selection();
                    setMuted((v) => {
                      const next = !v;
                      setRtcMicMuted(next);
                      return next;
                    });
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={muted ? '取消静音' : '静音'}
                  style={({ pressed }) => [pressed && styles.pressed]}
                >
                  <GlassSurface
                    dark={isDark}
                    radius={32}
                    style={[
                      styles.controlCircle,
                      muted && { backgroundColor: palette.primaryText },
                    ]}
                  >
                    <Ionicons
                      name={muted ? 'mic-off' : 'mic-outline'}
                      size={26}
                      color={muted ? palette.pageBg : palette.primaryText}
                    />
                  </GlassSurface>
                </Pressable>
                <Text style={[styles.controlLabel, font('400'), { color: remoteUid !== null && isVideo ? '#ffffff' : palette.primaryText }]}>
                  {muted ? '已静音' : '静音'}
                </Text>
              </View>

              {isVideo ? (
                <>
                  <View style={styles.controlItem}>
                    <Pressable
                      onPress={() => {
                        haptic.selection();
                        const next = !cameraOn;
                        void setRtcCameraEnabled(next).then((ok) => {
                          if (ok) {
                            setCameraOn(next);
                          } else if (next) {
                            Alert.alert('需要摄像头权限', '请在系统设置中允许 Sync 访问摄像头。');
                          }
                        });
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={cameraOn ? '关闭摄像头' : '开启摄像头'}
                      style={({ pressed }) => [pressed && styles.pressed]}
                    >
                      <GlassSurface
                        dark={isDark}
                        radius={32}
                        style={[
                          styles.controlCircle,
                          !cameraOn && { backgroundColor: palette.primaryText },
                        ]}
                      >
                        <Ionicons
                          name={cameraOn ? 'videocam-outline' : 'videocam-off'}
                          size={26}
                          color={!cameraOn ? palette.pageBg : palette.primaryText}
                        />
                      </GlassSurface>
                    </Pressable>
                    <Text style={[styles.controlLabel, font('400'), { color: remoteUid !== null ? '#ffffff' : palette.primaryText }]}>
                      {cameraOn ? '摄像头' : '已关闭'}
                    </Text>
                  </View>

                  <View style={styles.controlItem}>
                    <Pressable
                      onPress={() => {
                        haptic.light();
                        switchRtcCamera();
                        setFrontCamera((v) => !v);
                      }}
                      accessibilityRole="button"
                      accessibilityLabel="翻转镜头"
                      style={({ pressed }) => [pressed && styles.pressed]}
                    >
                      <GlassSurface dark={isDark} radius={32} style={styles.controlCircle}>
                        <Ionicons
                          name="camera-reverse-outline"
                          size={26}
                          color={palette.primaryText}
                        />
                      </GlassSurface>
                    </Pressable>
                    <Text style={[styles.controlLabel, font('400'), { color: remoteUid !== null ? '#ffffff' : palette.primaryText }]}>
                      翻转镜头
                    </Text>
                  </View>
                </>
              ) : (
                <>
                  <View style={styles.controlItem}>
                    <Pressable
                      onPress={() => {
                        haptic.selection();
                        setSpeakerOn((v) => {
                          const next = !v;
                          setRtcSpeakerEnabled(next);
                          return next;
                        });
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={speakerOn ? '关闭扬声器' : '开启扬声器'}
                      style={({ pressed }) => [pressed && styles.pressed]}
                    >
                      <GlassSurface
                        dark={isDark}
                        radius={32}
                        style={[
                          styles.controlCircle,
                          speakerOn && { backgroundColor: palette.primaryText },
                        ]}
                      >
                        <Ionicons
                          name={speakerOn ? 'volume-high' : 'volume-medium-outline'}
                          size={26}
                          color={speakerOn ? palette.pageBg : palette.primaryText}
                        />
                      </GlassSurface>
                    </Pressable>
                    <Text style={[styles.controlLabel, font('400'), { color: palette.primaryText }]}>
                      扬声器
                    </Text>
                  </View>

                  <View style={styles.controlItem}>
                    <Pressable
                      onPress={() => {
                        haptic.light();
                        void setRtcCameraEnabled(true).then((ok) => {
                          if (!ok) {
                            Alert.alert('需要摄像头权限', '请在系统设置中允许 Sync 访问摄像头后再切换视频通话。');
                            return;
                          }
                          setKind('video');
                          setCameraOn(true);
                          setSpeakerOn(true);
                          setRtcSpeakerEnabled(true);
                          const cid = activeCallIdRef.current;
                          if (cid && convexClient) {
                            convexClient
                              .mutation(api.calls.upgradeCallToVideo, { callId: cid })
                              .catch(() => {});
                          }
                        });
                      }}
                      accessibilityRole="button"
                      accessibilityLabel="切换视频通话"
                      style={({ pressed }) => [pressed && styles.pressed]}
                    >
                      <GlassSurface dark={isDark} radius={32} style={styles.controlCircle}>
                        <Ionicons name="videocam-outline" size={26} color={palette.primaryText} />
                      </GlassSurface>
                    </Pressable>
                    <Text style={[styles.controlLabel, font('400'), { color: palette.primaryText }]}>
                      视频通话
                    </Text>
                  </View>
                </>
              )}
            </View>

            <View style={styles.hangupWrap}>
              <Pressable
                onPress={() =>
                  handleTransitionToEnded(phase === 'connected' ? 'completed' : 'cancelled')
                }
                accessibilityRole="button"
                accessibilityLabel="挂断"
                style={({ pressed }) => [styles.hangupCircle, pressed && styles.pressed]}
              >
                <Ionicons
                  name="call"
                  size={28}
                  color="#ffffff"
                  style={{ transform: [{ rotate: '135deg' }] }}
                />
              </Pressable>
              <Text style={[styles.controlLabel, font('400'), { color: remoteUid !== null && isVideo ? '#ffffff' : palette.primaryText }]}>
                挂断
              </Text>
            </View>
          </View>
        )}
      </View>
  );

  if (asOverlay) {
    return (
      <View style={[StyleSheet.absoluteFill, { zIndex: 99999, elevation: 99999 }]}>
        {overlayBody}
      </View>
    );
  }

  return (
    <Modal
      visible
      transparent={false}
      animationType="slide"
      statusBarTranslucent
      navigationBarTranslucent
      supportedOrientations={['portrait', 'landscape', 'landscape-left', 'landscape-right']}
      onRequestClose={() => {
        if (phase === 'ended') handleReturnToChat();
        else handleTransitionToEnded(phase === 'connected' ? 'completed' : 'cancelled');
      }}
    >
      {overlayBody}
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    justifyContent: 'space-between',
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    zIndex: 10,
  },
  miniBtn: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  miniBtnSpacer: { width: 44, height: 44 },
  audioCenter: {
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: -40,
  },
  audioAvatarWrap: {
    marginBottom: 22,
  },
  audioAvatarBox: {
    width: 112,
    height: 112,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 22,
  },
  audioAvatarChar: {
    fontSize: 44,
    lineHeight: 52,
  },
  videoHeaderInfo: {
    alignItems: 'center',
    marginTop: 8,
    zIndex: 10,
  },
  peerTitle: {
    fontSize: 32,
    lineHeight: 40,
  },
  statusLabel: {
    fontSize: 15,
    lineHeight: 22,
    marginTop: 6,
    fontVariant: ['tabular-nums'],
  },
  endedDurationLabel: {
    fontSize: 14,
    lineHeight: 20,
    marginTop: 8,
    fontVariant: ['tabular-nums'],
  },
  localPreview: {
    position: 'absolute',
    right: 20,
    width: 104,
    height: 144,
    borderRadius: 18,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    zIndex: 12,
  },
  localPreviewNote: {
    color: 'rgba(255,255,255,0.88)',
    fontSize: 11,
  },
  remoteCenterPlaceholder: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  controlsWrap: {
    paddingHorizontal: 32,
    gap: 28,
    zIndex: 10,
  },
  incomingControlsWrap: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    alignItems: 'center',
    paddingHorizontal: 36,
    zIndex: 10,
  },
  incomingAction: {
    alignItems: 'center',
    gap: 10,
  },
  endedFooter: {
    alignItems: 'center',
    paddingHorizontal: 32,
    zIndex: 10,
  },
  returnChatBtn: {
    height: 52,
    paddingHorizontal: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  returnChatText: {
    fontSize: 16,
  },
  controlRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  controlItem: {
    alignItems: 'center',
    gap: 10,
    minWidth: 72,
  },
  controlCircle: {
    width: 64,
    height: 64,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.1,
    shadowRadius: 16,
    elevation: 5,
  },
  controlLabel: {
    fontSize: 12,
    lineHeight: 16,
  },
  hangupWrap: {
    alignItems: 'center',
    gap: 10,
  },
  hangupCircle: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: '#ff3b30',
    alignItems: 'center',
    justifyContent: 'center',
  },
  acceptCircle: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: '#34c759',
    alignItems: 'center',
    justifyContent: 'center',
  },
  miniHost: {
    position: 'absolute',
    right: 16,
    zIndex: 9999,
  },
  miniPill: {
    height: 44,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.14,
    shadowRadius: 16,
    elevation: 6,
  },
  miniDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  miniText: {
    fontSize: 14,
    fontVariant: ['tabular-nums'],
  },
  pressed: Platform.OS === 'ios' ? { opacity: 0.72 } : {},
});
