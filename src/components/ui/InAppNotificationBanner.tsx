import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Animated,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { useQuery } from 'convex/react';

import { api } from '../../../convex/_generated/api';
import type { Id } from '../../../convex/_generated/dataModel';
import { useAppTheme } from '../../context/ThemeContext';
import { useAuth } from '../../hooks/useAuth';
import { haptic } from '../../constants/haptics';
import {
  subscribeInAppNotifications,
  type InAppNotificationPayload,
} from '../../services/inAppNotificationBus';
import GlassSurface from './GlassSurface';
import ChatAvatar from '../chat/ChatAvatar';
import { chatColors } from '../chat/chatDesign';
import { useSharedTypography } from './sharedTypography';

const AUTO_DISMISS_MS = 4000;

interface BannerSwipeBridge {
  onDismiss: () => void;
}

function updateBannerSwipeBridge(bridge: BannerSwipeBridge, onDismiss: () => void) {
  bridge.onDismiss = onDismiss;
}

function createBannerPanResponder(bridge: BannerSwipeBridge, translateY: Animated.Value) {
  return PanResponder.create({
    onMoveShouldSetPanResponder: (_evt, gs) =>
      Math.abs(gs.dy) > 8 && Math.abs(gs.dy) > Math.abs(gs.dx),
    onPanResponderMove: (_evt, gs) => {
      if (gs.dy < 0) {
        translateY.setValue(gs.dy);
      }
    },
    onPanResponderRelease: (_evt, gs) => {
      if (gs.dy < -24 || gs.vy < -0.4) {
        bridge.onDismiss();
      } else {
        Animated.spring(translateY, {
          toValue: 0,
          damping: 22,
          stiffness: 260,
          useNativeDriver: true,
        }).start();
      }
    },
    onPanResponderTerminate: () => {
      Animated.spring(translateY, {
        toValue: 0,
        damping: 22,
        stiffness: 260,
        useNativeDriver: true,
      }).start();
    },
  });
}

/**
 * 全局应用内顶部 Liquid Glass 通知弹窗：
 * - 用户位于软件内（前台）时完全替代系统 OS 顶部弹窗；
 * - 支持真实好友头像、暗色/浅色自适应、轻触跳转对应聊天室/页面、上滑立即收起、4 秒自动隐藏。
 */
export default function InAppNotificationBanner() {
  const { isDark } = useAppTheme();
  const palette = isDark ? chatColors.dark : chatColors.light;
  const font = useSharedTypography();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { user, switchAccount } = useAuth()!;

  const [current, setCurrent] = useState<InAppNotificationPayload | null>(null);
  const currentRef = useRef<InAppNotificationPayload | null>(null);
  const dismissTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [translateY] = useState(() => new Animated.Value(-140));
  const [opacity] = useState(() => new Animated.Value(0));

  const clearAutoTimer = useCallback(() => {
    if (dismissTimerRef.current) {
      clearTimeout(dismissTimerRef.current);
      dismissTimerRef.current = null;
    }
  }, []);

  const hideBanner = useCallback(() => {
    clearAutoTimer();
    Animated.parallel([
      Animated.timing(translateY, {
        toValue: -140,
        duration: 200,
        useNativeDriver: true,
      }),
      Animated.timing(opacity, {
        toValue: 0,
        duration: 180,
        useNativeDriver: true,
      }),
    ]).start(() => {
      currentRef.current = null;
      setCurrent(null);
    });
  }, [clearAutoTimer, opacity, translateY]);

  const hideBannerRef = useRef(hideBanner);
  useEffect(() => {
    hideBannerRef.current = hideBanner;
  }, [hideBanner]);

  const showBanner = useCallback(
    (item: InAppNotificationPayload) => {
      clearAutoTimer();
      currentRef.current = item;
      setCurrent(item);
      haptic.light();

      translateY.stopAnimation();
      opacity.stopAnimation();
      translateY.setValue(-120);
      opacity.setValue(0);

      Animated.parallel([
        Animated.spring(translateY, {
          toValue: 0,
          damping: 22,
          stiffness: 240,
          mass: 0.9,
          useNativeDriver: true,
        }),
        Animated.timing(opacity, {
          toValue: 1,
          duration: 180,
          useNativeDriver: true,
        }),
      ]).start();

      dismissTimerRef.current = setTimeout(() => {
        hideBannerRef.current();
      }, AUTO_DISMISS_MS);
    },
    [clearAutoTimer, opacity, translateY],
  );

  useEffect(() => {
    // 切换账号或登出时立刻清空上一个账号残留的顶部横幅
    clearAutoTimer();
    currentRef.current = null;
    const clearTimer = setTimeout(() => setCurrent(null), 0);
    if (!user?.id) {
      return () => clearTimeout(clearTimer);
    }
    const unsub = subscribeInAppNotifications((evt) => {
      if (evt.kind === 'show') {
        showBanner(evt.item);
      } else if (evt.kind === 'dismiss') {
        const cur = currentRef.current;
        if (!cur) return;
        if (!evt.targetId || cur.targetId === evt.targetId) {
          hideBannerRef.current();
        }
      }
    });
    return () => {
      clearTimeout(clearTimer);
      clearAutoTimer();
      unsub();
    };
  }, [user?.id, clearAutoTimer, showBanner]);

  const [swipeBridge] = useState<BannerSwipeBridge>(() => ({ onDismiss: () => {} }));
  useEffect(() => {
    updateBannerSwipeBridge(swipeBridge, hideBanner);
  }, [swipeBridge, hideBanner]);

  // 上滑手势收起横幅
  const [panResponder] = useState(() => createBannerPanResponder(swipeBridge, translateY));

  const chatPeerId = current?.type === 'chat' && current.targetId ? current.targetId : null;
  const peerProfiles = useQuery(
    api.users.getProfilesByIds,
    user && chatPeerId ? { ids: [chatPeerId as Id<'users'>] } : 'skip',
  );
  const peerAvatarUrl = peerProfiles?.[0]?.avatarUrl ?? null;

  const handlePress = useCallback(() => {
    const item = currentRef.current;
    if (!item) return;
    haptic.light();
    hideBanner();

    const navigateTarget = () => {
      if (item.type === 'chat' && item.targetId) {
        router.push({
          pathname: '/chat_room',
          params: {
            targetId: item.targetId,
            targetName: item.targetName || item.title || '',
          },
        });
      } else if (item.type === 'friend_request') {
        router.push('/chat/contacts');
      } else if (item.type === 'cinema') {
        if (item.roomId) {
          router.push({ pathname: '/cinema', params: { roomId: item.roomId } });
        } else {
          router.push('/cinema');
        }
      } else if (item.type === 'health') {
        router.push('/health');
      }
    };

    // 若该消息属于本机其他已登录账号，点击横幅后自动免密无缝切过去、清理旧账号栈再进入会话
    if (item.recipientId && user?.id && item.recipientId !== user.id) {
      void switchAccount(item.recipientId, { waitForOnlineMs: 3000 }).then((res) => {
        if (res.ok) {
          if (router.canDismiss()) router.dismissAll();
          setTimeout(() => navigateTarget(), 60);
        } else {
          router.push('/settings/accounts');
        }
      });
      return;
    }

    navigateTarget();
  }, [hideBanner, router, switchAccount, user]);

  if (!user || !current) return null;

  const isOtherAccount = Boolean(current.recipientId && current.recipientId !== user.id);
  const showRecipientBadge = Boolean(current.recipientName);

  const badgeIcon: keyof typeof Ionicons.glyphMap =
    current.type === 'friend_request'
      ? 'person-add'
      : current.type === 'cinema'
        ? 'film'
        : current.type === 'health'
          ? 'heart'
          : 'notifications';

  return (
    <View
      pointerEvents="box-none"
      style={[styles.host, { top: Math.max(insets.top + 8, 16) }]}
    >
      <Animated.View
        {...panResponder.panHandlers}
        style={[
          styles.animatedWrap,
          {
            opacity,
            transform: [{ translateY }],
          },
        ]}
      >
        <Pressable
          onPress={handlePress}
          accessibilityRole="button"
          accessibilityLabel={`${current.title}：${current.body}`}
          style={({ pressed }) => [pressed && Platform.OS === 'ios' && { opacity: 0.88 }]}
        >
          <GlassSurface dark={isDark} radius={22} style={styles.card}>
            {current.type === 'chat' ? (
              <ChatAvatar
                seed={current.targetId || current.title}
                name={current.targetName || current.title || '好友'}
                avatarUrl={peerAvatarUrl}
                size={42}
                radius={13}
                dark={isDark}
              />
            ) : (
              <View style={[styles.iconCircle, { backgroundColor: palette.accentSoft }]}>
                <Ionicons name={badgeIcon} size={20} color={palette.accent} />
              </View>
            )}

            <View style={styles.contentCol}>
              <View style={styles.titleRow}>
                <Text
                  numberOfLines={1}
                  style={[styles.title, font('600'), { color: palette.primaryText }]}
                >
                  {current.title || '新消息'}
                </Text>
                {showRecipientBadge ? (
                  <View
                    style={[
                      styles.recipientPill,
                      {
                        backgroundColor: isOtherAccount
                          ? palette.accentSoft
                          : isDark
                            ? 'rgba(255,255,255,0.08)'
                            : 'rgba(60,60,67,0.08)',
                      },
                    ]}
                  >
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.recipientText,
                        font('600'),
                        { color: isOtherAccount ? palette.accent : palette.secondaryText },
                      ]}
                    >
                      发给 {current.recipientName}
                    </Text>
                  </View>
                ) : (
                  <Text style={[styles.timeTag, font('400'), { color: palette.mutedText }]}>
                    刚刚
                  </Text>
                )}
              </View>
              <Text
                numberOfLines={2}
                style={[styles.body, font('400'), { color: palette.secondaryText }]}
              >
                {current.body || '发来一条新消息'}
              </Text>
            </View>
          </GlassSurface>
        </Pressable>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  host: {
    position: 'absolute',
    left: 14,
    right: 14,
    zIndex: 95000,
    elevation: 95000,
    alignItems: 'center',
  },
  animatedWrap: {
    width: '100%',
    maxWidth: 460,
  },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 12,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.18,
    shadowRadius: 22,
    elevation: 12,
  },
  iconCircle: {
    width: 42,
    height: 42,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  contentCol: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  title: {
    flex: 1,
    fontSize: 15,
    lineHeight: 20,
  },
  timeTag: {
    fontSize: 11,
    lineHeight: 15,
  },
  recipientPill: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 10,
    maxWidth: 148,
  },
  recipientText: {
    fontSize: 11,
    lineHeight: 15,
  },
  body: {
    fontSize: 13,
    lineHeight: 18,
  },
});
