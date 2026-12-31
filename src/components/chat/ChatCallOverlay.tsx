import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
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
import { chatColors } from './chatDesign';

export type CallKind = 'audio' | 'video';
export type CallDirection = 'outgoing' | 'incoming';
export type CallOutcome = 'completed' | 'cancelled' | 'missed' | 'declined';

export interface ChatCallOverlayProps {
  visible: boolean;
  initialKind: CallKind;
  direction?: CallDirection;
  peerId?: string;
  peerName: string;
  /** 接听来电时传入由 Convex `calls.getIncomingCall` 提供的信令 ID 与频道名 */
  incomingCallId?: Id<'callSignals'>;
  incomingChannelName?: string;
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
  incomingCallId,
  incomingChannelName,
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

  const [activeCallId, setActiveCallId] = useState<Id<'callSignals'> | null>(null);
  const [remoteUid, setRemoteUid] = useState<number | null>(null);
  const [rtcJoined, setRtcJoined] = useState(false);

  const activeCallIdRef = useRef<Id<'callSignals'> | null>(null);
  const phaseRef = useRef(phase);
  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  // 实时订阅本通通话信令（感知对方接听 / 拒绝 / 挂断）
  const callSignal = useQuery(
    api.calls.getCallById,
    visible && activeCallId ? { callId: activeCallId } : 'skip',
  );

  const enterRtcChannel = useCallback(async (channelName: string, isVideo: boolean) => {
    const ok = await joinAgoraRtcCall({
      channelName,
      isVideo,
      onJoinSuccess: () => {
        setRtcJoined(true);
      },
      onRemoteUserJoined: (uid) => {
        setRemoteUid(uid);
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
    });
    if (!ok) {
      console.warn('⚠️ Agora RTC 引擎未就绪（请使用包含原生 SDK 的最新 Dev Build）');
    }
  }, []);

  // 打开通话界面时初始化状态 & 呼出建房（关闭或新一通外呼前必须重置 activeCallId，防止残留上次已结束信令导致秒挂）
  useEffect(() => {
    if (!visible) {
      activeCallIdRef.current = null;
      const clearTimer = setTimeout(() => {
        setActiveCallId(null);
      }, 0);
      return () => clearTimeout(clearTimer);
    }
    let cancelled = false;

    const initTimer = setTimeout(() => {
      if (cancelled) return;
      setKind(initialKind);
      setPhase(direction === 'incoming' ? 'incoming' : 'calling');
      setOutcome('cancelled');
      setElapsedSec(0);
      setMuted(false);
      setSpeakerOn(initialKind === 'video');
      setCameraOn(true);
      setMinimized(false);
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
      void (async () => {
        try {
          const { callId, channelName } = await convexClient.mutation(api.calls.startCall, {
            calleeId: peerId as Id<'users'>,
            kind: initialKind,
          });
          if (cancelled) return;
          activeCallIdRef.current = callId;
          setActiveCallId(callId);
          void sendPushNotification(
            peerId,
            '',
            initialKind === 'video' ? '邀请你进行视频通话' : '邀请你进行语音通话',
            { type: 'call', callId, channelName, kind: initialKind },
          );
          await enterRtcChannel(channelName, initialKind === 'video');
        } catch (err) {
          console.warn('发起通话失败:', (err as { message?: string } | null)?.message ?? err);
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

  // 响应 Convex 信令变更（对方拒绝、取消或挂断）
  useEffect(() => {
    if (!visible || !callSignal) return;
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
        setOutcome(phase === 'connected' ? 'completed' : 'missed');
        setPhase('ended');
        void leaveAgoraRtcCall();
      }, 0);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [visible, callSignal, phase]);

  // 通话计时
  useEffect(() => {
    if (!visible || phase !== 'connected') return;
    const interval = setInterval(() => {
      setElapsedSec((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(interval);
  }, [visible, phase]);

  if (!visible) return null;

  const initialChar = (peerName || '友').trim().slice(0, 1).toUpperCase();
  const isVideo = kind === 'video';
  const statusText = !RTC_SUPPORTED
    ? 'Expo Go 预览模式暂不支持实时音视频通话，请使用开发版或正式版'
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
              : '未接通'
          : formatCallClock(elapsedSec);

  const handleTransitionToEnded = (nextOutcome: CallOutcome) => {
    haptic.medium();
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
    haptic.success();
    setPhase('connected');
    const cid = activeCallIdRef.current ?? incomingCallId ?? null;
    if (cid && convexClient) {
      convexClient
        .mutation(api.calls.updateCallStatus, { callId: cid, status: 'accepted' })
        .catch(() => {});
    }
    const ch = incomingChannelName ?? callSignal?.channelName;
    if (ch) {
      await enterRtcChannel(ch, kind === 'video');
    }
  };

  const handleReturnToChat = () => {
    haptic.light();
    void leaveAgoraRtcCall();
    onHangup({ kind, durationSec: elapsedSec, outcome });
  };

  // Figma P6.3 最小化悬浮胶囊
  if (minimized && phase !== 'ended') {
    return (
      <View
        pointerEvents="box-none"
        style={[styles.miniHost, { top: Math.max(insets.top + 12, 24) }]}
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
  const avatarBoxBg = isDark ? '#2b394a' : '#dfe8f3';
  const avatarTextColor = isDark ? '#8db7e5' : '#4b6d91';
  const showVideoCanvas = isVideo && (phase === 'calling' || phase === 'connected');

  return (
    <Modal
      visible
      transparent={false}
      animationType="slide"
      onRequestClose={() => {
        if (phase === 'ended') handleReturnToChat();
        else handleTransitionToEnded(phase === 'connected' ? 'completed' : 'cancelled');
      }}
    >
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
            <View style={[styles.audioAvatarBox, { backgroundColor: avatarBoxBg }]}>
              <Text style={[styles.audioAvatarChar, font('500'), { color: avatarTextColor }]}>
                {initialChar}
              </Text>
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
                        setCameraOn((v) => {
                          const next = !v;
                          setRtcCameraEnabled(next);
                          return next;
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
                        setKind('video');
                        setSpeakerOn(true);
                        setRtcSpeakerEnabled(true);
                        setRtcCameraEnabled(true);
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
