import type { MomentsParams } from '../../types/navigation';
import type { MomentsRow } from '../../types/database';
import React, { useCallback, useEffect, useState } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';

import { useAppTheme } from '../../context/ThemeContext';
import { supabase } from '../../services/supabase';
import { haptic } from '../../constants/haptics';
import { chatColors } from '../../components/chat/chatDesign';
import GlassSurface from '../../components/ui/GlassSurface';
import SemanticIcon from '../../components/ui/SemanticIcon';
import { SkeletonCrossfade } from '../../components/ui/Skeleton';
import { MomentsFeedSkeleton } from '../../components/ui/SkeletonPresets';
import { useSharedTypography } from '../../components/ui/sharedTypography';

// params: id, nickname
// 好友动态（L3 独立页）：与总动态保持一致的「融合封面 + 悬浮玻璃返回 + 开放画布」视觉语言
const formatTime = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  const now = Date.now();
  const diff = now - d.getTime();
  if (diff < 60 * 1000) return '刚刚';
  if (diff < 60 * 60 * 1000) return `${Math.floor(diff / 60000)} 分钟前`;
  if (diff < 24 * 60 * 60 * 1000) return `${Math.floor(diff / 3600000)} 小时前`;
  if (diff < 7 * 24 * 60 * 60 * 1000) return `${Math.floor(diff / 86400000)} 天前`;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

function pickSwatchIndex(seed: string, len: number): number {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return len > 0 ? hash % len : 0;
}

export default function FriendMomentsScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? chatColors.dark : chatColors.light;
  const font = useSharedTypography();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width: winWidth } = useWindowDimensions();
  const { id, nickname } = useLocalSearchParams<Partial<MomentsParams>>();

  const [items, setItems] = useState<
    Pick<MomentsRow, 'id' | 'content' | 'images' | 'created_at' | 'visibility'>[]
  >([]);
  const [friendAvatarUrl, setFriendAvatarUrl] = useState<string | null>(null);
  const [friendName, setFriendName] = useState<string>(nickname || '好友');
  const [loading, setLoading] = useState(Boolean(id));
  const [unavailable, setUnavailable] = useState(false);

  const loadMoments = useCallback(
    async (isCancelled?: () => boolean) => {
      if (!id || !supabase) return;
      try {
        const [{ data, error }, { data: prof }] = await Promise.all([
          supabase
            .from('moments')
            .select('id, content, images, created_at, visibility')
            .eq('author_id', id)
            .in('visibility', ['all', 'friends'])
            .order('created_at', { ascending: false })
            .limit(50),
          supabase
            .from('profiles')
            .select('nickname, username, avatar_url')
            .eq('id', id)
            .maybeSingle(),
        ]);
        if (isCancelled?.()) return;
        if (prof) {
          const resolvedName = prof.nickname?.trim() || prof.username?.trim();
          if (resolvedName) setFriendName(resolvedName);
          if (prof.avatar_url) setFriendAvatarUrl(prof.avatar_url);
        }
        if (error) throw error;
        setItems(data || []);
        setUnavailable(false);
      } catch {
        if (isCancelled?.()) return;
        setItems([]);
        setUnavailable(true);
      } finally {
        if (!isCancelled?.()) setLoading(false);
      }
    },
    [id],
  );

  useEffect(() => {
    if (!id) return undefined;
    let cancelled = false;
    (async () => {
      await loadMoments(() => cancelled);
    })();
    return () => {
      cancelled = true;
    };
  }, [id, loadMoments]);

  // 朋友圈实时刷新：该好友发布 / 删除 / 修改动态时，本页立刻更新
  useEffect(() => {
    if (!id || !supabase) return undefined;

    const channelName = `moments_realtime_${id}_${Date.now()}`;

    supabase
      .getChannels()
      .filter((ch) => ch.topic === `realtime:${channelName}`)
      .forEach((ch) => supabase?.removeChannel(ch));

    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleReload = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        void loadMoments();
      }, 400);
    };

    const channel = supabase
      .channel(channelName)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'moments', filter: `author_id=eq.${id}` },
        scheduleReload,
      )
      .subscribe();

    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      supabase?.removeChannel(channel);
    };
  }, [id, loadMoments]);

  const handleBack = () => {
    haptic.light();
    if (router.canGoBack()) router.back();
    else router.replace('/chat/contacts');
  };

  const displayName = friendName || nickname || '好友';
  const pageBg = isDark ? '#202124' : '#F2F2F7';
  const authorLinkColor = isDark ? '#7D90A9' : '#576B95';
  const hairlineColor = isDark ? 'rgba(255,255,255,0.08)' : 'rgba(60,60,67,0.12)';
  const swatches = palette.swatches;
  const swatch = swatches[pickSwatchIndex(id || displayName, swatches.length)] ?? swatches[0]!;

  const coverHeight = Math.max(250, Math.min(310, Math.round(winWidth * 0.62)));
  const topBarY = Math.max(insets.top + 10, 20);
  const contentMaxWidth = 680;
  const innerWidth = Math.min(winWidth, contentMaxWidth);
  const gridAvailable = Math.max(180, innerWidth - 16 - 40 - 12 - 16);
  const multiThumbSize = Math.floor((gridAvailable - 12) / 3);
  const singleThumbWidth = Math.min(220, gridAvailable);

  return (
    <View style={[styles.root, { backgroundColor: pageBg }]}>
      <StatusBar style="light" />

      {/* 最高层级悬浮液态玻璃返回键：滚动时动态自然穿过其下方 */}
      <View
        pointerEvents="box-none"
        style={[styles.floatingHeader, { top: topBarY }]}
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
      >
        {/* 顶部融合封面（低饱和胶片渐变，底部柔和融入画布底色） */}
        <View style={[styles.coverContainer, { height: coverHeight }]}>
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
              <View style={[styles.coverAvatar, { backgroundColor: swatch.bg }]}>
                {friendAvatarUrl ? (
                  <Image
                    source={{ uri: friendAvatarUrl }}
                    contentFit="cover"
                    style={StyleSheet.absoluteFill}
                  />
                ) : (
                  <Text style={[styles.coverAvatarText, font('600'), { color: swatch.text }]}>
                    {displayName.slice(0, 1).toUpperCase()}
                  </Text>
                )}
              </View>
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
                  {unavailable ? '暂无可见动态' : 'TA 还没有发布动态'}
                </Text>
                <Text
                  style={[
                    styles.emptyHint,
                    font('400'),
                    { color: palette.secondaryText },
                  ]}
                >
                  仅展示对方设置为「公开」或「仅好友」的动态
                </Text>
              </View>
            ) : (
              items.map((m, index) => {
                const images = Array.isArray(m.images)
                  ? m.images.filter((u): u is string => typeof u === 'string' && u.length > 0)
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
                    <View style={[styles.postAvatar, { backgroundColor: swatch.bg }]}>
                      {friendAvatarUrl ? (
                        <Image
                          source={{ uri: friendAvatarUrl }}
                          contentFit="cover"
                          style={StyleSheet.absoluteFill}
                        />
                      ) : (
                        <Text
                          style={[styles.postAvatarText, font('600'), { color: swatch.text }]}
                        >
                          {displayName.slice(0, 1).toUpperCase()}
                        </Text>
                      )}
                    </View>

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
                          <Image
                            source={{ uri: images[0] }}
                            contentFit="cover"
                            style={StyleSheet.absoluteFill}
                          />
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
                              <Image
                                source={{ uri }}
                                contentFit="cover"
                                style={StyleSheet.absoluteFill}
                              />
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
                        {formatTime(m.created_at)}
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
