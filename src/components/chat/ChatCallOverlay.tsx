import React, { useEffect, useState } from 'react';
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
  peerName: string;
  onHangup: (summary: { kind: CallKind; durationSec: number; outcome: CallOutcome }) => void;
}

function formatCallClock(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * 语音通话 / 视频通话全套交互界面（完整还原 Figma `Chat P5` + `Chat P6.3`）：
 * - `311:8029` / `311:8113` 语音/视频呼出
 * - `311:8057` / `311:8141` 语音/视频来电（拒绝 + 接听）
 * - `311:8085` / `311:8169` / `311:8197` 语音/视频通话中 & 视频关闭
 * - `323:1891` / `323:1913` / `323:1937` / `323:1993` 静音与悬浮最小化
 * - `311:8225` / `323:2049` 通话已结束 / 未接通态 + 「返回聊天」按钮
 */
export default function ChatCallOverlay({
  visible,
  initialKind,
  direction = 'outgoing',
  peerName,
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

  useEffect(() => {
    if (!visible) return;
    const initTimer = setTimeout(() => {
      setKind(initialKind);
      setPhase(direction === 'incoming' ? 'incoming' : 'calling');
      setOutcome('cancelled');
      setElapsedSec(0);
      setMuted(false);
      setSpeakerOn(initialKind === 'video');
      setCameraOn(true);
      setMinimized(false);
    }, 0);

    // 呼出模式：1.8s 后进入通话计时预览（实时音视频信令接入后替换为信令事件）
    const connectTimer =
      direction === 'outgoing'
        ? setTimeout(() => {
            setPhase((curr) => (curr === 'calling' ? 'connected' : curr));
          }, 1800)
        : null;

    return () => {
      clearTimeout(initTimer);
      if (connectTimer) clearTimeout(connectTimer);
    };
  }, [visible, initialKind, direction]);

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
  const statusText =
    phase === 'incoming'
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
  };

  const handleReturnToChat = () => {
    haptic.light();
    onHangup({ kind, durationSec: elapsedSec, outcome });
  };

  // Figma P6.3 最小化悬浮胶囊（`323:1937` / `323:1993`）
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
            {/* 视频通话居中大标题与计时（Figma `311:8169`） */}
            <View style={styles.videoHeaderInfo}>
              <Text style={[styles.peerTitle, font('700'), { color: palette.primaryText }]}>
                {peerName || '好友'}
              </Text>
              <Text style={[styles.statusLabel, font('400'), { color: palette.secondaryText }]}>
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
              <Ionicons
                name={cameraOn ? 'person' : 'videocam-off'}
                size={34}
                color="rgba(255,255,255,0.88)"
              />
              {!cameraOn ? (
                <Text style={[styles.localPreviewNote, font('500')]}>摄像头已关</Text>
              ) : (
                <Text style={[styles.localPreviewNote, font('400')]}>
                  {frontCamera ? '前置' : '后置'}
                </Text>
              )}
            </View>

            {/* 画面中央远端占位图标 */}
            <View style={styles.remoteCenterPlaceholder} pointerEvents="none">
              <Ionicons
                name="videocam-outline"
                size={64}
                color={isDark ? 'rgba(255,255,255,0.24)' : 'rgba(92,110,132,0.45)'}
              />
            </View>
          </>
        ) : (
          /* 语音通话 / 来电 / 通话结束居中大头像 + 昵称 + 状态（Figma `311:8057` / `311:8085` / `311:8225`） */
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

        {/* 底部控制区：按来电 / 结束 / 通话中三种状态分别渲染 */}
        {phase === 'incoming' ? (
          /* Figma `311:8057` / `311:8141` 来电邀请：拒绝 + 接听双圆钮 */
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
                  haptic.success();
                  setPhase('connected');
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
          /* Figma `311:8225` / `323:2049` 通话已结束 / 未接通：返回聊天胶囊按钮 */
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
          /* Figma `311:8085` / `311:8169` 通话中：3 个 64×64 玻璃圆钮 + 底部红色挂断 */
          <View style={[styles.controlsWrap, { paddingBottom: Math.max(insets.bottom + 28, 40) }]}>
            <View style={styles.controlRow}>
              <View style={styles.controlItem}>
                <Pressable
                  onPress={() => {
                    haptic.selection();
                    setMuted((v) => !v);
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
                <Text style={[styles.controlLabel, font('400'), { color: palette.primaryText }]}>
                  {muted ? '已静音' : '静音'}
                </Text>
              </View>

              {isVideo ? (
                <>
                  <View style={styles.controlItem}>
                    <Pressable
                      onPress={() => {
                        haptic.selection();
                        setCameraOn((v) => !v);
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
                    <Text style={[styles.controlLabel, font('400'), { color: palette.primaryText }]}>
                      {cameraOn ? '摄像头' : '已关闭'}
                    </Text>
                  </View>

                  <View style={styles.controlItem}>
                    <Pressable
                      onPress={() => {
                        haptic.light();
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
                    <Text style={[styles.controlLabel, font('400'), { color: palette.primaryText }]}>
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
                        setSpeakerOn((v) => !v);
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

            {/* 红色挂断按钮 */}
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
              <Text style={[styles.controlLabel, font('400'), { color: palette.primaryText }]}>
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
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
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
  },
  incomingControlsWrap: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    alignItems: 'center',
    paddingHorizontal: 36,
  },
  incomingAction: {
    alignItems: 'center',
    gap: 10,
  },
  endedFooter: {
    alignItems: 'center',
    paddingHorizontal: 32,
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
