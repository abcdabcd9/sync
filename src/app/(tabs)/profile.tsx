import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Platform, Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { File, Paths } from 'expo-file-system';
import { useFocusEffect, useRouter } from 'expo-router';

import { useAppTheme } from '../../context/ThemeContext';
import { useAuth } from '../../hooks/useAuth';
import { useOwnerKey } from '../../hooks/useOwnerKey';
import { useProfileCache } from '../../hooks/profile/useProfileCache';
import { useHealthData } from '../../hooks/useHealthData';
import { useChatFavorites } from '../../hooks/chat/useChatFavorites';
import { useWatchHistory } from '../../hooks/browser/useWatchHistory';
import { haptic } from '../../constants/haptics';
import { supabase } from '../../services/supabase';
import ProfileMainView from '../../components/profile/ProfileMainView';
import ChatMediaPickerSheet, { type PickedMediaAsset } from '../../components/chat/ChatMediaPickerSheet';
import AppleSpringModal from '../../components/ui/AppleSpringModal';
import GlassSurface from '../../components/ui/GlassSurface';
import { useSharedTypography } from '../../components/ui/sharedTypography';
import { profileColors } from '../../components/profile/profileDesign';

/**
 * 「我的」主页（Figma `08 · 个人中心` — `385:19076` / `416:5802` / `427:3921` / `427:4099`）：
 * 完整接入实时用户资料（Cache-First）、搭子关系、好友数、观影记录数、收藏数与全部快捷入口。
 * 性能优化：不再重复挂载整套 useChatList（避免与聊天页并发订阅 Realtime 及重复拉全量消息），
 * 改为仅读取本地好友缓存 + 聚焦时单次 head count 计数查询。
 */
export default function ProfileScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? profileColors.dark : profileColors.light;
  const font = useSharedTypography();
  const router = useRouter();
  const { user } = useAuth()!;
  const { ownerKey } = useOwnerKey();

  const { profile, loading: loadingProfile, refresh } = useProfileCache(user);
  const health = useHealthData();
  const { count: favoritesCount } = useChatFavorites(user);
  const { watchList } = useWatchHistory(user?.id);

  const [localAvatarUri, setLocalAvatarUri] = useState<string | null>(null);
  const [localCoverUri, setLocalCoverUri] = useState<string | null>(null);
  const [coverSheetOpen, setCoverSheetOpen] = useState(false);
  const [coverPickerOpen, setCoverPickerOpen] = useState(false);
  const [friendsCountState, setFriendsCountState] = useState<{
    ownerKey: string;
    count: number;
  }>({ ownerKey, count: 0 });

  const [partnerInfo, setPartnerInfo] = useState<{
    ownerKey: string;
    partnerId: string;
    name: string;
  } | null>(null);

  const partnerId = health?.partnerId ?? profile?.bound_partner_id ?? null;

  const refreshFriendsCount = useCallback(async () => {
    const uid = user?.id;
    const ownerSnapshot = ownerKey;
    if (!uid) return;
    try {
      const raw = await AsyncStorage.getItem(`@friends_list_${uid}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          setFriendsCountState({ ownerKey: ownerSnapshot, count: parsed.length });
        }
      }
    } catch {
      // 本地缓存缺失时继续走轻量云端 count
    }
    try {
      const { count } = await supabase!
        .from('friends')
        .select('*', { count: 'exact', head: true })
        .eq('user_id', uid);
      if (typeof count === 'number') {
        setFriendsCountState({ ownerKey: ownerSnapshot, count });
      }
    } catch {
      // 离线保留缓存计数
    }
  }, [user?.id, ownerKey]);

  const userId = user?.id ?? null;
  const lastCloudRefreshAtRef = useRef(0);

  useFocusEffect(
    useCallback(() => {
      // 将聚焦后的本地读取与云端计数延后一帧执行，并对云端拉取做 15s 节流，
      // 保证切入「我的」Tab 首帧 0ms 瞬时响应，不再被网络/存储并发重渲染拖慢一拍。
      let cancelled = false;
      const frame = requestAnimationFrame(() => {
        if (cancelled) return;
        const now = Date.now();
        if (now - lastCloudRefreshAtRef.current > 15000) {
          lastCloudRefreshAtRef.current = now;
          refresh();
          refreshFriendsCount();
        }
        if (userId) {
          AsyncStorage.getItem(`@profile_avatar_${userId}`)
            .then((uri) => {
              if (!cancelled) setLocalAvatarUri(uri || null);
            })
            .catch(() => {});
          AsyncStorage.getItem(`@profile_cover_${userId}`)
            .then((uri) => {
              if (!cancelled) setLocalCoverUri(uri || null);
            })
            .catch(() => {});
        } else {
          setLocalAvatarUri(null);
          setLocalCoverUri(null);
        }
      });
      return () => {
        cancelled = true;
        cancelAnimationFrame(frame);
      };
    }, [refresh, refreshFriendsCount, userId]),
  );

  useEffect(() => {
    if (!user?.id || !partnerId) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const { data } = await supabase!
          .from('profiles')
          .select('nickname, username')
          .eq('id', partnerId)
          .maybeSingle();
        if (cancelled) return;
        const resolved = (data?.nickname || data?.username || '').trim();
        if (resolved) {
          setPartnerInfo({ ownerKey, partnerId, name: resolved });
        }
      } catch {
        // 离线保留缓存名称，静默降级
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user?.id, partnerId, ownerKey]);

  const resolvedPartnerName =
    partnerInfo && partnerInfo.ownerKey === ownerKey && partnerInfo.partnerId === partnerId
      ? partnerInfo.name
      : profile?.bound_partner_nickname || null;

  const friendsCount = friendsCountState.ownerKey === ownerKey ? friendsCountState.count : 0;

  const isSignedIn = Boolean(user);
  const nickname = isSignedIn ? profile?.nickname || '我的昵称' : '本地账户';
  const syncIdText = isSignedIn
    ? `Sync ID: ${profile?.sync_id || '加载中...'}`
    : '点击连接云端账号';
  const bioText = isSignedIn
    ? health?.motto || '记录生活中的每一个瞬间。'
    : '登录后同步健康打卡、影院与聊天记录。';

  const partnerBound = Boolean(isSignedIn && partnerId);
  const partnerSubtitle = partnerBound
    ? resolvedPartnerName
      ? `已与 ${resolvedPartnerName} 绑定`
      : '已建立搭子关系'
    : '邀请好友建立搭子关系';

  const handlePickCoverImage = useCallback(() => {
    if (!userId) return;
    setCoverPickerOpen(true);
  }, [userId]);

  const handleCoverAssetsPicked = useCallback(async (assets: PickedMediaAsset[]) => {
    const picked = assets[0];
    if (!picked?.uri || !userId) return;
    try {
      let savedUri = picked.uri;
      try {
        const dest = new File(Paths.document, `profile_cover_${userId}_${Date.now()}.jpg`);
        new File(savedUri).copy(dest);
        savedUri = dest.uri;
      } catch {
        // 沙盒拷贝失败时回退原 URI
      }
      setLocalCoverUri(savedUri);
      await AsyncStorage.setItem(`@profile_cover_${userId}`, savedUri);
      haptic.success();
    } catch {
      Alert.alert('更换失败', '请稍后重试选择图片。');
    }
  }, [userId]);

  const handleEditCover = () => {
    haptic.light();
    if (!userId) {
      router.push('/auth');
      return;
    }
    setCoverSheetOpen(true);
  };

  const handleEditProfile = () => {
    haptic.medium();
    if (!user) router.push('/auth');
    else router.push('/account_info');
  };

  const handleOpenSettings = () => {
    haptic.light();
    router.push('/settings');
  };

  return (
    <>
      <ProfileMainView
        dark={isDark}
        isSignedIn={isSignedIn}
        loadingProfile={loadingProfile}
        avatarUrl={isSignedIn ? (localAvatarUri || profile?.avatar_url || null) : null}
        coverUrl={isSignedIn ? localCoverUri : null}
        nickname={nickname}
        syncIdText={syncIdText}
        bioText={bioText}
        friendsCount={isSignedIn ? friendsCount : 0}
        watchHistoryCount={watchList.length}
        favoritesCount={isSignedIn ? favoritesCount : 0}
        partnerBound={partnerBound}
        partnerName={resolvedPartnerName}
        partnerSubtitle={partnerSubtitle}
        onEditProfile={handleEditProfile}
        onEditCover={handleEditCover}
        onOpenFriends={() => {
          haptic.light();
          router.push('/chat/contacts');
        }}
        onOpenWatchHistory={() => {
          haptic.light();
          router.push('/browser/watch-history');
        }}
        onOpenFavorites={() => {
          haptic.light();
          router.push('/chat/favorites');
        }}
        onOpenPartnerSpace={() => {
          haptic.light();
          if (!user) router.push('/auth');
          else router.push('/bind_partner');
        }}
        onOpenMoments={() => {
          haptic.light();
          router.push('/moments');
        }}
        onOpenHealth={() => {
          haptic.light();
          router.push('/health');
        }}
        onOpenSettings={handleOpenSettings}
      />

      <AppleSpringModal
        visible={coverSheetOpen}
        variant="sheet"
        onClose={() => setCoverSheetOpen(false)}
      >
        <GlassSurface dark={isDark} radius={26} style={styles.coverSheetCard}>
          <Text style={[styles.coverSheetTitle, font('700'), { color: palette.primaryText }]}>
            更换主页背景
          </Text>
          <Text style={[styles.coverSheetSub, font('400'), { color: palette.secondaryText }]}>
            从相册选择一张图片作为个人主页顶部背景。
          </Text>
          <View style={styles.coverSheetActions}>
            <Pressable
              onPress={() => setCoverSheetOpen(false)}
              style={({ pressed }) => [styles.coverSheetBtn, pressed && styles.pressed]}
            >
              <Text style={[styles.coverSheetBtnText, font('500'), { color: palette.primaryText }]}>
                取消
              </Text>
            </Pressable>
            {localCoverUri ? (
              <Pressable
                onPress={() => {
                  setCoverSheetOpen(false);
                  if (userId) {
                    setLocalCoverUri(null);
                    AsyncStorage.removeItem(`@profile_cover_${userId}`).catch(() => {});
                    haptic.light();
                  }
                }}
                style={({ pressed }) => [styles.coverSheetBtn, pressed && styles.pressed]}
              >
                <Text style={[styles.coverSheetBtnText, font('500'), { color: palette.danger }]}>
                  恢复默认
                </Text>
              </Pressable>
            ) : null}
            <Pressable
              onPress={() => {
                setCoverSheetOpen(false);
                handlePickCoverImage();
              }}
              style={({ pressed }) => [styles.coverSheetBtn, pressed && styles.pressed]}
            >
              <Text style={[styles.coverSheetBtnText, font('600'), { color: palette.accent }]}>
                选择照片
              </Text>
            </Pressable>
          </View>
        </GlassSurface>
      </AppleSpringModal>

      {/* 自制相册选择器：更换个人主页背景 */}
      <ChatMediaPickerSheet
        visible={coverPickerOpen}
        onClose={() => setCoverPickerOpen(false)}
        mediaTypes="photo"
        maxSelection={1}
        title="选择背景图片"
        confirmLabel="使用"
        onSendAssets={(assets) => {
          void handleCoverAssetsPicked(assets);
        }}
      />
    </>
  );
}

const styles = StyleSheet.create({
  coverSheetCard: {
    paddingHorizontal: 22,
    paddingTop: 22,
    paddingBottom: 18,
  },
  coverSheetTitle: { fontSize: 18, textAlign: 'center', marginBottom: 6 },
  coverSheetSub: { fontSize: 14, textAlign: 'center', marginBottom: 20, lineHeight: 20 },
  coverSheetActions: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    gap: 12,
  },
  coverSheetBtn: {
    flex: 1,
    height: 44,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  coverSheetBtnText: { fontSize: 16 },
  pressed: Platform.OS === 'ios' ? { opacity: 0.68 } : {},
});
