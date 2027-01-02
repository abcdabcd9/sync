import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  DeviceEventEmitter,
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
  useWindowDimensions,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { File, Paths } from 'expo-file-system';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAppTheme } from '../../context/ThemeContext';
import { useAuth } from '../../hooks/useAuth';
import { useAppSettings } from '../../hooks/useAppSettings';
import { useProfileCache } from '../../hooks/profile/useProfileCache';
import { useQuery } from 'convex/react';
import { api } from '../../../convex/_generated/api';
import {
  cancelPendingMomentCreate,
  enqueueOutboxOp,
  onOutboxMomentSynced,
  useOutboxAllFriendMetaOverlay,
  useOutboxDeletedMomentIds,
  useOutboxMomentLikeOverlay,
  useOutboxProfileOverlay,
} from '../../services/offlineOutbox';
import { registerColdStartUserHydrator } from '../../services/coldStartHydration';
import { getCachedFriendsListSync } from '../../hooks/chat/useChatList';
import { useSignedMediaUrl } from '../../hooks/chat/useSignedMediaUrl';
import {
  getLocalProfileMediaSync,
  setLocalAvatarImmediate,
  setLocalProfileMediaSync,
  useLocalAvatarUri,
} from '../../services/avatarDiskCache';
import { haptic } from '../../constants/haptics';
import ChatAvatar from '../../components/chat/ChatAvatar';
import GlassSurface from '../../components/ui/GlassSurface';
import SemanticIcon from '../../components/ui/SemanticIcon';
import ActionSheetModal from '../../components/ui/ActionSheetModal';
import ChatMediaPickerSheet, { type PickedMediaAsset } from '../../components/chat/ChatMediaPickerSheet';
import { pickSingleSystemPhoto, saveNormalizedProfileImage } from '../../utils/profileImage';
import { useSharedTypography } from '../../components/ui/sharedTypography';

type MomentVisibility = 'all' | 'friends' | 'partner' | 'self';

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

interface MomentsMemoryEntry {
  localPosts: LocalMomentPost[];
  remotePosts: MomentFeedPost[];
  likes: Record<string, boolean>;
  coverUri: string | null;
}

const momentsMemoryStore = new Map<string, MomentsMemoryEntry>();

export function clearMomentsMemoryForUser(uid: string | null | undefined): void {
  if (!uid) return;
  momentsMemoryStore.delete(uid);
}

registerColdStartUserHydrator('moments', async (uid: string) => {
  if (momentsMemoryStore.has(uid)) return;
  try {
    const [rawPosts, rawRemote, rawLikes, rawCover] = await Promise.all([
      AsyncStorage.getItem(`@sync_moments_v1_${uid}`).catch(() => null),
      AsyncStorage.getItem(`@sync_moments_remote_v1_${uid}`).catch(() => null),
      AsyncStorage.getItem(`@sync_moments_likes_v1_${uid}`).catch(() => null),
      AsyncStorage.getItem(`@profile_cover_${uid}`).catch(() => null),
    ]);
    let localPosts: LocalMomentPost[] = [];
    let remotePosts: MomentFeedPost[] = [];
    let likes: Record<string, boolean> = {};
    if (rawPosts) {
      try {
        const p = JSON.parse(rawPosts);
        if (Array.isArray(p)) localPosts = p as LocalMomentPost[];
      } catch {}
    }
    if (rawRemote) {
      try {
        const p = JSON.parse(rawRemote);
        if (Array.isArray(p)) remotePosts = p as MomentFeedPost[];
      } catch {}
    }
    if (rawLikes) {
      try {
        const p = JSON.parse(rawLikes);
        if (p && typeof p === 'object') likes = p as Record<string, boolean>;
      } catch {}
    }
    momentsMemoryStore.set(uid, {
      localPosts,
      remotePosts,
      likes,
      coverUri: rawCover || null,
    });
  } catch {}
});

function MomentPhoto({ uri, style }: { uri: string; style: import('react-native').StyleProp<import('expo-image').ImageStyle> }) {
  const { url } = useSignedMediaUrl(uri);
  if (!url) {
    return <View style={[style, { backgroundColor: 'rgba(142,142,147,0.16)' }]} />;
  }
  return (
    <Image
      source={{ uri: url, cacheKey: uri }}
      contentFit="cover"
      cachePolicy="memory-disk"
      transition={0}
      style={style}
    />
  );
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
  const { width: winWidth } = useWindowDimensions();
  const { user, isConvexAuthenticated } = useAuth()!;
  const friendMetaOverlays = useOutboxAllFriendMetaOverlay(user?.id);
  const pendingDeletedMoments = useOutboxDeletedMomentIds(user?.id);
  const [failedCoverUri, setFailedCoverUri] = useState<string | null>(null);
  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('SYNC_NETWORK_RECONNECTED', () => {
      setFailedCoverUri(null);
    });
    return () => sub.remove();
  }, []);
  const { settings } = useAppSettings();
  const { profile, updateLocalProfile } = useProfileCache(user);

  const uid = user?.id || 'guest';
  const initialMomentsMem = momentsMemoryStore.get(uid);
  const storageKey = `@sync_moments_v1_${uid}`;
  const remoteCacheKey = `@sync_moments_remote_v1_${uid}`;
  const likesKey = `@sync_moments_likes_v1_${uid}`;
  const coverKey = `@profile_cover_${uid}`;
  const defaultVis: MomentVisibility =
    settings.momentsVisibility === 'self'
      ? 'self'
      : settings.momentsVisibility === 'all'
        ? 'all'
        : 'friends';

  const pageBg = isDark ? '#202124' : '#F2F2F7';
  const primaryText = isDark ? '#F5F5F7' : '#17171A';
  const secondaryText = isDark ? '#A6A6AE' : '#6B6B73';
  const mutedText = isDark ? '#787880' : '#8E8E93';
  const hairline = isDark ? '#2F3035' : '#E2E2E8';
  const accent = isDark ? '#0A84FF' : '#007AFF';
  const likedColor = isDark ? '#E06C65' : '#D9534F';

  const profileOverlay = useOutboxProfileOverlay(user?.id);
  const selfDisplayName =
    profileOverlay?.nickname?.trim() ||
    profile?.nickname?.trim() ||
    profile?.username?.trim() ||
    user?.email?.split('@')[0] ||
    '我';
  const selfAvatarUrl = profileOverlay?.avatarLocalUri || profile?.avatar_url || null;

  const [localState, setLocalState] = useState<{ owner: string; posts: LocalMomentPost[] }>(() => ({
    owner: uid,
    posts: initialMomentsMem?.localPosts ?? [],
  }));
  const localPosts = useMemo(
    () => (localState.owner === uid ? localState.posts : []),
    [localState, uid],
  );
  const setLocalPosts = useCallback(
    (updater: LocalMomentPost[] | ((prev: LocalMomentPost[]) => LocalMomentPost[])) => {
      setLocalState((prev) => {
        const base = prev.owner === uid ? prev.posts : [];
        const next = typeof updater === 'function' ? updater(base) : updater;
        return { owner: uid, posts: next };
      });
    },
    [uid],
  );

  const [cachedRemoteState, setCachedRemoteState] = useState<{
    owner: string;
    posts: MomentFeedPost[];
  }>(() => ({ owner: uid, posts: initialMomentsMem?.remotePosts ?? [] }));
  const cachedRemotePosts = useMemo(
    () => (cachedRemoteState.owner === uid ? cachedRemoteState.posts : []),
    [cachedRemoteState, uid],
  );

  const [localOnlyLikes, setLocalOnlyLikes] = useState<Record<string, boolean>>(
    () => initialMomentsMem?.likes ?? {},
  );
  const [hydratedOwner, setHydratedOwner] = useState<string | null>(() =>
    initialMomentsMem ? uid : null,
  );
  const [refreshing, setRefreshing] = useState(false);

  const remoteRows = useQuery(
    api.social.listMoments,
    user && isConvexAuthenticated ? { limit: 60 } : 'skip',
  );
  const pendingLikeOverlay = useOutboxMomentLikeOverlay(user?.id);

  // 离线动态自动上云成功后，立刻清理对应的本地待发占位条，避免重复展示
  useEffect(() => {
    return onOutboxMomentSynced((localId) => {
      setLocalPosts((prev) => {
        const next = prev.filter((p) => p.id !== localId);
        if (next.length !== prev.length) {
          AsyncStorage.setItem(storageKey, JSON.stringify(next)).catch(() => {});
        }
        return next;
      });
    });
  }, [storageKey, setLocalPosts]);

  const [coverState, setCoverState] = useState<{ owner: string; uri: string | null }>(() => ({
    owner: uid,
    uri: initialMomentsMem?.coverUri ?? getLocalProfileMediaSync(user?.id, 'cover'),
  }));
  const rawCoverUri =
    profileOverlay?.clearCover
      ? null
      : profileOverlay?.coverLocalUri ||
        (coverState.owner === uid ? coverState.uri : getLocalProfileMediaSync(user?.id, 'cover')) ||
        (profile !== null ? (profile.cover_url ?? null) : undefined);
  const { uri: resolvedCoverUri, markBroken: markCoverBroken } = useLocalAvatarUri(
    user?.id ?? null,
    rawCoverUri,
    'cover',
    { allowFallbackWhenNull: false },
  );
  const setCoverUri = useCallback(
    (uri: string | null) => {
      setLocalProfileMediaSync(user?.id, 'cover', uri);
      setCoverState({ owner: uid, uri });
      const prevMem = momentsMemoryStore.get(uid);
      if (prevMem) {
        momentsMemoryStore.set(uid, { ...prevMem, coverUri: uri });
      }
    },
    [uid, user?.id],
  );
  const [coverSheetOpen, setCoverSheetOpen] = useState(false);
  const [coverPickerOpen, setCoverPickerOpen] = useState(false);

  const [composerOpen, setComposerOpen] = useState(false);
  const [photoPickerOpen, setPhotoPickerOpen] = useState(false);
  const [draftText, setDraftText] = useState('');
  const [draftImages, setDraftImages] = useState<string[]>([]);
  const [draftVis, setDraftVis] = useState<MomentVisibility>(defaultVis);
  const [deletedRemoteState, setDeletedRemoteState] = useState<{ owner: string; ids: string[] }>({
    owner: uid,
    ids: [],
  });
  const deletedRemoteIds = useMemo(
    () => (deletedRemoteState.owner === uid ? deletedRemoteState.ids : []),
    [deletedRemoteState, uid],
  );
  const setDeletedRemoteIds = useCallback(
    (updater: (prev: string[]) => string[]) => {
      setDeletedRemoteState((prev) => {
        const base = prev.owner === uid ? prev.ids : [];
        return { owner: uid, ids: updater(base) };
      });
    },
    [uid],
  );

  // 1. Load local cache (posts, remote snapshot, likes, custom cover) — 切号时显式重置
  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setDeletedRemoteState({ owner: uid, ids: [] });
      setComposerOpen(false);
      setCoverSheetOpen(false);
      setCoverPickerOpen(false);
      setPhotoPickerOpen(false);
    });
    Promise.all([
      AsyncStorage.getItem(storageKey).catch(() => null),
      AsyncStorage.getItem(remoteCacheKey).catch(() => null),
      AsyncStorage.getItem(likesKey).catch(() => null),
      AsyncStorage.getItem(coverKey).catch(() => null),
    ]).then(([rawPosts, rawRemote, rawLikes, rawCover]) => {
      if (cancelled) return;
      let nextPosts: LocalMomentPost[] = [];
      if (rawPosts) {
        try {
          const parsed = JSON.parse(rawPosts) as LocalMomentPost[];
          if (Array.isArray(parsed)) nextPosts = parsed;
        } catch {}
      }
      let nextRemote: MomentFeedPost[] = [];
      if (rawRemote) {
        try {
          const parsed = JSON.parse(rawRemote) as MomentFeedPost[];
          if (Array.isArray(parsed)) nextRemote = parsed;
        } catch {}
      }
      let nextLikes: Record<string, boolean> = {};
      if (rawLikes) {
        try {
          const parsed = JSON.parse(rawLikes) as Record<string, boolean>;
          if (parsed && typeof parsed === 'object') nextLikes = parsed;
        } catch {}
      }
      momentsMemoryStore.set(uid, {
        localPosts: nextPosts,
        remotePosts: nextRemote,
        likes: nextLikes,
        coverUri: rawCover || null,
      });
      setLocalState({ owner: uid, posts: nextPosts });
      setCachedRemoteState({ owner: uid, posts: nextRemote });
      setLocalOnlyLikes(nextLikes);
      setCoverState({ owner: uid, uri: rawCover || null });
      setHydratedOwner(uid);
    });
    return () => {
      cancelled = true;
    };
  }, [uid, storageKey, remoteCacheKey, likesKey, coverKey]);

  // 2. Convex 实时响应的朋友圈动态流（离线冷启动无缝回退到本地快照）
  const currentUserId = user?.id ?? null;
  const liveRemotePosts = useMemo<MomentFeedPost[] | null>(() => {
    if (!remoteRows || !currentUserId) return null;
    const cachedFriends = getCachedFriendsListSync(currentUserId) ?? [];
    const friendRemarkMap = new Map<string, string>();
    for (const f of cachedFriends) {
      if (f.id && f.remark?.trim()) friendRemarkMap.set(f.id, f.remark.trim());
    }
    return remoteRows.map((row) => {
      const isMe = row.authorId === currentUserId;
      const vis: MomentVisibility =
        row.visibility === 'self' || row.visibility === 'partner' || row.visibility === 'all'
          ? row.visibility
          : 'friends';
      const overlayRemark = friendMetaOverlays[row.authorId]?.remark;
      const resolvedAuthorName = isMe
        ? selfDisplayName
        : (overlayRemark !== undefined ? overlayRemark.trim() : friendRemarkMap.get(row.authorId)) ||
          row.authorName ||
          '好友';
      return {
        id: row.id,
        authorId: row.authorId,
        authorName: resolvedAuthorName,
        authorAvatarUrl: isMe ? selfAvatarUrl : row.authorAvatar ?? null,
        isMe,
        content: row.content || '',
        imageUris: row.mediaUrls ?? [],
        visibility: vis,
        liked: Boolean(row.likedByMe),
        createdAt: row.createdAt,
        source: 'remote',
      };
    });
  }, [remoteRows, currentUserId, selfDisplayName, selfAvatarUrl, friendMetaOverlays]);

  useEffect(() => {
    if (!liveRemotePosts || !currentUserId) return;
    const prevMem = momentsMemoryStore.get(currentUserId);
    momentsMemoryStore.set(currentUserId, {
      localPosts: prevMem?.localPosts ?? [],
      remotePosts: liveRemotePosts,
      likes: prevMem?.likes ?? {},
      coverUri: prevMem?.coverUri ?? null,
    });
    AsyncStorage.setItem(remoteCacheKey, JSON.stringify(liveRemotePosts)).catch(() => {});
  }, [liveRemotePosts, currentUserId, remoteCacheKey]);

  const remotePosts = useMemo<MomentFeedPost[]>(() => {
    if (liveRemotePosts) return liveRemotePosts;
    return cachedRemotePosts.map((p) =>
      p.isMe ? { ...p, authorName: selfDisplayName, authorAvatarUrl: selfAvatarUrl } : p,
    );
  }, [liveRemotePosts, cachedRemotePosts, selfDisplayName, selfAvatarUrl]);

  const feedPosts = useMemo<MomentFeedPost[]>(() => {
    const pendingDeleted = new Set<string>(pendingDeletedMoments);
    for (const id of deletedRemoteIds) pendingDeleted.add(id);
    const visibleRemote = remotePosts.filter((p) => !pendingDeleted.has(p.id));
    const remoteIds = new Set(visibleRemote.map((p) => p.id));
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
        liked: Boolean(localOnlyLikes[lp.id] ?? lp.liked),
        createdAt: lp.createdAt,
        source: 'local',
      }));
    const merged = [
      ...visibleRemote.map((rp) => {
        const overlayRemark = !rp.isMe ? friendMetaOverlays[rp.authorId]?.remark : undefined;
        return {
          ...rp,
          ...(overlayRemark && overlayRemark.trim() ? { authorName: overlayRemark.trim() } : {}),
          liked: rp.id in pendingLikeOverlay ? Boolean(pendingLikeOverlay[rp.id]) : rp.liked,
        };
      }),
      ...localMapped,
    ];
    return merged.sort((a, b) => b.createdAt - a.createdAt);
  }, [remotePosts, localPosts, localOnlyLikes, pendingLikeOverlay, pendingDeletedMoments, deletedRemoteIds, uid, selfDisplayName, selfAvatarUrl, friendMetaOverlays]);

  const commitLocalPosts = useCallback(
    (updater: (prev: LocalMomentPost[]) => LocalMomentPost[]) => {
      setLocalPosts((prev) => {
        const next = updater(prev);
        const prevMem = momentsMemoryStore.get(uid);
        momentsMemoryStore.set(uid, {
          localPosts: next,
          remotePosts: prevMem?.remotePosts ?? [],
          likes: prevMem?.likes ?? {},
          coverUri: prevMem?.coverUri ?? null,
        });
        AsyncStorage.setItem(storageKey, JSON.stringify(next)).catch(() => {});
        return next;
      });
    },
    [storageKey, setLocalPosts, uid],
  );

  const toggleLike = (post: MomentFeedPost) => {
    haptic.selection();
    const nextLiked = !post.liked;
    if (post.source === 'remote' && user?.id) {
      enqueueOutboxOp(user.id, {
        kind: 'social.setMomentLike',
        payload: { momentId: post.id, liked: nextLiked },
      });
    } else {
      setLocalOnlyLikes((prev) => {
        const next = { ...prev, [post.id]: nextLiked };
        const prevMem = momentsMemoryStore.get(uid);
        if (prevMem) {
          momentsMemoryStore.set(uid, { ...prevMem, likes: next });
        }
        AsyncStorage.setItem(likesKey, JSON.stringify(next)).catch(() => {});
        return next;
      });
    }
  };

  const handlePickedMomentAssets = (assets: PickedMediaAsset[]) => {
    if (!assets.length) return;
    const saved = assets.map((a) => persistLocalPhoto(a.uri, uid));
    setDraftImages((prev) => [...prev, ...saved].slice(0, 6));
    haptic.light();
  };

  const applyCoverSourceUri = async (sourceUri: string) => {
    if (!sourceUri) return;
    const saved = await saveNormalizedProfileImage(sourceUri, 'profile_cover', uid, 1920);
    setCoverUri(saved);
    if (user?.id) {
      void setLocalAvatarImmediate(user.id, 'cover', saved);
    }
    AsyncStorage.setItem(coverKey, saved).catch(() => {});
    haptic.success();
    if (user?.id) {
      enqueueOutboxOp(user.id, {
        kind: 'profile.update',
        payload: { coverLocalUri: saved },
      });
    }
  };

  const handlePickedCoverAssets = (assets: PickedMediaAsset[]) => {
    const first = assets[0];
    if (!first?.uri) return;
    void applyCoverSourceUri(first.uri);
  };

  const handlePickCoverSystem = async () => {
    setCoverSheetOpen(false);
    const uri = await pickSingleSystemPhoto({ quality: 0.85 });
    if (uri) await applyCoverSourceUri(uri);
  };

  const handleResetCover = () => {
    setCoverSheetOpen(false);
    setCoverUri(null);
    AsyncStorage.removeItem(coverKey).catch(() => {});
    if (user?.id) {
      void setLocalAvatarImmediate(user.id, 'cover', null);
      updateLocalProfile({ id: user.id, cover_url: null });
      enqueueOutboxOp(user.id, {
        kind: 'profile.update',
        payload: { clearCover: true },
      });
    }
    haptic.light();
  };

  const handlePublish = async () => {
    const content = draftText.trim();
    const imagesToUpload = [...draftImages];
    const visToSave = draftVis;
    if (!content && imagesToUpload.length === 0) {
      Alert.alert('请输入内容', '至少输入一段文字或选择一张照片。');
      return;
    }
    const localId = `mom_${Date.now()}`;
    const entry: LocalMomentPost = {
      id: localId,
      content,
      imageUris: imagesToUpload,
      visibility: visToSave,
      liked: false,
      createdAt: Date.now(),
    };
    commitLocalPosts((prev) => [entry, ...prev]);
    setDraftText('');
    setDraftImages([]);
    setDraftVis(defaultVis);
    setComposerOpen(false);
    haptic.success();

    if (user?.id) {
      const convexVis: 'all' | 'friends' | 'partner' | 'self' =
        visToSave === 'self' || visToSave === 'partner' || visToSave === 'all' ? visToSave : 'friends';
      enqueueOutboxOp(user.id, {
        kind: 'social.createMoment',
        payload: {
          localId,
          content,
          localMediaUris: imagesToUpload,
          visibility: convexVis,
        },
      });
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
        onPress: () => {
          commitLocalPosts((prev) => prev.filter((p) => p.id !== post.id));
          if (post.source === 'local' && user?.id) {
            cancelPendingMomentCreate(user.id, post.id);
          } else if (post.source === 'remote' && user?.id) {
            setDeletedRemoteIds((prev) => (prev.includes(post.id) ? prev : [...prev, post.id]));
            enqueueOutboxOp(user.id, {
              kind: 'social.deleteMoment',
              payload: { momentId: post.id },
            });
          }
          haptic.success();
        },
      },
    ]);
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    setTimeout(() => setRefreshing(false), 350);
  };

  const handleBack = () => {
    haptic.light();
    if (router.canGoBack()) router.back();
    else router.replace('/');
  };

  const topBarY = Math.max(insets.top + 8, 20);
  const contentWidth = Math.min(winWidth, 740);
  const responsiveTileSize = Math.max(
    72,
    Math.min(112, Math.floor((contentWidth - 40 - 42 - 12 - 16) / 3)),
  );
  const photoTilePlaceholderBg = isDark ? '#25262B' : '#E5E5EA';
  const showCoverImage = Boolean(
    !profileOverlay?.clearCover && resolvedCoverUri && failedCoverUri !== resolvedCoverUri,
  );

  return (
    <View style={[styles.root, { backgroundColor: pageBg }]}>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      {/* 最高层级悬浮 Liquid Glass 顶栏：动态滚动从玻璃背后穿过 */}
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
          <GlassSurface dark={isDark} radius={22} style={styles.circleGlass}>
            <SemanticIcon name="chevronBack" size={20} color={isDark ? '#FFFFFF' : '#17171A'} />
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
            <Text style={[styles.composePillText, font('500'), { color: isDark ? '#FFFFFF' : '#17171A' }]}>
              + 记录
            </Text>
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
          {showCoverImage && resolvedCoverUri ? (
            <Image
              source={{ uri: resolvedCoverUri }}
              contentFit="cover"
              cachePolicy="memory-disk"
              transition={0}
              recyclingKey={user?.id ? `moments-cover-${user.id}` : 'moments-cover'}
              style={StyleSheet.absoluteFill}
              onError={() => {
                markCoverBroken(resolvedCoverUri);
                setFailedCoverUri(resolvedCoverUri);
              }}
            />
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
            <ChatAvatar
              seed={user?.id || selfDisplayName}
              cacheEntityId={user?.id ?? null}
              name={selfDisplayName}
              avatarUrl={selfAvatarUrl}
              size={54}
              radius={14}
              dark={isDark}
            />
            <View style={styles.identityMeta}>
              <Text style={[styles.pageTitle, font('700'), { color: primaryText }]}>朋友圈</Text>
              <Text style={[styles.pageSubtitle, font('400'), { color: secondaryText }]}>
                所有好友与我的最新记录
              </Text>
            </View>
          </View>

          <View style={[styles.topDivider, { backgroundColor: hairline }]} />

          {/* 开放画布动态流 / 空态（本地缓存未水合完前绝不闪现空态） */}
          {feedPosts.length === 0 ? (
            hydratedOwner !== uid && remoteRows === undefined ? null : (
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
                  { backgroundColor: accent },
                  pressed && styles.pressed,
                ]}
              >
                <Text style={[styles.emptyCtaText, font('500')]}>发布第一条动态</Text>
              </Pressable>
            </View>
            )
          ) : (
            <View style={styles.feedList}>
              {feedPosts.map((post, idx) => {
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
                    <Pressable disabled={post.isMe} onPress={openAuthor}>
                      <ChatAvatar
                        seed={post.authorId || post.authorName}
                        cacheEntityId={post.authorId || null}
                        name={post.authorName}
                        avatarUrl={post.authorAvatarUrl}
                        size={42}
                        radius={11}
                        dark={isDark}
                      />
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
                            <MomentPhoto
                              key={`${post.id}_${pIdx}`}
                              uri={uri}
                              style={[
                                styles.photoTile,
                                {
                                  width: responsiveTileSize,
                                  height: responsiveTileSize,
                                  backgroundColor: photoTilePlaceholderBg,
                                },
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
                            onPress={() => toggleLike(post)}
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
          {
            label: '使用系统相册选择',
            onPress: () => {
              void handlePickCoverSystem();
            },
          },
          ...(resolvedCoverUri || profile?.cover_url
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
        onFallbackSystemPicker={() => {
          void handlePickCoverSystem();
        }}
        onSendAssets={handlePickedCoverAssets}
      />

      {/* 发布动态 Modal：开放画布 + 底部 Liquid Glass 控制栏 */}
      <Modal
        visible={composerOpen}
        transparent={false}
        presentationStyle="fullScreen"
        supportedOrientations={['portrait', 'portrait-upside-down', 'landscape', 'landscape-left', 'landscape-right']}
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
                    <Image
                      source={{ uri }}
                      contentFit="cover"
                      cachePolicy="memory-disk"
                      transition={0}
                      style={StyleSheet.absoluteFill}
                    />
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
