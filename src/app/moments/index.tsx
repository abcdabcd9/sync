import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { File, Paths } from 'expo-file-system';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAppTheme } from '../../context/ThemeContext';
import { useAuth } from '../../hooks/useAuth';
import { useAppSettings } from '../../hooks/useAppSettings';
import { useProfileCache } from '../../hooks/profile/useProfileCache';
import { supabase } from '../../services/supabase';
import { haptic } from '../../constants/haptics';
import GlassSurface from '../../components/ui/GlassSurface';
import SemanticIcon from '../../components/ui/SemanticIcon';
import ActionSheetModal from '../../components/ui/ActionSheetModal';
import ChatMediaPickerSheet, { type PickedMediaAsset } from '../../components/chat/ChatMediaPickerSheet';
import { useSharedTypography } from '../../components/ui/sharedTypography';
import { chatColors } from '../../components/chat/chatDesign';

type MomentVisibility = 'friends' | 'partner' | 'self';

interface MomentFeedPost {
  id: string;
  authorId: string;
  authorName: string;
  authorAvatarUrl: string | null;
  isMe: boolean;
  content: string;
  imageUris: string[];
  visibility: MomentVisibility;
  liked: boolean;
  createdAt: number;
  source: 'remote' | 'local';
}

interface LocalMomentPost {
  id: string;
  content: string;
  imageUris: string[];
  visibility: MomentVisibility;
  liked: boolean;
  createdAt: number;
}

const VISIBILITY_OPTIONS: readonly { key: MomentVisibility; label: string }[] = [
  { key: 'friends', label: '仅好友可见' },
  { key: 'partner', label: '仅搭子可见' },
  { key: 'self', label: '仅自己可见' },
];

function formatMomentTime(ts: number): string {
  const diff = Date.now() - ts;
  if (diff < 60 * 1000) return '刚刚';
  if (diff < 60 * 60 * 1000) return `${Math.max(1, Math.floor(diff / 60000))}分钟前`;
  if (diff < 24 * 60 * 60 * 1000) return `${Math.floor(diff / 3600000)}小时前`;
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function persistLocalPhoto(uri: string, uid: string): string {
  try {
    const dest = new File(
      Paths.document,
      `moment_${uid}_${Date.now()}_${Math.floor(Math.random() * 1000)}.jpg`,
    );
    new File(uri).copy(dest);
    return dest.uri;
  } catch {
    return uri;
  }
}

function getAvatarTone(seed: string, isDark: boolean) {
  const palette = isDark ? chatColors.dark.swatches : chatColors.light.swatches;
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return palette[hash % palette.length] ?? palette[0]!;
}

/**
 * 朋友圈总动态页（对齐 Figma `08 · 朋友圈` 聚合时间线 / 发布 / 空态定稿）：
 * - 聚合所有好友 + 自己的可见动态（Supabase Realtime + 本地离线兜底）；
 * - 可自选融合风景封面（复接统一 ActionSheetModal + ChatMediaPickerSheet）；
 * - 最高层级悬浮 Liquid Glass 返回与「+ 记录」按钮，动态流上滑从玻璃背后穿过；
 * - 开放画布无卡片滥用、官方低饱和无白边圆角矩形头像、底部 Liquid Glass 发布控制栏。
 */
export default function MomentsScreen() {
  const { isDark } = useAppTheme();
  const font = useSharedTypography();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { user } = useAuth()!;
  const { settings } = useAppSettings();
  const { profile } = useProfileCache(user);

  const uid = user?.id || 'guest';
  const storageKey = `@sync_moments_v1_${uid}`;
  const likesKey = `@sync_moments_likes_v1_${uid}`;
  const coverKey = `@profile_cover_${uid}`;
  const defaultVis: MomentVisibility = settings.momentsVisibility === 'self' ? 'self' : 'friends';

  const pageBg = isDark ? '#202124' : '#F2F2F7';
  const primaryText = isDark ? '#F5F5F7' : '#17171A';
  const secondaryText = isDark ? '#A6A6AE' : '#6B6B73';
  const mutedText = isDark ? '#787880' : '#8E8E93';
  const hairline = isDark ? '#2F3035' : '#E2E2E8';
  const accent = isDark ? '#0A84FF' : '#007AFF';
  const likedColor = isDark ? '#E06C65' : '#D9534F';

  const selfDisplayName =
    profile?.nickname?.trim() || profile?.username?.trim() || user?.email?.split('@')[0] || '我';
  const selfAvatarUrl = profile?.avatar_url ?? null;

  const [localPosts, setLocalPosts] = useState<LocalMomentPost[]>([]);
  const [remotePosts, setRemotePosts] = useState<MomentFeedPost[]>([]);
  const [likedIds, setLikedIds] = useState<Record<string, boolean>>({});
  const [refreshing, setRefreshing] = useState(false);

  const [coverUri, setCoverUri] = useState<string | null>(null);
  const [coverSheetOpen, setCoverSheetOpen] = useState(false);
  const [coverPickerOpen, setCoverPickerOpen] = useState(false);

  const [composerOpen, setComposerOpen] = useState(false);
  const [photoPickerOpen, setPhotoPickerOpen] = useState(false);
  const [draftText, setDraftText] = useState('');
  const [draftImages, setDraftImages] = useState<string[]>([]);
  const [draftVis, setDraftVis] = useState<MomentVisibility>(defaultVis);

  // 1. Load local cache (posts, likes, custom cover)
  useEffect(() => {
    let cancelled = false;
    Promise.all([
      AsyncStorage.getItem(storageKey).catch(() => null),
      AsyncStorage.getItem(likesKey).catch(() => null),
      AsyncStorage.getItem(coverKey).catch(() => null),
    ]).then(([rawPosts, rawLikes, rawCover]) => {
      if (cancelled) return;
      if (rawPosts) {
        try {
          const parsed = JSON.parse(rawPosts) as LocalMomentPost[];
          if (Array.isArray(parsed)) setLocalPosts(parsed);
        } catch {}
      }
      if (rawLikes) {
        try {
          const parsed = JSON.parse(rawLikes) as Record<string, boolean>;
          if (parsed && typeof parsed === 'object') setLikedIds(parsed);
        } catch {}
      }
      if (rawCover) setCoverUri(rawCover);
    });
    return () => {
      cancelled = true;
    };
  }, [storageKey, likesKey, coverKey]);

  // 2. Load aggregated remote moments (self + all friends)
  const userId = user?.id;
  const loadAggregatedRemote = useCallback(async () => {
    if (!userId || !supabase) return;
    try {
      const { data: fRows } = await supabase
        .from('friends')
        .select('user_id, friend_id')
        .or(`user_id.eq.${userId},friend_id.eq.${userId}`);

      const friendIds = new Set<string>();
      for (const r of fRows || []) {
        if (r.user_id && r.user_id !== userId) friendIds.add(r.user_id);
        if (r.friend_id && r.friend_id !== userId) friendIds.add(r.friend_id);
      }
      const authorIds = [userId, ...Array.from(friendIds)];

      const [{ data: mRows, error: mErr }, { data: pRows }] = await Promise.all([
        supabase
          .from('moments')
          .select('id, author_id, content, images, visibility, created_at')
          .in('author_id', authorIds)
          .order('created_at', { ascending: false })
          .limit(60),
        supabase
          .from('profiles')
          .select('id, nickname, username, avatar_url')
          .in('id', authorIds),
      ]);
      if (mErr || !mRows) return;

      const profileMap = new Map<string, { name: string; avatar: string | null }>();
      for (const pr of pRows || []) {
        profileMap.set(pr.id, {
          name: pr.nickname?.trim() || pr.username?.trim() || '好友',
          avatar: pr.avatar_url ?? null,
        });
      }

      const mapped: MomentFeedPost[] = [];
      for (const row of mRows) {
        const aid = row.author_id || '';
        const isMe = aid === userId;
        const vis = (row.visibility === 'self' || row.visibility === 'partner' ? row.visibility : 'friends') as MomentVisibility;
        if (!isMe && vis === 'self') continue;
        const prof = profileMap.get(aid);
        const imgs = Array.isArray(row.images)
          ? row.images.filter((x): x is string => typeof x === 'string' && x.length > 0)
          : [];
        mapped.push({
          id: row.id,
          authorId: aid,
          authorName: isMe ? selfDisplayName : prof?.name || '好友',
          authorAvatarUrl: isMe ? selfAvatarUrl : prof?.avatar ?? null,
          isMe,
          content: row.content || '',
          imageUris: imgs,
          visibility: vis,
          liked: false,
          createdAt: row.created_at ? new Date(row.created_at).getTime() : Date.now(),
          source: 'remote',
        });
      }
      setRemotePosts(mapped);
    } catch {
      // 静默降级为本机动态，不阻塞页面
    }
  }, [userId, selfDisplayName, selfAvatarUrl]);

  useEffect(() => {
    let active = true;
    (async () => {
      if (active) await loadAggregatedRemote();
    })();
    return () => {
      active = false;
    };
  }, [loadAggregatedRemote]);

  // Realtime refresh when any moment changes
  useEffect(() => {
    if (!user?.id || !supabase) return undefined;
    const ch = supabase
      .channel(`moments_feed_${user.id}_${Date.now()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'moments' }, () => {
        void loadAggregatedRemote();
      })
      .subscribe();
    return () => {
      supabase?.removeChannel(ch);
    };
  }, [user?.id, loadAggregatedRemote]);

  const feedPosts = useMemo<MomentFeedPost[]>(() => {
    const remoteIds = new Set(remotePosts.map((p) => p.id));
    const localMapped: MomentFeedPost[] = localPosts
      .filter((lp) => !remoteIds.has(lp.id))
      .map((lp) => ({
        id: lp.id,
        authorId: uid,
        authorName: selfDisplayName,
        authorAvatarUrl: selfAvatarUrl,
        isMe: true,
        content: lp.content,
        imageUris: lp.imageUris,
        visibility: lp.visibility,
        liked: Boolean(likedIds[lp.id] ?? lp.liked),
        createdAt: lp.createdAt,
        source: 'local',
      }));
    const merged = [
      ...remotePosts.map((rp) => ({ ...rp, liked: Boolean(likedIds[rp.id]) })),
      ...localMapped,
    ];
    return merged.sort((a, b) => b.createdAt - a.createdAt);
  }, [remotePosts, localPosts, likedIds, uid, selfDisplayName, selfAvatarUrl]);

  const commitLocalPosts = useCallback(
    (updater: (prev: LocalMomentPost[]) => LocalMomentPost[]) => {
      setLocalPosts((prev) => {
        const next = updater(prev);
        AsyncStorage.setItem(storageKey, JSON.stringify(next)).catch(() => {});
        return next;
      });
    },
    [storageKey],
  );

  const toggleLike = (postId: string) => {
    haptic.selection();
    setLikedIds((prev) => {
      const next = { ...prev, [postId]: !prev[postId] };
      AsyncStorage.setItem(likesKey, JSON.stringify(next)).catch(() => {});
      return next;
    });
  };

  const handlePickedMomentAssets = (assets: PickedMediaAsset[]) => {
    if (!assets.length) return;
    const saved = assets.map((a) => persistLocalPhoto(a.uri, uid));
    setDraftImages((prev) => [...prev, ...saved].slice(0, 6));
    haptic.light();
  };

  const handlePickedCoverAssets = (assets: PickedMediaAsset[]) => {
    const first = assets[0];
    if (!first?.uri) return;
    const saved = persistLocalPhoto(first.uri, uid);
    setCoverUri(saved);
    AsyncStorage.setItem(coverKey, saved).catch(() => {});
    haptic.success();
  };

  const handleResetCover = () => {
    setCoverSheetOpen(false);
    setCoverUri(null);
    AsyncStorage.removeItem(coverKey).catch(() => {});
    haptic.light();
  };

  const handlePublish = async () => {
    const content = draftText.trim();
    if (!content && draftImages.length === 0) {
      Alert.alert('请输入内容', '至少输入一段文字或选择一张照片。');
      return;
    }
    const localId = `mom_${Date.now()}`;
    const entry: LocalMomentPost = {
      id: localId,
      content,
      imageUris: draftImages,
      visibility: draftVis,
      liked: false,
      createdAt: Date.now(),
    };
    commitLocalPosts((prev) => [entry, ...prev]);
    setDraftText('');
    setDraftImages([]);
    setDraftVis(defaultVis);
    setComposerOpen(false);
    haptic.success();

    // Sync to cloud moments table if authenticated (best-effort)
    if (user?.id && supabase) {
      try {
        const { data } = await supabase
          .from('moments')
          .insert({
            author_id: user.id,
            content,
            images: draftImages,
            visibility: draftVis,
          })
          .select('id')
          .single();
        if (data?.id) {
          commitLocalPosts((prev) => prev.filter((p) => p.id !== localId));
          void loadAggregatedRemote();
        }
      } catch {
        // 离线保留本地记录
      }
    }
  };

  const handleDelete = (post: MomentFeedPost) => {
    if (!post.isMe) return;
    haptic.warning();
    Alert.alert('删除动态', '确定要删除这条动态吗？', [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: async () => {
          commitLocalPosts((prev) => prev.filter((p) => p.id !== post.id));
          setRemotePosts((prev) => prev.filter((p) => p.id !== post.id));
          if (post.source === 'remote' && supabase) {
            try {
              await supabase.from('moments').delete().eq('id', post.id);
            } catch {}
          }
          haptic.success();
        },
      },
    ]);
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    await loadAggregatedRemote();
    setRefreshing(false);
  };

  const handleBack = () => {
    haptic.light();
    if (router.canGoBack()) router.back();
    else router.replace('/');
  };

  const selfTone = getAvatarTone(selfDisplayName, isDark);
  const topBarY = Math.max(insets.top + 8, 20);

  return (
    <View style={[styles.root, { backgroundColor: pageBg }]}>
      {/* 最高层级悬浮 Liquid Glass 顶栏：动态滚动从玻璃背后穿过 */}
      <View pointerEvents="box-none" style={[styles.floatingHeader, { top: topBarY }]}>
        <Pressable
          onPress={handleBack}
          accessibilityRole="button"
          accessibilityLabel="返回"
          style={({ pressed }) => [pressed && styles.pressed]}
        >
          <GlassSurface dark={isDark} radius={22} style={styles.circleGlass}>
            <SemanticIcon name="chevronBack" size={20} color="#FFFFFF" />
          </GlassSurface>
        </Pressable>

        <Pressable
          onPress={() => {
            haptic.light();
            setDraftVis(defaultVis);
            setComposerOpen(true);
          }}
          accessibilityRole="button"
          accessibilityLabel="记录新动态"
          style={({ pressed }) => [pressed && styles.pressed]}
        >
          <GlassSurface dark={isDark} radius={22} style={styles.composePill}>
            <Text style={[styles.composePillText, font('500')]}>+ 记录</Text>
          </GlassSurface>
        </Pressable>
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom + 40, 48) }}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={handleRefresh} tintColor={accent} />
        }
      >
        {/* 顶部融合式风景封面（点击可自选封面照片） */}
        <Pressable
          onPress={() => {
            haptic.light();
            setCoverSheetOpen(true);
          }}
          accessibilityRole="button"
          accessibilityLabel="更换朋友圈封面"
          style={styles.coverWrap}
        >
          {coverUri ? (
            <Image source={{ uri: coverUri }} contentFit="cover" style={StyleSheet.absoluteFill} />
          ) : (
            <LinearGradient
              colors={isDark ? ['#1A293B', '#2A3D52', pageBg] : ['#4C6A8C', '#8FA8C2', pageBg]}
              locations={[0, 0.56, 1]}
              style={StyleSheet.absoluteFill}
            />
          )}
          <LinearGradient
            colors={['rgba(0,0,0,0)', isDark ? 'rgba(32,33,36,0.88)' : 'rgba(242,242,247,0.88)', pageBg]}
            locations={[0, 0.72, 1]}
            style={styles.coverMelt}
          />
        </Pressable>

        {/* 主体居中容器（平板端自动限宽单列） */}
        <View style={styles.contentColumn}>
          {/* 顶部身份行：无白边圆角矩形头像 + 朋友圈标题 */}
          <View style={styles.identityRow}>
            <View style={[styles.selfAvatar, { backgroundColor: selfTone.bg }]}>
              {selfAvatarUrl ? (
                <Image source={{ uri: selfAvatarUrl }} contentFit="cover" style={StyleSheet.absoluteFill} />
              ) : (
                <Text style={[styles.selfAvatarInitial, font('500'), { color: selfTone.text }]}>
                  {selfDisplayName.slice(0, 1)}
                </Text>
              )}
            </View>
            <View style={styles.identityMeta}>
              <Text style={[styles.pageTitle, font('700'), { color: primaryText }]}>朋友圈</Text>
              <Text style={[styles.pageSubtitle, font('400'), { color: secondaryText }]}>
                所有好友与我的最新记录
              </Text>
            </View>
          </View>

          <View style={[styles.topDivider, { backgroundColor: hairline }]} />

          {/* 开放画布动态流 / 空态（无卡片滥用） */}
          {feedPosts.length === 0 ? (
            <View style={styles.emptyWrap}>
              <SemanticIcon name="photo" size={40} color={mutedText} />
              <Text style={[styles.emptyTitle, font('500'), { color: primaryText }]}>
                还没有任何动态
              </Text>
              <Text style={[styles.emptyDesc, font('400'), { color: secondaryText }]}>
                记录此刻的想法或照片，与好友同步分享
              </Text>
              <Pressable
                onPress={() => {
                  haptic.light();
                  setDraftVis(defaultVis);
                  setComposerOpen(true);
                }}
                style={({ pressed }) => [
                  styles.emptyCta,
                  { backgroundColor: '#007AFF' },
                  pressed && styles.pressed,
                ]}
              >
                <Text style={[styles.emptyCtaText, font('500')]}>发布第一条动态</Text>
              </Pressable>
            </View>
          ) : (
            <View style={styles.feedList}>
              {feedPosts.map((post, idx) => {
                const tone = getAvatarTone(post.authorName, isDark);
                const isLast = idx === feedPosts.length - 1;
                const openAuthor = () => {
                  if (post.isMe || !post.authorId) return;
                  haptic.light();
                  router.push({
                    pathname: '/chat/moments',
                    params: { id: post.authorId, nickname: post.authorName },
                  });
                };

                return (
                  <View
                    key={post.id}
                    style={[
                      styles.feedRow,
                      !isLast && {
                        borderBottomWidth: StyleSheet.hairlineWidth,
                        borderBottomColor: hairline,
                      },
                    ]}
                  >
                    <Pressable
                      disabled={post.isMe}
                      onPress={openAuthor}
                      style={[styles.rowAvatar, { backgroundColor: tone.bg }]}
                    >
                      {post.authorAvatarUrl ? (
                        <Image
                          source={{ uri: post.authorAvatarUrl }}
                          contentFit="cover"
                          style={StyleSheet.absoluteFill}
                        />
                      ) : (
                        <Text style={[styles.rowAvatarInitial, font('500'), { color: tone.text }]}>
                          {post.authorName.slice(0, 1)}
                        </Text>
                      )}
                    </Pressable>

                    <View style={styles.rowBody}>
                      <Pressable disabled={post.isMe} onPress={openAuthor}>
                        <Text style={[styles.authorName, font('500'), { color: primaryText }]}>
                          {post.authorName}
                        </Text>
                      </Pressable>

                      {post.content ? (
                        <Text style={[styles.postText, font('400'), { color: primaryText }]}>
                          {post.content}
                        </Text>
                      ) : null}

                      {post.imageUris.length > 0 && (
                        <View style={styles.photoGrid}>
                          {post.imageUris.map((uri, pIdx) => (
                            <Image
                              key={`${post.id}_${pIdx}`}
                              source={{ uri }}
                              contentFit="cover"
                              style={[
                                styles.photoTile,
                                post.imageUris.length === 1 && styles.photoSingle,
                              ]}
                            />
                          ))}
                        </View>
                      )}

                      <View style={styles.metaBar}>
                        <Text style={[styles.metaTime, font('400'), { color: mutedText }]}>
                          {formatMomentTime(post.createdAt)}
                        </Text>

                        <View style={styles.metaActions}>
                          {post.isMe ? (
                            <Pressable
                              onPress={() => handleDelete(post)}
                              hitSlop={10}
                              accessibilityRole="button"
                              accessibilityLabel="删除动态"
                            >
                              <SemanticIcon name="trash" size={15} color={mutedText} />
                            </Pressable>
                          ) : null}
                          <Pressable
                            onPress={() => toggleLike(post.id)}
                            hitSlop={10}
                            accessibilityRole="button"
                            accessibilityLabel={post.liked ? '取消点赞' : '点赞'}
                          >
                            <Ionicons
                              name={post.liked ? 'heart' : 'heart-outline'}
                              size={16}
                              color={post.liked ? likedColor : mutedText}
                            />
                          </Pressable>
                        </View>
                      </View>
                    </View>
                  </View>
                );
              })}
            </View>
          )}
        </View>
      </ScrollView>

      {/* 更换封面统一 Action Sheet */}
      <ActionSheetModal
        visible={coverSheetOpen}
        title="更换主页与朋友圈封面"
        onClose={() => setCoverSheetOpen(false)}
        actions={[
          {
            label: '从相册选择照片',
            tone: 'accent',
            onPress: () => {
              setCoverSheetOpen(false);
              setCoverPickerOpen(true);
            },
          },
          ...(coverUri
            ? [
                {
                  label: '恢复默认风景封面',
                  tone: 'destructive' as const,
                  onPress: handleResetCover,
                },
              ]
            : []),
        ]}
      />

      <ChatMediaPickerSheet
        visible={coverPickerOpen}
        onClose={() => setCoverPickerOpen(false)}
        mediaTypes="photo"
        maxSelection={1}
        title="选择封面照片"
        confirmLabel="使用"
        onSendAssets={handlePickedCoverAssets}
      />

      {/* 发布动态 Modal：开放画布 + 底部 Liquid Glass 控制栏 */}
      <Modal
        visible={composerOpen}
        transparent={false}
        animationType="slide"
        onRequestClose={() => setComposerOpen(false)}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={[styles.composerRoot, { backgroundColor: pageBg }]}
        >
          <View style={[styles.composerTopBar, { paddingTop: Math.max(insets.top + 8, 16) }]}>
            <Pressable
              onPress={() => setComposerOpen(false)}
              accessibilityRole="button"
              accessibilityLabel="关闭"
            >
              <GlassSurface dark={isDark} radius={22} style={styles.circleGlass}>
                <SemanticIcon name="close" size={18} color={primaryText} />
              </GlassSurface>
            </Pressable>

            <Pressable
              onPress={() => {
                void handlePublish();
              }}
              accessibilityRole="button"
              accessibilityLabel="发表动态"
              style={({ pressed }) => [pressed && styles.pressed]}
            >
              <GlassSurface dark={isDark} radius={22} style={styles.publishGlassPill}>
                <Text style={[styles.publishPillText, font('600'), { color: accent }]}>发表</Text>
              </GlassSurface>
            </Pressable>
          </View>

          <ScrollView
            contentContainerStyle={styles.composerBody}
            keyboardShouldPersistTaps="handled"
          >
            <TextInput
              style={[styles.composerInput, font('400'), { color: primaryText }]}
              placeholder="写下此刻的想法..."
              placeholderTextColor={mutedText}
              multiline
              textAlignVertical="top"
              value={draftText}
              onChangeText={setDraftText}
              maxLength={500}
              autoFocus
            />

            {draftImages.length > 0 && (
              <View style={styles.draftPhotoGrid}>
                {draftImages.map((uri, idx) => (
                  <View key={`${uri}_${idx}`} style={styles.draftPhotoWrap}>
                    <Image source={{ uri }} contentFit="cover" style={StyleSheet.absoluteFill} />
                    <Pressable
                      onPress={() => setDraftImages((prev) => prev.filter((_, i) => i !== idx))}
                      style={styles.removePhotoBtn}
                    >
                      <Ionicons name="close" size={14} color="#ffffff" />
                    </Pressable>
                  </View>
                ))}
              </View>
            )}
          </ScrollView>

          {/* 底部悬浮 Liquid Glass 控制栏 */}
          <View style={[styles.composerBottomWrap, { paddingBottom: Math.max(insets.bottom + 10, 16) }]}>
            <GlassSurface dark={isDark} radius={26} style={styles.composerGlassBar}>
              <Pressable
                onPress={() => {
                  Keyboard.dismiss();
                  setPhotoPickerOpen(true);
                }}
                style={({ pressed }) => [styles.toolbarBtn, pressed && styles.pressed]}
              >
                <SemanticIcon name="photo" size={20} color={accent} />
                <Text style={[styles.toolbarLabel, font('500'), { color: primaryText }]}>
                  照片{draftImages.length > 0 ? ` (${draftImages.length}/6)` : ''}
                </Text>
              </Pressable>

              <Pressable
                onPress={() => {
                  haptic.selection();
                  const curIdx = VISIBILITY_OPTIONS.findIndex((v) => v.key === draftVis);
                  const next = VISIBILITY_OPTIONS[(curIdx + 1) % VISIBILITY_OPTIONS.length] ?? VISIBILITY_OPTIONS[0]!;
                  setDraftVis(next.key);
                }}
                style={({ pressed }) => [styles.toolbarBtn, pressed && styles.pressed]}
              >
                <Ionicons name="eye-outline" size={18} color={secondaryText} />
                <Text style={[styles.toolbarLabel, font('400'), { color: secondaryText }]}>
                  {VISIBILITY_OPTIONS.find((v) => v.key === draftVis)?.label}
                </Text>
              </Pressable>
            </GlassSurface>
          </View>

          <ChatMediaPickerSheet
            inline
            visible={photoPickerOpen}
            onClose={() => setPhotoPickerOpen(false)}
            mediaTypes="photo"
            maxSelection={Math.max(1, 6 - draftImages.length)}
            title="选择配图"
            confirmLabel="添加"
            onSendAssets={handlePickedMomentAssets}
          />
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  scroll: { flex: 1 },
  floatingHeader: {
    position: 'absolute',
    left: 20,
    right: 20,
    zIndex: 20,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  circleGlass: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  composePill: {
    height: 44,
    paddingHorizontal: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  composePillText: {
    color: '#FFFFFF',
    fontSize: 15,
  },
  coverWrap: {
    height: 236,
    width: '100%',
    overflow: 'hidden',
  },
  coverMelt: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 120,
  },
  contentColumn: {
    width: '100%',
    maxWidth: 740,
    alignSelf: 'center',
    paddingHorizontal: 20,
    marginTop: -68,
  },
  identityRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  selfAvatar: {
    width: 58,
    height: 58,
    borderRadius: 14,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  selfAvatarInitial: {
    fontSize: 24,
  },
  identityMeta: {
    flex: 1,
    gap: 3,
  },
  pageTitle: {
    fontSize: 26,
    lineHeight: 32,
  },
  pageSubtitle: {
    fontSize: 13,
    lineHeight: 18,
  },
  topDivider: {
    height: StyleSheet.hairlineWidth,
    marginTop: 18,
    marginBottom: 8,
  },
  emptyWrap: {
    alignItems: 'center',
    paddingVertical: 72,
    paddingHorizontal: 24,
  },
  emptyTitle: {
    fontSize: 18,
    marginTop: 16,
  },
  emptyDesc: {
    fontSize: 14,
    marginTop: 8,
    textAlign: 'center',
    lineHeight: 20,
  },
  emptyCta: {
    marginTop: 24,
    height: 48,
    paddingHorizontal: 28,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyCtaText: {
    color: '#FFFFFF',
    fontSize: 16,
  },
  feedList: {
    paddingTop: 6,
  },
  feedRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 14,
    paddingVertical: 18,
  },
  rowAvatar: {
    width: 40,
    height: 40,
    borderRadius: 10,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 2,
  },
  rowAvatarInitial: {
    fontSize: 17,
  },
  rowBody: {
    flex: 1,
  },
  authorName: {
    fontSize: 15,
    lineHeight: 20,
    marginBottom: 6,
  },
  postText: {
    fontSize: 15,
    lineHeight: 23,
    marginBottom: 10,
  },
  photoGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 10,
  },
  photoTile: {
    width: 108,
    height: 108,
    borderRadius: 10,
    backgroundColor: '#25262B',
  },
  photoSingle: {
    width: 224,
    height: 136,
  },
  metaBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 2,
  },
  metaTime: {
    fontSize: 12,
  },
  metaActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 18,
  },
  composerRoot: {
    flex: 1,
  },
  composerTopBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingBottom: 12,
  },
  publishGlassPill: {
    height: 44,
    minWidth: 76,
    paddingHorizontal: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  publishPillText: {
    fontSize: 15,
  },
  composerBody: {
    paddingHorizontal: 22,
    paddingTop: 10,
    paddingBottom: 100,
    gap: 18,
    maxWidth: 740,
    width: '100%',
    alignSelf: 'center',
  },
  composerInput: {
    minHeight: 160,
    fontSize: 17,
    lineHeight: 26,
  },
  draftPhotoGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  draftPhotoWrap: {
    width: 96,
    height: 96,
    borderRadius: 12,
    overflow: 'hidden',
    position: 'relative',
  },
  removePhotoBtn: {
    position: 'absolute',
    top: 4,
    right: 4,
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: 'rgba(0,0,0,0.65)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  composerBottomWrap: {
    paddingHorizontal: 20,
    paddingTop: 8,
    maxWidth: 740,
    width: '100%',
    alignSelf: 'center',
  },
  composerGlassBar: {
    height: 52,
    paddingHorizontal: 18,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  toolbarBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 6,
  },
  toolbarLabel: {
    fontSize: 14,
  },
  pressed: Platform.OS === 'ios' ? { opacity: 0.72 } : {},
});
