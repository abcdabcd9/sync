import type { MomentsParams } from '../../types/navigation';
import React, { useEffect, useState } from 'react';
import {
  DeviceEventEmitter,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery } from 'convex/react';

import { api } from '../../../convex/_generated/api';
import type { Id } from '../../../convex/_generated/dataModel';
import { convexClient } from '../../services/convex';
import { useAuth } from '../../hooks/useAuth';
import { getCachedFriendSync } from '../../hooks/chat/useChatList';
import { useOutboxFriendMetaOverlay } from '../../services/offlineOutbox';
import { useLocalAvatarUri } from '../../services/avatarDiskCache';
import { useSignedMediaUrl } from '../../hooks/chat/useSignedMediaUrl';
import { useAppTheme } from '../../context/ThemeContext';
import { haptic } from '../../constants/haptics';
import ChatAvatar from '../../components/chat/ChatAvatar';
import { chatColors } from '../../components/chat/chatDesign';
import GlassSurface from '../../components/ui/GlassSurface';
import SemanticIcon from '../../components/ui/SemanticIcon';
import { SkeletonCrossfade } from '../../components/ui/Skeleton';
import { MomentsFeedSkeleton } from '../../components/ui/SkeletonPresets';
import { useSharedTypography } from '../../components/ui/sharedTypography';

// params: id, nickname
// 好友动态（L3 独立页）：与总动态保持一致的「融合封面 + 悬浮玻璃返回 + 开放画布」视觉语言
const formatTime = (ts: number | null) => {
  if (!ts) return '';
  const d = new Date(ts);
  const now = Date.now();
  const diff = now - d.getTime();
  if (diff < 60 * 1000) return '刚刚';
  if (diff < 60 * 60 * 1000) return `${Math.floor(diff / 60000)} 分钟前`;
  if (diff < 24 * 60 * 60 * 1000) return `${Math.floor(diff / 3600000)} 小时前`;
  if (diff < 7 * 24 * 60 * 60 * 1000) return `${Math.floor(diff / 86400000)} 天前`;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

interface CachedFriendMomentItem {
  id: string;
  content: string;
  mediaUrls: string[];
  createdAt: number;
}

interface CachedFriendMomentsPayload {
  items: CachedFriendMomentItem[];
  nickname?: string | null;
  avatarUrl?: string | null;
  coverUrl?: string | null;
  cachedAt: number;
}

const friendMomentsMemory = new Map<string, CachedFriendMomentsPayload>();

function FriendMomentPhoto({ uri }: { uri: string }) {
  const { url } = useSignedMediaUrl(uri);
  if (!url) return <View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(142,142,147,0.16)' }]} />;
  return (
    <Image
      source={{ uri: url, cacheKey: uri }}
      contentFit="cover"
      cachePolicy="memory-disk"
      transition={0}
      style={StyleSheet.absoluteFill}
    />
  );
}

export default function FriendMomentsScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? chatColors.dark : chatColors.light;
  const font = useSharedTypography();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width: winWidth } = useWindowDimensions();
  const { user, isConvexAuthenticated } = useAuth()!;
  const { id, nickname } = useLocalSearchParams<Partial<MomentsParams>>();
  const authorId = id ? (id as Id<'users'>) : null;
  const cacheKey = user?.id && authorId ? `@friend_moments_v1_${user.id}_${authorId}` : null;
  const cachedFriendEntry = getCachedFriendSync(user?.id, id);

  const [diskCache, setDiskCache] = useState<{
    key: string;
    payload: CachedFriendMomentsPayload;
  } | null>(() => {
    if (cacheKey && friendMomentsMemory.has(cacheKey)) {
      return { key: cacheKey, payload: friendMomentsMemory.get(cacheKey)! };
    }
    return null;
  });

  useEffect(() => {
    if (!cacheKey) return undefined;
    let cancelled = false;
    AsyncStorage.getItem(cacheKey)
      .then((raw) => {
        if (cancelled || !raw) return;
        const parsed = JSON.parse(raw) as CachedFriendMomentsPayload;
        if (parsed && Array.isArray(parsed.items)) {
          friendMomentsMemory.set(cacheKey, parsed);
          setDiskCache({ key: cacheKey, payload: parsed });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [cacheKey]);

  const momentsData = useQuery(
    api.social.listMoments,
    authorId && isConvexAuthenticated ? { authorId, limit: 50 } : 'skip',
  );
  const profileRows = useQuery(
    api.users.getProfilesByIds,
    authorId && isConvexAuthenticated ? { ids: [authorId] } : 'skip',
  );

  const activeDisk = cacheKey && diskCache?.key === cacheKey ? diskCache.payload : null;
  const prof = profileRows?.[0];
  const friendMetaOverlay = useOutboxFriendMetaOverlay(user?.id, id);
  const rawFriendAvatarUrl =
    prof?.avatarUrl ?? activeDisk?.avatarUrl ?? cachedFriendEntry?.avatar_url ?? null;
  const rawFriendCoverUrl =
    prof !== undefined
      ? (prof?.coverUrl ?? null)
      : (activeDisk?.coverUrl ?? cachedFriendEntry?.cover_url ?? undefined);
  const { uri: friendCoverUrl, markBroken: markCoverBroken } = useLocalAvatarUri(
    id ?? null,
    rawFriendCoverUrl,
    'cover',
    { allowFallbackWhenNull: false },
  );
  const [failedCoverUri, setFailedCoverUri] = useState<string | null>(null);
  const [scrolledPastCover, setScrolledPastCover] = useState(false);

  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('SYNC_NETWORK_RECONNECTED', () => {
      setFailedCoverUri(null);
    });
    return () => sub.remove();
  }, []);

  const friendName =
    (friendMetaOverlay?.remark !== undefined
      ? friendMetaOverlay.remark.trim()
      : cachedFriendEntry?.remark?.trim()) ||
    prof?.nickname?.trim() ||
    prof?.username?.trim() ||
    activeDisk?.nickname?.trim() ||
    cachedFriendEntry?.nickname?.trim() ||
    nickname ||
    '好友';
  const [offlineFallback, setOfflineFallback] = useState(false);

  // 云端数据到达后静默落盘，支持离线秒开好友动态与封面/头像
  useEffect(() => {
    if (!cacheKey || momentsData === undefined) return;
    const payload: CachedFriendMomentsPayload = {
      items: momentsData.map((m) => ({
        id: String(m.id),
        content: m.content || '',
        mediaUrls: Array.isArray(m.mediaUrls) ? m.mediaUrls : [],
        createdAt: m.createdAt,
      })),
      nickname: prof?.nickname ?? prof?.username ?? activeDisk?.nickname ?? nickname ?? null,
      avatarUrl: prof?.avatarUrl ?? activeDisk?.avatarUrl ?? cachedFriendEntry?.avatar_url ?? null,
      coverUrl: prof?.coverUrl ?? activeDisk?.coverUrl ?? cachedFriendEntry?.cover_url ?? null,
      cachedAt: Date.now(),
    };
    friendMomentsMemory.set(cacheKey, payload);
    AsyncStorage.setItem(cacheKey, JSON.stringify(payload)).catch(() => {});
  }, [cacheKey, momentsData, prof?.nickname, prof?.username, prof?.avatarUrl, prof?.coverUrl, activeDisk?.nickname, activeDisk?.avatarUrl, activeDisk?.coverUrl, cachedFriendEntry?.avatar_url, cachedFriendEntry?.cover_url, nickname]);

  useEffect(() => {
    if (!authorId || momentsData !== undefined) {
      queueMicrotask(() => setOfflineFallback(false));
      return;
    }
    const isOnline = Boolean(convexClient?.connectionState().isWebSocketConnected);
    if (!isOnline) {
      queueMicrotask(() => setOfflineFallback(true));
      return;
    }
    const timer = setTimeout(() => {
      if (!convexClient?.connectionState().isWebSocketConnected) {
        setOfflineFallback(true);
      }
    }, 3500);
    return () => clearTimeout(timer);
  }, [authorId, momentsData]);

  const items = momentsData ?? activeDisk?.items ?? [];
  const loading = Boolean(authorId) && momentsData === undefined && !activeDisk && !offlineFallback;
  const unavailable = offlineFallback && momentsData === undefined && !activeDisk;

  const handleBack = () => {
    haptic.light();
    if (router.canGoBack()) router.back();
    else router.replace('/chat/contacts');
  };

  const displayName = friendName || nickname || '好友';
  const pageBg = isDark ? '#202124' : '#F2F2F7';
  const authorLinkColor = isDark ? '#7D90A9' : '#576B95';
  const hairlineColor = isDark ? 'rgba(255,255,255,0.08)' : 'rgba(60,60,67,0.12)';

  const coverHeight = Math.max(250, Math.min(310, Math.round(winWidth * 0.62)));
  const topBarY = Math.max(insets.top + 10, 20);
  const contentMaxWidth = 680;
  const innerWidth = Math.min(winWidth, contentMaxWidth);
  const gridAvailable = Math.max(180, innerWidth - 16 - 40 - 12 - 16);
  const multiThumbSize = Math.floor((gridAvailable - 12) / 3);
  const singleThumbWidth = Math.min(220, gridAvailable);

  const showFriendCover = Boolean(friendCoverUrl && failedCoverUri !== friendCoverUrl);

  const handleScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const past = e.nativeEvent.contentOffset.y > coverHeight - topBarY - 36;
    if (past !== scrolledPastCover) setScrolledPastCover(past);
  };

  return (
    <View style={[styles.root, { backgroundColor: pageBg }]}>
      <StatusBar style={scrolledPastCover ? (isDark ? 'light' : 'dark') : 'light'} />

      {/* 最高层级悬浮液态玻璃返回键：滚动时动态自然穿过其下方 */}
      <View
        pointerEvents="box-none"
        style={[
          styles.floatingHeader,
          {
            top: topBarY,
            left: Math.max(16, insets.left + 12),
            right: Math.max(16, insets.right + 12),
          },
        ]}
      >
        <Pressable
          onPress={handleBack}
          accessibilityRole="button"
          accessibilityLabel="返回"
          style={({ pressed }) => [pressed && styles.pressed]}
        >
          <GlassSurface dark={isDark} radius={22} style={styles.glassBackBtn}>
            <SemanticIcon
              name="chevronBack"
              size={18}
              color={isDark ? '#F5F5F7' : '#17171A'}
            />
          </GlassSurface>
        </Pressable>
      </View>

      <ScrollView
        style={styles.flex}
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom + 36, 48) }}
        showsVerticalScrollIndicator={false}
        onScroll={handleScroll}
        scrollEventThrottle={16}
      >
        {/* 顶部融合封面（好友自选云端封面优先，未设置时展示低饱和胶片渐变） */}
        <View style={[styles.coverContainer, { height: coverHeight }]}>
          {showFriendCover && friendCoverUrl ? (
            <Image
              source={{ uri: friendCoverUrl }}
              contentFit="cover"
              cachePolicy="memory-disk"
              transition={0}
              recyclingKey={id ? `friend-cover-${id}` : 'friend-cover'}
              style={StyleSheet.absoluteFill}
              onError={() => {
                markCoverBroken(friendCoverUrl);
                setFailedCoverUri(friendCoverUrl);
              }}
            />
          ) : (
            <LinearGradient
              colors={
                isDark
                  ? ['#263142', '#1C2430', '#181E27']
                  : ['#6F8096', '#4E5F75', '#3A4758']
              }
              start={{ x: 0.12, y: 0 }}
              end={{ x: 0.88, y: 1 }}
              style={StyleSheet.absoluteFill}
            />
          )}
          <LinearGradient
            colors={['rgba(0,0,0,0.22)', 'rgba(0,0,0,0.02)', pageBg]}
            locations={[0, 0.58, 1]}
            style={StyleSheet.absoluteFill}
          />

          {/* 封面右下角好友昵称 + 无白边圆角矩形头像 */}
          <View style={[styles.coverIdentityWrap, { maxWidth: contentMaxWidth }]}>
            <View style={styles.coverIdentity}>
              <Text
                numberOfLines={1}
                style={[styles.coverName, font('700')]}
              >
                {displayName}
              </Text>
              <ChatAvatar
                seed={id || displayName}
                cacheEntityId={id ?? null}
                name={displayName}
                avatarUrl={rawFriendAvatarUrl}
                size={60}
                radius={14}
                dark={isDark}
              />
            </View>
          </View>
        </View>

        {/* 开放画布动态流（无卡片堆砌） */}
        <View style={[styles.feedColumn, { maxWidth: contentMaxWidth }]}>
          <SkeletonCrossfade
            loading={loading}
            delayMs={90}
            fadeMs={180}
            skeleton={
              <View style={styles.skeletonWrap}>
                <MomentsFeedSkeleton
                  count={3}
                  dividerColor={hairlineColor}
                  dark={isDark}
                />
              </View>
            }
          >
            {items.length === 0 ? (
              <View style={styles.empty}>
                <SemanticIcon name="photo" size={32} color={palette.mutedText} />
                <Text
                  style={[
                    styles.emptyTitle,
                    font('600'),
                    { color: palette.primaryText },
                  ]}
                >
                  {unavailable ? '当前处于离线状态' : 'TA 还没有发布动态'}
                </Text>
                <Text
                  style={[
                    styles.emptyHint,
                    font('400'),
                    { color: palette.secondaryText },
                  ]}
                >
                  {unavailable
                    ? '恢复网络后将自动加载好友最新动态'
                    : '仅展示对方设置为「公开」或「仅好友」的动态'}
                </Text>
              </View>
            ) : (
              items.map((m, index) => {
                const images = Array.isArray(m.mediaUrls)
                  ? m.mediaUrls.filter((u): u is string => typeof u === 'string' && u.length > 0)
                  : [];
                const isLast = index === items.length - 1;
                return (
                  <View
                    key={m.id}
                    style={[
                      styles.postRow,
                      !isLast && {
                        borderBottomWidth: StyleSheet.hairlineWidth,
                        borderBottomColor: hairlineColor,
                      },
                    ]}
                  >
                    <ChatAvatar
                      seed={id || displayName}
                      cacheEntityId={id ?? null}
                      name={displayName}
                      avatarUrl={rawFriendAvatarUrl}
                      size={40}
                      radius={10}
                      dark={isDark}
                    />

                    <View style={styles.postBody}>
                      <Text
                        numberOfLines={1}
                        style={[styles.authorName, font('600'), { color: authorLinkColor }]}
                      >
                        {displayName}
                      </Text>

                      {m.content ? (
                        <Text
                          style={[
                            styles.postContent,
                            font('400'),
                            { color: palette.primaryText },
                          ]}
                        >
                          {m.content}
                        </Text>
                      ) : null}

                      {images.length === 1 ? (
                        <View
                          style={[
                            styles.singlePhoto,
                            {
                              width: singleThumbWidth,
                              height: Math.round(singleThumbWidth * 0.72),
                              backgroundColor: isDark ? '#2B2C30' : '#E5E5EA',
                            },
                          ]}
                        >
                          <FriendMomentPhoto uri={images[0]!} />
                        </View>
                      ) : images.length > 1 ? (
                        <View style={styles.photoGrid}>
                          {images.slice(0, 9).map((uri, i) => (
                            <View
                              key={`${m.id}_${i}`}
                              style={[
                                styles.gridPhoto,
                                {
                                  width: multiThumbSize,
                                  height: multiThumbSize,
                                  backgroundColor: isDark ? '#2B2C30' : '#E5E5EA',
                                },
                              ]}
                            >
                              <FriendMomentPhoto uri={uri} />
                            </View>
                          ))}
                        </View>
                      ) : null}

                      <Text
                        style={[
                          styles.timeText,
                          font('400'),
                          { color: palette.mutedText },
                        ]}
                      >
                        {formatTime(m.createdAt)}
                      </Text>
                    </View>
                  </View>
                );
              })
            )}
          </SkeletonCrossfade>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  root: { flex: 1 },
  floatingHeader: {
    position: 'absolute',
    left: 16,
    right: 16,
    zIndex: 40,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  glassBackBtn: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  coverContainer: {
    width: '100%',
    justifyContent: 'flex-end',
  },
  coverIdentityWrap: {
    width: '100%',
    alignSelf: 'center',
    paddingHorizontal: 16,
    paddingBottom: 14,
  },
  coverIdentity: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'flex-end',
    gap: 12,
  },
  coverName: {
    fontSize: 18,
    lineHeight: 24,
    color: '#FFFFFF',
    paddingBottom: 12,
    textShadowColor: 'rgba(0,0,0,0.35)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 6,
    maxWidth: '70%',
  },
  coverAvatar: {
    width: 68,
    height: 68,
    borderRadius: 14,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  coverAvatarText: {
    fontSize: 26,
  },
  feedColumn: {
    width: '100%',
    alignSelf: 'center',
    paddingHorizontal: 16,
    paddingTop: 8,
  },
  skeletonWrap: {
    paddingVertical: 8,
  },
  empty: {
    alignItems: 'center',
    paddingVertical: 72,
    paddingHorizontal: 24,
  },
  emptyTitle: {
    fontSize: 16,
    marginTop: 14,
  },
  emptyHint: {
    fontSize: 13,
    marginTop: 6,
    textAlign: 'center',
    lineHeight: 19,
  },
  postRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    paddingVertical: 16,
  },
  postAvatar: {
    width: 40,
    height: 40,
    borderRadius: 10,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  postAvatarText: {
    fontSize: 16,
  },
  postBody: {
    flex: 1,
    minWidth: 0,
  },
  authorName: {
    fontSize: 15,
    lineHeight: 20,
    marginBottom: 4,
  },
  postContent: {
    fontSize: 15,
    lineHeight: 22,
  },
  singlePhoto: {
    marginTop: 10,
    borderRadius: 10,
    overflow: 'hidden',
  },
  photoGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 10,
  },
  gridPhoto: {
    borderRadius: 8,
    overflow: 'hidden',
  },
  timeText: {
    fontSize: 12,
    marginTop: 10,
  },
  pressed: Platform.OS === 'ios' ? { opacity: 0.72 } : {},
});
