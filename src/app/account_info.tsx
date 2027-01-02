import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Platform,
  ActivityIndicator,
  Alert,
  DeviceEventEmitter,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Image } from 'expo-image';
import * as Haptics from 'expo-haptics';
import { useRouter, useFocusEffect } from 'expo-router';
import { useQuery } from 'convex/react';
import { pickSingleSystemPhoto, saveNormalizedProfileImage } from '../utils/profileImage';
import * as Clipboard from 'expo-clipboard';
import AsyncStorage from '@react-native-async-storage/async-storage';
import GlassSurface from '../components/ui/GlassSurface';

import { useAppTheme } from '../context/ThemeContext';
import { useAuth } from '../hooks/useAuth';
import { useHealthData } from '../hooks/useHealthData';
import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { convexClient } from '../services/convex';
import { enqueueOutboxOp, useOutboxProfileOverlay } from '../services/offlineOutbox';
import { getHomePartnerCardSync } from '../services/coldStartHydration';
import {
  getLocalProfileMediaSync,
  setLocalAvatarImmediate,
  setLocalProfileMediaSync,
  useLocalAvatarUri,
} from '../services/avatarDiskCache';
import {
  getCachedProfileSync,
  readProfileCache,
  writeProfileCache,
  normalizeProfile,
  type ProfileCacheRecord,
} from '../hooks/profile/useProfileCache';
import SettingsPage, { Group } from '../components/settings/SettingsPage';
import SemanticIcon from '../components/ui/SemanticIcon';
import AppleSpringModal from '../components/ui/AppleSpringModal';
import ActionSheetModal from '../components/ui/ActionSheetModal';
import { SkeletonCrossfade } from '../components/ui/Skeleton';
import { AccountInfoSkeleton } from '../components/ui/SkeletonPresets';
import AvatarCropModal from '../components/profile/AvatarCropModal';
import ChatMediaPickerSheet, { type PickedMediaAsset } from '../components/chat/ChatMediaPickerSheet';
import { useSharedTypography } from '../components/ui/sharedTypography';
import { getInitialChar, profileColors, profileType } from '../components/profile/profileDesign';

// 🔒 输入长度与格式的硬性约束（与 Convex 服务端保持一致）
const NICKNAME_MAX = 32;
const BIO_MAX = 80;
const SYNC_ID_MIN = 4;
const SYNC_ID_MAX = 24;
const SYNC_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

// 云端 profiles 查询超时（毫秒）。超时即降级到本地缓存，绝不让界面永久转圈。
const PROFILE_FETCH_TIMEOUT_MS = 8000;

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(label)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const validateNickname = (value: string) => {
  const v = (value || '').trim();
  if (!v) return '昵称不能为空。';
  if (v.length > NICKNAME_MAX) return `昵称最多 ${NICKNAME_MAX} 个字符，当前 ${v.length} 个。`;
  return null;
};

const validateSyncId = (value: string) => {
  const v = (value || '').trim();
  if (!v) return 'Sync ID 不能为空。';
  if (v.length < SYNC_ID_MIN || v.length > SYNC_ID_MAX) {
    return `Sync ID 长度需为 ${SYNC_ID_MIN}-${SYNC_ID_MAX} 个字符，当前 ${v.length} 个。`;
  }
  if (!SYNC_ID_PATTERN.test(v)) return 'Sync ID 仅支持字母、数字、下划线（_）或短横线（-），不能包含空格。';
  return null;
};

export default function AccountInfoScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? profileColors.dark : profileColors.light;
  const font = useSharedTypography();
  const router = useRouter();
  const { user, isConvexAuthenticated } = useAuth()!;
  const health = useHealthData();
  const profileOverlay = useOutboxProfileOverlay(user?.id);
  const currentUid = user?.id ?? null;
  const activeUserIdRef = useRef<string | null>(currentUid);
  useEffect(() => {
    activeUserIdRef.current = currentUid;
  }, [currentUid]);

  const initialProfileSync = getCachedProfileSync(currentUid);
  const [profileState, setProfileState] = useState<{ owner: string | null; data: ProfileCacheRecord | null }>(() => ({
    owner: currentUid,
    data: initialProfileSync,
  }));
  const profile = profileState.owner === currentUid ? profileState.data : null;
  const setProfile = useCallback(
    (next: ProfileCacheRecord | null) => setProfileState({ owner: currentUid, data: next }),
    [currentUid],
  );
  const [loadingProfile, setLoadingProfile] = useState(() => Boolean(currentUid && !initialProfileSync));

  const [activeModal, setActiveModal] = useState<'nickname' | 'syncId' | 'bio' | null>(null);
  const [avatarSheetVisible, setAvatarSheetVisible] = useState(false);
  const [avatarCropVisible, setAvatarCropVisible] = useState(false);
  const [avatarToast, setAvatarToast] = useState<{ kind: 'uploading' | 'success' | 'error'; text: string } | null>(null);
  const avatarToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [coverSheetVisible, setCoverSheetVisible] = useState(false);
  const [coverPickerVisible, setCoverPickerVisible] = useState(false);

  const flashAvatarToast = useCallback((kind: 'uploading' | 'success' | 'error', text: string, autoClearMs = 2000) => {
    if (avatarToastTimerRef.current) clearTimeout(avatarToastTimerRef.current);
    setAvatarToast({ kind, text });
    if (autoClearMs > 0) {
      avatarToastTimerRef.current = setTimeout(() => {
        setAvatarToast(null);
        avatarToastTimerRef.current = null;
      }, autoClearMs);
    }
  }, []);
  useEffect(() => () => {
    if (avatarToastTimerRef.current) clearTimeout(avatarToastTimerRef.current);
  }, []);
  const [localMediaState, setLocalMediaState] = useState<{
    owner: string | null;
    avatarUri: string | null;
    coverUri: string | null;
  }>(() => ({
    owner: currentUid,
    avatarUri: getLocalProfileMediaSync(currentUid, 'avatar'),
    coverUri: getLocalProfileMediaSync(currentUid, 'cover'),
  }));
  const localAvatarUri =
    localMediaState.owner === currentUid
      ? localMediaState.avatarUri
      : getLocalProfileMediaSync(currentUid, 'avatar');
  const localCoverUri =
    localMediaState.owner === currentUid
      ? localMediaState.coverUri
      : getLocalProfileMediaSync(currentUid, 'cover');
  const setLocalAvatarUri = useCallback(
    (uri: string | null) => {
      setLocalProfileMediaSync(currentUid, 'avatar', uri);
      setLocalMediaState((prev) => ({
        owner: currentUid,
        avatarUri: uri,
        coverUri: prev.owner === currentUid ? prev.coverUri : getLocalProfileMediaSync(currentUid, 'cover'),
      }));
    },
    [currentUid],
  );
  const setLocalCoverUri = useCallback(
    (uri: string | null) => {
      setLocalProfileMediaSync(currentUid, 'cover', uri);
      setLocalMediaState((prev) => ({
        owner: currentUid,
        avatarUri: prev.owner === currentUid ? prev.avatarUri : getLocalProfileMediaSync(currentUid, 'avatar'),
        coverUri: uri,
      }));
    },
    [currentUid],
  );
  const [failedAvatarUri, setFailedAvatarUri] = useState<string | null>(null);
  const [failedCoverUri, setFailedCoverUri] = useState<string | null>(null);

  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('SYNC_NETWORK_RECONNECTED', () => {
      setFailedAvatarUri(null);
      setFailedCoverUri(null);
    });
    return () => sub.remove();
  }, []);

  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [editValue, setEditValue] = useState<string | null | undefined>('');
  const [isSaving, setIsSaving] = useState(false);

  const [partnerNameState, setPartnerNameState] = useState<{ owner: string | null; name: string }>(() => {
    const snap = getHomePartnerCardSync(currentUid);
    const cachedName = snap?.partnerName || initialProfileSync?.bound_partner_nickname || null;
    const hasPartner = Boolean(snap?.partnerId || initialProfileSync?.bound_partner_id);
    return {
      owner: currentUid,
      name: cachedName || (hasPartner ? '守护伴侣' : '未绑定'),
    };
  });
  const boundPartnerName = partnerNameState.owner === currentUid ? partnerNameState.name : '未绑定';
  const setBoundPartnerName = useCallback(
    (next: string | ((prev: string) => string)) =>
      setPartnerNameState((prev) => {
        const base = prev.owner === currentUid ? prev.name : '未绑定';
        return { owner: currentUid, name: typeof next === 'function' ? next(base) : next };
      }),
    [currentUid],
  );

  const profileRef = React.useRef<ProfileCacheRecord | null>(null);
  useEffect(() => {
    profileRef.current = profile;
  }, [profile]);

  // 响应式实时订阅本人与搭子资料：另一端改昵称/头像/封面/解绑搭子毫秒级同步，零轮询
  const liveMe = useQuery(api.users.getMe, user && isConvexAuthenticated ? {} : 'skip');
  const livePartnerId = liveMe !== undefined ? (liveMe?.partnerId ?? null) : (profile?.bound_partner_id ?? null);
  const livePartnerProfiles = useQuery(
    api.users.getProfilesByIds,
    user && isConvexAuthenticated && livePartnerId ? { ids: [livePartnerId as Id<'users'>] } : 'skip',
  );
  const livePartnerRow = livePartnerProfiles?.[0] ?? null;

  useEffect(() => {
    if (!currentUid || !liveMe || liveMe.id !== currentUid) return;
    const prevPartnerNick = profileRef.current?.bound_partner_nickname ?? null;
    const nextProfile = normalizeProfile({
      id: liveMe.id,
      username: liveMe.username,
      sync_id: liveMe.syncId,
      nickname: liveMe.nickname,
      motto: liveMe.bio ?? null,
      avatar_url: liveMe.avatarUrl ?? null,
      cover_url: liveMe.coverUrl ?? null,
      bound_partner_id: liveMe.partnerId ?? null,
      bound_partner_nickname:
        liveMe.partnerId && profileRef.current?.bound_partner_id === liveMe.partnerId
          ? prevPartnerNick
          : null,
      last_id_modified_at: liveMe.syncIdUpdatedAt
        ? new Date(liveMe.syncIdUpdatedAt).toISOString()
        : null,
    });
    if (nextProfile) {
      queueMicrotask(() => {
        setProfile(nextProfile);
        setLoadingProfile(false);
      });
      void writeProfileCache(nextProfile);
    }
  }, [currentUid, liveMe, setProfile]);

  useEffect(() => {
    if (!currentUid) return;
    if (liveMe !== undefined && !liveMe?.partnerId) {
      queueMicrotask(() => setBoundPartnerName('未绑定'));
      return;
    }
    if (livePartnerRow) {
      const nextName = livePartnerRow.nickname || livePartnerRow.username || '守护伴侣';
      queueMicrotask(() => setBoundPartnerName(nextName));
    }
  }, [currentUid, liveMe, livePartnerRow, setBoundPartnerName]);

  useEffect(() => {
    let isMounted = true;
    const uid = currentUid;
    queueMicrotask(() => {
      if (!isMounted) return;
      setActiveModal(null);
      setAvatarSheetVisible(false);
      setAvatarCropVisible(false);
      setCoverSheetVisible(false);
      setCoverPickerVisible(false);
    });
    const fetchProfileData = async () => {
      if (!uid) {
        if (isMounted) setLoadingProfile(false);
        return;
      }

      // 1. 第 0 帧：本地缓存优先
      const cached = await readProfileCache(uid);
      if (!isMounted || activeUserIdRef.current !== uid) return;
      if (cached) {
        setProfile(cached);
        setLoadingProfile(false);
      }

      // 2. 云端刷新（仅联网时触发 + 超时保护 + 身份归属校验）
      let latestPartnerId: string | null = cached?.bound_partner_id ?? null;
      const isOnline = Boolean(convexClient?.connectionState().isWebSocketConnected);
      if (convexClient && isOnline) {
        try {
          const me = await withTimeout(
            convexClient.query(api.users.getMe, {}),
            PROFILE_FETCH_TIMEOUT_MS,
            'profile-fetch-timeout',
          );
          if (!isMounted || activeUserIdRef.current !== uid) return;
          if (me && me.id === uid) {
            latestPartnerId = me.partnerId ?? null;
            const nextProfile = normalizeProfile({
              id: me.id,
              username: me.username,
              sync_id: me.syncId,
              nickname: me.nickname,
              motto: me.bio ?? null,
              avatar_url: me.avatarUrl ?? null,
              cover_url: me.coverUrl ?? null,
              bound_partner_id: me.partnerId ?? null,
              last_id_modified_at: me.syncIdUpdatedAt
                ? new Date(me.syncIdUpdatedAt).toISOString()
                : null,
            });
            setProfile(nextProfile);
            writeProfileCache(nextProfile);
          }
        } catch (e) {
          console.warn('离线状态，继续使用本地缓存的个人资料', (e as { message?: unknown } | null)?.message ?? e);
        }
      }

      // 3. 本地缓存优先恢复搭子昵称
      let cachedPartnerName = cached?.bound_partner_nickname || null;
      try {
        const cachedPartnerId = latestPartnerId || cached?.bound_partner_id || null;
        if (cachedPartnerId && !cachedPartnerName) {
          const friendsRaw = await AsyncStorage.getItem(`@friends_list_${uid}`);
          const cachedFriends = friendsRaw ? JSON.parse(friendsRaw) : null;
          if (Array.isArray(cachedFriends)) {
            const hit = cachedFriends.find((f) => f && f.id === cachedPartnerId);
            if (hit) cachedPartnerName = hit.nickname || hit.username || null;
          }
        }
      } catch (cacheError) {
        console.warn('⚠️ 读取本地好友缓存（搭子昵称）失败:', (cacheError as { message?: unknown } | null)?.message ?? cacheError);
      }

      if (!isMounted || activeUserIdRef.current !== uid) return;
      if (cachedPartnerName) {
        setBoundPartnerName(cachedPartnerName);
      }

      try {
        if (latestPartnerId && convexClient && convexClient.connectionState().isWebSocketConnected) {
          const rows = await withTimeout(
            convexClient.query(api.users.getProfilesByIds, {
              ids: [latestPartnerId as Id<'users'>],
            }),
            PROFILE_FETCH_TIMEOUT_MS,
            'partner-profile-timeout',
          );
          if (!isMounted || activeUserIdRef.current !== uid) return;
          const pName = rows?.[0];
          if (pName) {
            const partnerName = pName.nickname || pName.username;
            setBoundPartnerName(partnerName);
            if (partnerName) {
              writeProfileCache({
                ...(cached || {}),
                ...(profileRef.current || {}),
                id: uid,
                bound_partner_id: latestPartnerId,
                bound_partner_nickname: partnerName,
              });
            }
          }
        } else if (!latestPartnerId) {
          setBoundPartnerName('未绑定');
        }
      } catch {
        if (!cachedPartnerName) {
          console.warn('离线，搭子昵称暂用本地缓存');
        }
      }

      if (isMounted && activeUserIdRef.current === uid) {
        const finalPartnerId = latestPartnerId || cached?.bound_partner_id || profileRef.current?.bound_partner_id || null;
        if (finalPartnerId) {
          setBoundPartnerName((prev) => (prev && prev !== '未绑定' ? prev : '守护伴侣'));
        }
        setLoadingProfile(false);
      }
    };

    void fetchProfileData();
    return () => {
      isMounted = false;
    };
  }, [currentUid, setProfile, setBoundPartnerName]);

  const syncPartner = useCallback(async () => {
    const uid = user?.id ?? null;
    if (!uid || !convexClient || !convexClient.connectionState().isWebSocketConnected) return;

    try {
      const mine = await withTimeout(
        convexClient.query(api.users.getMe, {}),
        PROFILE_FETCH_TIMEOUT_MS,
        'sync-partner-me-timeout',
      );
      if (!mine || mine.id !== uid || activeUserIdRef.current !== uid) return;

      const nextProfile = normalizeProfile({
        id: mine.id,
        username: mine.username,
        sync_id: mine.syncId,
        nickname: mine.nickname,
        motto: mine.bio ?? null,
        avatar_url: mine.avatarUrl ?? null,
        cover_url: mine.coverUrl ?? null,
        bound_partner_id: mine.partnerId ?? null,
        last_id_modified_at: mine.syncIdUpdatedAt
          ? new Date(mine.syncIdUpdatedAt).toISOString()
          : null,
      });
      setProfile(nextProfile);
      writeProfileCache(nextProfile);

      const activePartnerId = mine.partnerId ?? null;
      if (activePartnerId) {
        const rows = await withTimeout(
          convexClient.query(api.users.getProfilesByIds, {
            ids: [activePartnerId as Id<'users'>],
          }),
          PROFILE_FETCH_TIMEOUT_MS,
          'sync-partner-profile-timeout',
        );
        if (activeUserIdRef.current !== uid) return;
        const partner = rows?.[0];
        const partnerName = partner?.nickname || partner?.username;
        if (partnerName) {
          setBoundPartnerName(partnerName);
          writeProfileCache({
            ...nextProfile,
            bound_partner_id: activePartnerId,
            bound_partner_nickname: partnerName,
          });
        } else {
          setBoundPartnerName('守护伴侣');
        }
      } else {
        setBoundPartnerName('未绑定');
        writeProfileCache({
          ...nextProfile,
          bound_partner_id: null,
          bound_partner_nickname: null,
        });
      }
    } catch (e) {
      console.warn('守护伴侣同步失败:', (e as { message?: unknown } | null)?.message ?? e);
    }
  }, [user, setProfile, setBoundPartnerName]);

  useFocusEffect(
    useCallback(() => {
      syncPartner();
    }, [syncPartner]),
  );

  const handleCopyId = async () => {
    if (!profile?.sync_id) return;
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    await Clipboard.setStringAsync(profile.sync_id);
    Alert.alert('已复制', `你的 Sync ID: ${profile.sync_id}`);
  };

  const openEditModal = async (type: 'nickname' | 'syncId' | 'bio') => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);

    if (type === 'syncId' && profile?.last_id_modified_at) {
      let now = Date.now();
      try {
        if (convexClient && convexClient.connectionState().isWebSocketConnected) {
          const st = await withTimeout(
            convexClient.query(api.health.getServerTime, {}),
            4000,
            'server-time-timeout',
          );
          if (st?.serverTimeMs) now = st.serverTimeMs;
        }
      } catch {}

      const lastModifiedDate = new Date(`${profile.last_id_modified_at}`).getTime();
      const diffMs = now - lastModifiedDate;
      const oneYearMs = 365 * 24 * 60 * 60 * 1000;

      if (diffMs < oneYearMs) {
        const daysLeft = Math.ceil((oneYearMs - diffMs) / (1000 * 60 * 60 * 24));
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
        Alert.alert(
          '修改受限',
          `Sync ID 每年仅允许修改一次。\n\n距离下次可修改还剩 ${daysLeft} 天。`,
        );
        return;
      }
    }

    if (type === 'nickname') {
      setEditValue(profileOverlay?.nickname ?? profile?.nickname ?? '');
    } else if (type === 'bio') {
      setEditValue(profileOverlay?.bio ?? profile?.motto ?? health?.motto ?? '');
    } else {
      setEditValue(profile?.sync_id ?? '');
    }
    setActiveModal(type);
  };

  const handleSaveEdit = async () => {
    const newValue = (editValue || '').trim();

    if (activeModal === 'nickname') {
      const err = validateNickname(newValue);
      if (err) {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
        Alert.alert('昵称格式错误', err);
        return;
      }
      if (!user?.id) return;
      const nextProfile = normalizeProfile({
        ...(profileRef.current || {}),
        id: user.id,
        nickname: newValue,
      });
      setProfile(nextProfile);
      writeProfileCache(nextProfile);
      enqueueOutboxOp(user.id, {
        kind: 'profile.update',
        payload: { nickname: newValue },
      });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setActiveModal(null);
      return;
    }

    if (activeModal === 'bio') {
      if (newValue.length > BIO_MAX) {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
        Alert.alert('签名过长', `个人签名最多 ${BIO_MAX} 个字符。`);
        return;
      }
      if (!user?.id) return;
      const nextProfile = normalizeProfile({
        ...(profileRef.current || {}),
        id: user.id,
        motto: newValue || null,
      });
      setProfile(nextProfile);
      writeProfileCache(nextProfile);
      enqueueOutboxOp(user.id, {
        kind: 'profile.update',
        payload: { bio: newValue },
      });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setActiveModal(null);
      return;
    }

    if (activeModal === 'syncId') {
      const err = validateSyncId(newValue);
      if (err) {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
        Alert.alert('Sync ID 格式错误', err);
        return;
      }
    } else {
      return;
    }

    if (!convexClient || !convexClient.connectionState().isWebSocketConnected) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      Alert.alert('需要联网', '修改唯一 Sync ID 需要联网校验是否被占用，请恢复网络后重试。');
      return;
    }

    setIsSaving(true);
    let updatePayload: Partial<Pick<ProfileCacheRecord, 'nickname' | 'sync_id' | 'last_id_modified_at'>> = {};
    try {
      await withTimeout(
        convexClient.mutation(api.users.updateSyncId, { newSyncId: newValue }),
        8000,
        'update-sync-id-timeout',
      );
      updatePayload = {
        sync_id: newValue,
        last_id_modified_at: new Date().toISOString(),
      };
    } catch (e) {
      setIsSaving(false);
      const data = (e as { data?: { code?: string; message?: string } } | null)?.data;
      const msg = String((e as { message?: unknown } | null)?.message ?? '');
      if (data?.code === 'RATE_LIMITED') {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
        Alert.alert('修改失败', 'Sync ID 每年仅可修改一次');
      } else if (data?.code === 'SYNC_ID_TAKEN') {
        Alert.alert('修改失败', '该 ID 已被其他用户占用！');
      } else if (data?.message) {
        Alert.alert('修改失败', data.message);
      } else if (msg === 'update-sync-id-timeout') {
        Alert.alert('请求超时', '网络响应超时，请稍后重试。');
      } else {
        Alert.alert('修改失败', '修改失败，请稍后重试。');
      }
      return;
    }

    setIsSaving(false);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    const nextProfile = normalizeProfile({ ...profile, ...updatePayload });
    setProfile(nextProfile);
    writeProfileCache(nextProfile);
    setActiveModal(null);
  };

  useEffect(() => {
    let cancelled = false;
    if (!user?.id) {
      setTimeout(() => {
        if (!cancelled) {
          setLocalAvatarUri(null);
          setLocalCoverUri(null);
        }
      }, 0);
      return () => {
        cancelled = true;
      };
    }
    AsyncStorage.getItem(`@profile_avatar_${user.id}`)
      .then((uri) => {
        if (!cancelled) setLocalAvatarUri(uri || null);
      })
      .catch(() => {
        if (!cancelled) setLocalAvatarUri(null);
      });
    AsyncStorage.getItem(`@profile_cover_${user.id}`)
      .then((uri) => {
        if (!cancelled) setLocalCoverUri(uri || null);
      })
      .catch(() => {
        if (!cancelled) setLocalCoverUri(null);
      });
    return () => {
      cancelled = true;
    };
  }, [user?.id, setLocalAvatarUri, setLocalCoverUri]);

  const applySelectedAvatarUri = async (sourceUri: string) => {
    if (!user?.id) return;
    setAvatarCropVisible(false);
    setUploadingAvatar(true);
    try {
      const savedUri = await saveNormalizedProfileImage(sourceUri, 'profile_avatar', user.id, 640);
      setLocalAvatarUri(savedUri);
      void setLocalAvatarImmediate(user.id, 'avatar', savedUri);
      await AsyncStorage.setItem(`@profile_avatar_${user.id}`, savedUri);
      const nextProfile = normalizeProfile({ ...profileRef.current, avatar_url: savedUri });
      setProfile(nextProfile);
      writeProfileCache(nextProfile);
      // 本地优先：立刻生效，后台离线队列静默上传云端（断网也不报错、联网自动补传）
      enqueueOutboxOp(user.id, {
        kind: 'profile.update',
        payload: { avatarLocalUri: savedUri },
      });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      flashAvatarToast('success', '头像已更新', 2000);
    } catch {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      flashAvatarToast('error', '头像保存失败，请重试。', 2600);
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handlePickAvatarSystem = async () => {
    setAvatarSheetVisible(false);
    if (!user?.id) return;
    const uri = await pickSingleSystemPhoto({
      allowsEditing: true,
      aspect: [1, 1],
      quality: 0.85,
    });
    if (uri) await applySelectedAvatarUri(uri);
  };

  const handlePickAvatar = () => {
    setAvatarSheetVisible(false);
    setAvatarCropVisible(true);
  };

  const handlePickCover = () => {
    setCoverSheetVisible(false);
    if (!user?.id) return;
    setCoverPickerVisible(true);
  };

  const applyCoverSourceUri = async (sourceUri: string) => {
    if (!sourceUri || !user?.id) return;
    try {
      const savedUri = await saveNormalizedProfileImage(sourceUri, 'profile_cover', user.id, 1920);
      setLocalCoverUri(savedUri);
      void setLocalAvatarImmediate(user.id, 'cover', savedUri);
      await AsyncStorage.setItem(`@profile_cover_${user.id}`, savedUri);
      const nextProfile = normalizeProfile({ ...profileRef.current, cover_url: savedUri });
      setProfile(nextProfile);
      writeProfileCache(nextProfile);
      enqueueOutboxOp(user.id, {
        kind: 'profile.update',
        payload: { coverLocalUri: savedUri },
      });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      Alert.alert('背景已更新', '新的个人主页与朋友圈背景已生效。');
    } catch {
      Alert.alert('更换失败', '请稍后重试选择照片。');
    }
  };

  const handleCoverAssetsPicked = async (assets: PickedMediaAsset[]) => {
    const picked = assets[0];
    if (!picked?.uri) return;
    await applyCoverSourceUri(picked.uri);
  };

  const handlePickCoverSystem = async () => {
    setCoverSheetVisible(false);
    if (!user?.id) return;
    const uri = await pickSingleSystemPhoto({ quality: 0.85 });
    if (uri) await applyCoverSourceUri(uri);
  };

  const handleResetCover = async () => {
    setCoverSheetVisible(false);
    if (!user?.id) return;
    setLocalCoverUri(null);
    void setLocalAvatarImmediate(user.id, 'cover', null);
    await AsyncStorage.removeItem(`@profile_cover_${user.id}`).catch(() => {});
    const nextProfile = normalizeProfile({ ...(profileRef.current || {}), id: user.id, cover_url: null });
    setProfile(nextProfile);
    writeProfileCache(nextProfile);
    enqueueOutboxOp(user.id, {
      kind: 'profile.update',
      payload: { clearCover: true },
    });
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  };

  const displayNickname = profileOverlay?.nickname ?? profile?.nickname ?? '我的昵称';
  const avatarChar = getInitialChar(displayNickname || profile?.sync_id, 'S');
  const rawAvatarUri = profileOverlay?.avatarLocalUri || localAvatarUri || profile?.avatar_url || null;
  const coverExplicitlyCleared = Boolean(
    profileOverlay?.clearCover ||
      (liveMe !== undefined && !liveMe?.coverUrl && !profileOverlay?.coverLocalUri && !localCoverUri),
  );
  const rawCoverUri = coverExplicitlyCleared
    ? null
    : profileOverlay?.coverLocalUri || localCoverUri || profile?.cover_url || undefined;
  const { uri: avatarUri, markBroken: markAvatarBroken } = useLocalAvatarUri(
    currentUid,
    rawAvatarUri,
    'avatar',
  );
  const { uri: coverUri, markBroken: markCoverBroken } = useLocalAvatarUri(
    currentUid,
    rawCoverUri,
    'cover',
    { allowFallbackWhenNull: false },
  );
  const showAvatarImg = Boolean(avatarUri && failedAvatarUri !== avatarUri);
  const showCoverImg = Boolean(coverUri && failedCoverUri !== coverUri);
  const bioText =
    profileOverlay?.bio !== undefined
      ? profileOverlay.bio.trim() || '记录生活中的每一个瞬间。'
      : profile?.motto || health?.motto || '记录生活中的每一个瞬间。';

  return (
    <SettingsPage
      title="个人资料"
      centeredNavTitle
      pageBgOverride={palette.pageBg}
      onBack={() => router.back()}
    >
      <SkeletonCrossfade
        loading={loadingProfile}
        delayMs={100}
        fadeMs={180}
        skeleton={
          <AccountInfoSkeleton
            cardBg={palette.cardBg}
            dividerColor={palette.separator}
            dark={isDark}
          />
        }
      >
        <>
          <View style={styles.heroWrap}>
            <Pressable
              onPress={() => {
                Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                setAvatarSheetVisible(true);
              }}
              accessibilityRole="button"
              accessibilityLabel="更换头像"
              style={({ pressed }) => [
                styles.avatarCircle,
                { backgroundColor: palette.avatarBg },
                pressed && styles.pressed,
              ]}
            >
              {uploadingAvatar ? (
                <ActivityIndicator color={palette.avatarText} />
              ) : (
                <>
                  <Text style={[styles.avatarText, font('700'), { color: palette.avatarText }]}>
                    {avatarChar}
                  </Text>
                  {showAvatarImg && avatarUri ? (
                    <Image
                      source={{ uri: avatarUri }}
                      style={[StyleSheet.absoluteFill, styles.avatarImage]}
                      contentFit="cover"
                      cachePolicy="memory-disk"
                      transition={0}
                      recyclingKey={currentUid || 'self-avatar'}
                      onError={() => {
                        markAvatarBroken(avatarUri);
                        setFailedAvatarUri(avatarUri);
                      }}
                    />
                  ) : null}
                </>
              )}
            </Pressable>
            <Text
              numberOfLines={1}
              style={[profileType.nickname, font('700'), styles.heroName, { color: palette.primaryText }]}
            >
              {displayNickname}
            </Text>
          </View>

          <Group style={styles.cardGroup}>
            <Pressable
              style={({ pressed }) => [
                styles.row,
                { borderBottomColor: palette.separator },
                pressed && styles.pressed,
              ]}
              onPress={() => {
                Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                setCoverSheetVisible(true);
              }}
              accessibilityRole="button"
              accessibilityLabel={coverUri ? '主页背景，已自定义图片' : '主页背景，默认渐变'}
            >
              <Text style={[profileType.rowTitle, font('400'), { color: palette.primaryText }]}>
                主页背景
              </Text>
              <View style={styles.rowRight}>
                {showCoverImg && coverUri ? (
                  <Image
                    source={{ uri: coverUri }}
                    style={styles.coverThumb}
                    contentFit="cover"
                    cachePolicy="memory-disk"
                    transition={0}
                    recyclingKey={`${currentUid || 'self'}-cover`}
                    onError={() => {
                      markCoverBroken(coverUri);
                      setFailedCoverUri(coverUri);
                    }}
                  />
                ) : (
                  <Text
                    numberOfLines={1}
                    style={[profileType.rowValue, font('400'), styles.rowValue, { color: palette.secondaryText }]}
                  >
                    默认渐变
                  </Text>
                )}
                <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
              </View>
            </Pressable>

            <Pressable
              style={({ pressed }) => [
                styles.row,
                { borderBottomColor: palette.separator },
                pressed && styles.pressed,
              ]}
              onPress={() => openEditModal('nickname')}
              accessibilityRole="button"
              accessibilityLabel={`昵称，${displayNickname}`}
            >
              <Text style={[profileType.rowTitle, font('400'), { color: palette.primaryText }]}>
                昵称
              </Text>
              <View style={styles.rowRight}>
                <Text
                  numberOfLines={1}
                  style={[profileType.rowValue, font('400'), styles.rowValue, { color: palette.secondaryText }]}
                >
                  {displayNickname}
                </Text>
                <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
              </View>
            </Pressable>

            <Pressable
              style={({ pressed }) => [
                styles.row,
                { borderBottomColor: palette.separator },
                pressed && styles.pressed,
              ]}
              onPress={() => openEditModal('syncId')}
              onLongPress={handleCopyId}
              accessibilityRole="button"
              accessibilityLabel={`Sync ID，${profile?.sync_id || ''}`}
              accessibilityHint="点击修改或长按复制"
            >
              <Text style={[profileType.rowTitle, font('400'), { color: palette.primaryText }]}>
                Sync ID
              </Text>
              <View style={styles.rowRight}>
                <Text
                  numberOfLines={1}
                  style={[profileType.rowValue, font('400'), styles.rowValue, { color: palette.secondaryText }]}
                >
                  {profile?.sync_id || '未设置'}
                </Text>
                <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
              </View>
            </Pressable>

            <Pressable
              style={({ pressed }) => [
                styles.row,
                { borderBottomColor: palette.separator },
                pressed && styles.pressed,
              ]}
              onPress={() => router.push('/bind_partner')}
              accessibilityRole="button"
              accessibilityLabel={`守护伴侣，${boundPartnerName}`}
            >
              <Text style={[profileType.rowTitle, font('400'), { color: palette.primaryText }]}>
                守护伴侣
              </Text>
              <View style={styles.rowRight}>
                <Text
                  numberOfLines={1}
                  style={[profileType.rowValue, font('400'), styles.rowValue, { color: palette.secondaryText }]}
                >
                  {boundPartnerName}
                </Text>
                <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
              </View>
            </Pressable>

            <Pressable
              style={({ pressed }) => [styles.rowLast, pressed && styles.pressed]}
              onPress={() => openEditModal('bio')}
              accessibilityRole="button"
              accessibilityLabel={`个人签名，${bioText}`}
            >
              <Text style={[profileType.rowTitle, font('400'), { color: palette.primaryText }]}>
                个人签名
              </Text>
              <View style={styles.rowRight}>
                <Text
                  numberOfLines={1}
                  style={[profileType.rowValue, font('400'), styles.rowValueWide, { color: palette.secondaryText }]}
                >
                  {bioText}
                </Text>
                <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
              </View>
            </Pressable>
          </Group>

          <Text style={[profileType.caption, font('400'), styles.hintText, { color: palette.secondaryText }]}>
            长按 Sync ID 可复制。
          </Text>
        </>
      </SkeletonCrossfade>

      {/* Figma P2.4 `396:15219` 图片选择 + `395:779` 裁剪预览 */}
      <AvatarCropModal
        visible={avatarCropVisible}
        onClose={() => setAvatarCropVisible(false)}
        onConfirmUri={(uri) => {
          void applySelectedAvatarUri(uri);
        }}
        onFallbackSystemPicker={() => {
          void handlePickAvatarSystem();
        }}
      />

      {/* 自制相册选择器：更换主页背景（含系统相册兜底，兼容全版本 iOS / iPad） */}
      <ChatMediaPickerSheet
        visible={coverPickerVisible}
        onClose={() => setCoverPickerVisible(false)}
        mediaTypes="photo"
        maxSelection={1}
        title="选择背景图片"
        confirmLabel="使用"
        onFallbackSystemPicker={() => {
          void handlePickCoverSystem();
        }}
        onSendAssets={(assets) => {
          void handleCoverAssetsPicked(assets);
        }}
      />

      {/* Figma P2.4 `395:808` 上传中 / `395:830` 已更新 / `395:852` 上传失败 胶囊提示 */}
      {avatarToast ? (
        <View style={styles.avatarToastWrap} pointerEvents="none">
          <GlassSurface dark={isDark} radius={22} style={styles.avatarToastPill}>
            {avatarToast.kind === 'uploading' ? (
              <ActivityIndicator size="small" color={palette.accent} />
            ) : null}
            <Text
              style={[
                styles.avatarToastText,
                font('500'),
                {
                  color:
                    avatarToast.kind === 'error' ? palette.danger : palette.primaryText,
                },
              ]}
            >
              {avatarToast.text}
            </Text>
          </GlassSurface>
        </View>
      ) : null}

      {/* 更换头像底部 Action Sheet（对齐 Figma 16.1 558:865 / 558:1032） */}
      <ActionSheetModal
        visible={avatarSheetVisible}
        title="更换头像"
        onClose={() => setAvatarSheetVisible(false)}
        actions={[
          {
            label: '从相册选择照片',
            tone: 'accent',
            onPress: () => {
              void handlePickAvatar();
            },
          },
          {
            label: '使用系统相册裁剪',
            onPress: () => {
              void handlePickAvatarSystem();
            },
          },
        ]}
      />

      {/* 更换主页背景底部 Action Sheet */}
      <ActionSheetModal
        visible={coverSheetVisible}
        title="更换主页与朋友圈封面"
        onClose={() => setCoverSheetVisible(false)}
        actions={[
          {
            label: '从相册选择照片',
            tone: 'accent',
            onPress: () => {
              void handlePickCover();
            },
          },
          {
            label: '使用系统相册选择',
            onPress: () => {
              void handlePickCoverSystem();
            },
          },
          ...(coverUri
            ? [
                {
                  label: '恢复默认风景封面',
                  tone: 'destructive' as const,
                  onPress: () => {
                    void handleResetCover();
                  },
                },
              ]
            : []),
        ]}
      />

      <AppleSpringModal
        visible={activeModal !== null}
        variant="dialog"
        avoidKeyboard
        onClose={() => setActiveModal(null)}
      >
        <View style={[styles.modalCard, { backgroundColor: palette.cardBg }]}>
          <Text style={[styles.modalTitle, font('600'), { color: palette.primaryText }]}>
            {activeModal === 'nickname'
              ? '设置个性昵称'
              : activeModal === 'bio'
                ? '设置个人签名'
                : '设置 Sync ID'}
          </Text>

          <TextInput
            style={[
              styles.modalInput,
              {
                backgroundColor: palette.pageBg,
                color: palette.primaryText,
                borderColor: palette.separator,
              },
            ]}
            value={editValue || ''}
            onChangeText={setEditValue}
            placeholder={activeModal === 'bio' ? '写一句个人签名...' : undefined}
            placeholderTextColor={palette.mutedText}
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={
              activeModal === 'nickname'
                ? NICKNAME_MAX
                : activeModal === 'bio'
                  ? BIO_MAX
                  : SYNC_ID_MAX
            }
          />

          <Text style={[styles.modalHint, { color: palette.secondaryText }]}>
            {activeModal === 'nickname'
              ? `${(editValue || '').trim().length}/${NICKNAME_MAX} 字符`
              : activeModal === 'bio'
                ? `${(editValue || '').trim().length}/${BIO_MAX} 字符`
                : `${(editValue || '').trim().length}/${SYNC_ID_MAX} 字符，仅限字母、数字与下划线`}
          </Text>

          {activeModal === 'syncId' && (
            <Text style={[styles.modalNote, { color: palette.secondaryText }]}>
              Sync ID 是好友搜索添加的唯一凭证，每年仅允许修改一次。
            </Text>
          )}

          <View style={[styles.modalActions, { borderTopColor: palette.separator }]}>
            <TouchableOpacity activeOpacity={Platform.OS === 'android' ? 1 : 0.65} style={styles.modalBtn} onPress={() => setActiveModal(null)}>
              <Text style={[styles.modalBtnText, { color: palette.secondaryText }]}>取消</Text>
            </TouchableOpacity>
            <View style={[styles.modalDivider, { backgroundColor: palette.separator }]} />
            <TouchableOpacity activeOpacity={Platform.OS === 'android' ? 1 : 0.65} style={styles.modalBtn} onPress={handleSaveEdit} disabled={isSaving}>
              {isSaving ? (
                <ActivityIndicator size="small" color={palette.accent} />
              ) : (
                <Text style={[styles.modalBtnText, font('600'), { color: palette.accent }]}>
                  保存
                </Text>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </AppleSpringModal>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  loadingWrap: { paddingVertical: 64, alignItems: 'center' },
  heroWrap: {
    alignItems: 'center',
    paddingTop: 18,
    paddingBottom: 24,
  },
  avatarCircle: {
    width: 76,
    height: 76,
    borderRadius: 38,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarImage: {
    width: '100%',
    height: '100%',
  },
  coverThumb: {
    width: 48,
    height: 28,
    borderRadius: 6,
  },
  avatarSheetOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.28)',
    justifyContent: 'flex-end',
    padding: 20,
    paddingBottom: 34,
  },
  avatarSheetCard: {
    paddingHorizontal: 22,
    paddingTop: 22,
    paddingBottom: 16,
    alignItems: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.14,
    shadowRadius: 24,
    elevation: 10,
  },
  avatarSheetTitle: {
    fontSize: 18,
    lineHeight: 24,
    marginBottom: 8,
  },
  avatarSheetSub: {
    fontSize: 14,
    lineHeight: 20,
    marginBottom: 18,
  },
  avatarSheetActions: {
    flexDirection: 'row',
    width: '100%',
  },
  avatarSheetBtn: {
    flex: 1,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarSheetBtnText: {
    fontSize: 16,
  },
  avatarText: { fontSize: 31, lineHeight: 36 },
  heroName: { marginTop: 14 },
  cardGroup: { paddingHorizontal: 16 },
  row: {
    height: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: 1,
    gap: 12,
  },
  rowLast: {
    height: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  rowRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexShrink: 1,
  },
  rowValue: { maxWidth: 180, textAlign: 'right' },
  rowValueWide: { maxWidth: 210, textAlign: 'right' },
  hintText: { marginTop: 12, paddingHorizontal: 12 },
  pressed: Platform.OS === 'ios' ? { opacity: 0.68 } : {},
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  modalCard: {
    width: '100%',
    maxWidth: 360,
    borderRadius: 22,
    overflow: 'hidden',
    paddingTop: 22,
  },
  modalTitle: { fontSize: 18, textAlign: 'center', marginBottom: 14 },
  modalInput: {
    marginHorizontal: 20,
    height: 46,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    fontSize: 16,
    marginBottom: 10,
  },
  modalHint: { fontSize: 12, textAlign: 'center', marginBottom: 10, paddingHorizontal: 20 },
  modalNote: { fontSize: 12, textAlign: 'center', marginBottom: 16, paddingHorizontal: 20, lineHeight: 18 },
  modalActions: {
    flexDirection: 'row',
    height: 50,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  modalBtn: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  modalBtnText: { fontSize: 16 },
  modalDivider: { width: StyleSheet.hairlineWidth, height: '100%' },
  avatarToastWrap: {
    alignItems: 'center',
    marginTop: 12,
  },
  avatarToastPill: {
    height: 42,
    paddingHorizontal: 18,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  avatarToastText: { fontSize: 14 },
});
