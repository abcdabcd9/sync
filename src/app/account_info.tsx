import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Platform,
  ActivityIndicator,
  Alert,
  Image,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import * as ImagePicker from 'expo-image-picker';
import { File, Paths } from 'expo-file-system';
import { useRouter, useFocusEffect } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import AsyncStorage from '@react-native-async-storage/async-storage';
import GlassSurface from '../components/ui/GlassSurface';

import { useAppTheme } from '../context/ThemeContext';
import { useAuth } from '../hooks/useAuth';
import { useHealthData } from '../hooks/useHealthData';
import { supabase } from '../services/supabase';
import {
  readProfileCache,
  writeProfileCache,
  normalizeProfile,
  type ProfileCacheRecord,
} from '../hooks/profile/useProfileCache';
import SettingsPage, { Group, useSettingsSplit } from '../components/settings/SettingsPage';
import SemanticIcon from '../components/ui/SemanticIcon';
import AppleSpringModal from '../components/ui/AppleSpringModal';
import { SkeletonCrossfade } from '../components/ui/Skeleton';
import { AccountInfoSkeleton } from '../components/ui/SkeletonPresets';
import AvatarCropModal from '../components/profile/AvatarCropModal';
import ChatMediaPickerSheet, { type PickedMediaAsset } from '../components/chat/ChatMediaPickerSheet';
import { useSharedTypography } from '../components/ui/sharedTypography';
import { getInitialChar, profileColors, profileType } from '../components/profile/profileDesign';

// 🔒 安全审计 #18：输入长度与格式的硬性约束（与数据库 CHECK 约束保持一致）
const NICKNAME_MAX = 20;
const SYNC_ID_MIN = 3;
const SYNC_ID_MAX = 15;
const SYNC_ID_PATTERN = /^[A-Za-z0-9_]+$/;

// 云端 profiles 查询超时（毫秒）。超时即降级到本地缓存，绝不让界面永久转圈。
const PROFILE_FETCH_TIMEOUT_MS = 8000;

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
  if (!SYNC_ID_PATTERN.test(v)) return 'Sync ID 仅支持字母、数字与下划线（_），不能包含空格或特殊符号。';
  return null;
};

export default function AccountInfoScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? profileColors.dark : profileColors.light;
  const font = useSharedTypography();
  const router = useRouter();
  const settingsSplit = useSettingsSplit();
  const { user } = useAuth()!;
  const health = useHealthData();

  const [profile, setProfile] = useState<ProfileCacheRecord | null>(null);
  const [loadingProfile, setLoadingProfile] = useState(true);

  const [activeModal, setActiveModal] = useState<'nickname' | 'syncId' | null>(null);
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
  const [localAvatarUri, setLocalAvatarUri] = useState<string | null>(null);
  const [localCoverUri, setLocalCoverUri] = useState<string | null>(null);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [editValue, setEditValue] = useState<string | null | undefined>('');
  const [isSaving, setIsSaving] = useState(false);

  const [boundPartnerName, setBoundPartnerName] = useState('未绑定');

  const profileRef = React.useRef<ProfileCacheRecord | null>(null);
  useEffect(() => {
    profileRef.current = profile;
  }, [profile]);

  useEffect(() => {
    let isMounted = true;
    const fetchProfileData = async () => {
      if (!user) {
        if (isMounted) setLoadingProfile(false);
        return;
      }

      // 1. 第 0 帧：本地缓存优先
      const cached = await readProfileCache(user.id);
      if (cached && isMounted) {
        setProfile(cached);
        setLoadingProfile(false);
      }

      // 2. 云端刷新（带超时保护）
      try {
        const queryPromise = supabase!
          .from('profiles')
          .select('id, username, sync_id, nickname, last_id_modified_at')
          .eq('id', user.id)
          .single();

        const timeoutPromise = new Promise<never>((_, reject) => {
          setTimeout(() => reject(new Error('profile-fetch-timeout')), PROFILE_FETCH_TIMEOUT_MS);
        });

        const { data: myProfile, error } = await Promise.race([queryPromise, timeoutPromise]);
        if (error) throw error;

        if (myProfile) {
          const nextProfile = normalizeProfile(myProfile);
          if (isMounted) setProfile(nextProfile);
          writeProfileCache(nextProfile);
        }
      } catch (e) {
        console.warn('离线状态，继续使用本地缓存的个人资料', (e as { message?: unknown } | null)?.message ?? e);
      }

      // 3. 本地缓存优先恢复搭子昵称
      let cachedPartnerName = cached?.bound_partner_nickname || null;
      try {
        const cachedPartnerId = cached?.bound_partner_id || null;
        if (cachedPartnerId && !cachedPartnerName) {
          const friendsRaw = await AsyncStorage.getItem(`@friends_list_${user.id}`);
          const cachedFriends = friendsRaw ? JSON.parse(friendsRaw) : null;
          if (Array.isArray(cachedFriends)) {
            const hit = cachedFriends.find((f) => f && f.id === cachedPartnerId);
            if (hit) cachedPartnerName = hit.nickname || hit.username || null;
          }

          if (!cachedPartnerName) {
            const chatListRaw = await AsyncStorage.getItem(`@chatList_${user.id}`);
            const cachedChatList: {
              friends?: Pick<ProfileCacheRecord, 'id' | 'nickname' | 'username'>[];
            } | null = chatListRaw ? JSON.parse(chatListRaw) : null;
            if (cachedChatList && Array.isArray(cachedChatList.friends)) {
              const hit = cachedChatList.friends.find((f) => f && f.id === cachedPartnerId);
              if (hit) cachedPartnerName = hit.nickname || hit.username || null;
            }
          }
        }
      } catch (cacheError) {
        console.warn('⚠️ 读取本地好友缓存（搭子昵称）失败:', (cacheError as { message?: unknown } | null)?.message ?? cacheError);
      }

      if (cachedPartnerName && isMounted) {
        setBoundPartnerName(cachedPartnerName);
      }

      try {
        const { data: partnerData } = await supabase!
          .from('profiles')
          .select('bound_partner_id')
          .eq('id', user.id)
          .single();
        if (partnerData?.bound_partner_id && isMounted) {
          const { data: pName } = await supabase!
            .from('profiles')
            .select('nickname, username')
            .eq('id', partnerData.bound_partner_id)
            .single();
          if (pName) {
            const partnerName = pName.nickname || pName.username;
            setBoundPartnerName(partnerName);
            if (partnerName) {
              writeProfileCache({
                ...(cached || {}),
                ...(profileRef.current || {}),
                id: user.id,
                bound_partner_id: partnerData.bound_partner_id,
                bound_partner_nickname: partnerName,
              });
            }
          }
        } else if (isMounted) {
          const hasBoundPartner = Boolean(cached?.bound_partner_id || cachedPartnerName);
          if (!hasBoundPartner) {
            setBoundPartnerName('未绑定');
          }
        }
      } catch {
        if (!cachedPartnerName) {
          console.warn('离线，搭子昵称暂用本地缓存');
        }
      }

      if (isMounted) {
        const finalPartnerId = cached?.bound_partner_id || profileRef.current?.bound_partner_id || null;
        if (finalPartnerId) {
          setBoundPartnerName((prev) => (prev && prev !== '未绑定' ? prev : '守护伴侣'));
        }
      }

      if (isMounted) setLoadingProfile(false);
    };

    fetchProfileData();
    return () => {
      isMounted = false;
    };
  }, [user]);

  const syncPartner = useCallback(async () => {
    if (!user?.id) return;
    const currentUserId = user.id;

    try {
      const { data: mine } = await supabase!
        .from('profiles')
        .select('id, username, sync_id, nickname, last_id_modified_at, bound_partner_id')
        .eq('id', currentUserId)
        .single();

      if (!mine) return;

      const nextProfile = normalizeProfile(mine);
      setProfile(nextProfile);
      writeProfileCache(nextProfile);

      const { data: activePartnerId } = await supabase!.rpc('get_active_partner_id');
      if (activePartnerId) {
        const { data: partner } = await supabase!
          .from('profiles')
          .select('nickname, username')
          .eq('id', activePartnerId)
          .single();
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
  }, [user]);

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

  const openEditModal = async (type: 'nickname' | 'syncId') => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);

    if (type === 'syncId' && profile?.last_id_modified_at) {
      const { data: serverTimeStr, error } = await supabase!.rpc('get_server_time');
      const now = error || !serverTimeStr ? Date.now() : new Date(serverTimeStr).getTime();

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

    setEditValue(type === 'nickname' ? profile?.nickname : profile?.sync_id);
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
    } else if (activeModal === 'syncId') {
      const err = validateSyncId(newValue);
      if (err) {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
        Alert.alert('Sync ID 格式错误', err);
        return;
      }
    } else {
      return;
    }

    setIsSaving(true);

    let updatePayload: Partial<Pick<ProfileCacheRecord, 'nickname' | 'sync_id' | 'last_id_modified_at'>> = {};
    if (activeModal === 'nickname') {
      updatePayload = { nickname: newValue };
    } else if (activeModal === 'syncId') {
      const { data: serverTimeStr } = await supabase!.rpc('get_server_time');
      const nowUtc = serverTimeStr || new Date().toISOString();

      updatePayload = {
        sync_id: newValue,
        last_id_modified_at: nowUtc,
      };
    }

    const { error } = await supabase!.from('profiles').update(updatePayload).eq('id', user!.id);

    setIsSaving(false);

    if (error) {
      const isSyncIdLimitError =
        activeModal === 'syncId' &&
        (error.code === '23514' || /sync.?id|一年|year/i.test(error.message || ''));

      if (isSyncIdLimitError) {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
        Alert.alert('修改失败', 'Sync ID 每年仅可修改一次');
        return;
      } else if (error.code === '23505' && activeModal === 'syncId') {
        Alert.alert('修改失败', '该 ID 已被其他用户占用！');
      } else if (error.code === '23514' || error.code === '23502') {
        Alert.alert('修改失败', '内容格式不符合要求，请检查后重试。');
      } else if (error.code === '42501' || error.code === 'PGRST301') {
        Alert.alert('修改失败', '登录状态已失效，请重新登录。');
      } else {
        Alert.alert('修改失败', '修改失败，请稍后重试。');
      }
      return;
    }

    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    const nextProfile = normalizeProfile({ ...profile, ...updatePayload });
    setProfile(nextProfile);
    writeProfileCache(nextProfile);
    setActiveModal(null);
  };

  useEffect(() => {
    if (!user?.id) return;
    let cancelled = false;
    AsyncStorage.getItem(`@profile_avatar_${user.id}`)
      .then((uri) => {
        if (!cancelled && uri) setLocalAvatarUri(uri);
      })
      .catch(() => {});
    AsyncStorage.getItem(`@profile_cover_${user.id}`)
      .then((uri) => {
        if (!cancelled && uri) setLocalCoverUri(uri);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [user?.id]);

  const persistPickedImage = (sourceUri: string, prefix: string, uid: string): string => {
    try {
      const dest = new File(Paths.document, `${prefix}_${uid}_${Date.now()}.jpg`);
      new File(sourceUri).copy(dest);
      return dest.uri;
    } catch {
      return sourceUri;
    }
  };

  const applySelectedAvatarUri = async (sourceUri: string) => {
    if (!user?.id) return;
    setAvatarCropVisible(false);
    setUploadingAvatar(true);
    flashAvatarToast('uploading', '正在上传头像…', 0);
    try {
      const savedUri = persistPickedImage(sourceUri, 'profile_avatar', user.id);
      setLocalAvatarUri(savedUri);
      await AsyncStorage.setItem(`@profile_avatar_${user.id}`, savedUri);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      flashAvatarToast('success', '头像已更新', 2200);
    } catch {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      flashAvatarToast('error', '头像上传失败，请重试。', 2600);
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handlePickAvatarSystem = async () => {
    setAvatarSheetVisible(false);
    if (!user?.id) return;
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        Alert.alert('需要相册权限', '请在系统设置中允许访问相册以更换头像。');
        return;
      }
      const res = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.75,
      });
      if (res.canceled || !res.assets?.[0]?.uri) return;
      await applySelectedAvatarUri(res.assets[0].uri);
    } catch {
      flashAvatarToast('error', '头像上传失败，请重试。', 2600);
    }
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

  const handleCoverAssetsPicked = async (assets: PickedMediaAsset[]) => {
    const picked = assets[0];
    if (!picked?.uri || !user?.id) return;
    try {
      const savedUri = persistPickedImage(picked.uri, 'profile_cover', user.id);
      setLocalCoverUri(savedUri);
      await AsyncStorage.setItem(`@profile_cover_${user.id}`, savedUri);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      Alert.alert('背景已更新', '新的个人主页背景图片已保存。');
    } catch {
      Alert.alert('更换失败', '请稍后重试选择照片。');
    }
  };

  const handleResetCover = async () => {
    setCoverSheetVisible(false);
    if (!user?.id) return;
    setLocalCoverUri(null);
    await AsyncStorage.removeItem(`@profile_cover_${user.id}`).catch(() => {});
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  };

  const displayNickname = profile?.nickname || '我的昵称';
  const avatarChar = getInitialChar(profile?.nickname || profile?.sync_id, 'S');
  const avatarUri = localAvatarUri || profile?.avatar_url || null;
  const bioText = health?.motto || '记录生活中的每一个瞬间。';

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
              ) : avatarUri ? (
                <Image source={{ uri: avatarUri }} style={styles.avatarImage} />
              ) : (
                <Text style={[styles.avatarText, font('700'), { color: palette.avatarText }]}>
                  {avatarChar}
                </Text>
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
              accessibilityLabel={localCoverUri ? '主页背景，已自定义图片' : '主页背景，默认渐变'}
            >
              <Text style={[profileType.rowTitle, font('400'), { color: palette.primaryText }]}>
                主页背景
              </Text>
              <View style={styles.rowRight}>
                {localCoverUri ? (
                  <Image source={{ uri: localCoverUri }} style={styles.coverThumb} resizeMode="cover" />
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
              onPress={() => {
                if (settingsSplit.embedded && settingsSplit.selectRoute) {
                  settingsSplit.selectRoute('/settings/health');
                } else {
                  router.push('/settings/health');
                }
              }}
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

      {/* 自制相册选择器：更换主页背景 */}
      <ChatMediaPickerSheet
        visible={coverPickerVisible}
        onClose={() => setCoverPickerVisible(false)}
        mediaTypes="photo"
        maxSelection={1}
        title="选择背景图片"
        confirmLabel="使用"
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

      {/* Figma P2.4 `395:717` 更换头像底部弹性 Liquid Glass 卡片 */}
      <AppleSpringModal
        visible={avatarSheetVisible}
        variant="sheet"
        onClose={() => setAvatarSheetVisible(false)}
      >
        <GlassSurface dark={isDark} radius={26} style={styles.avatarSheetCard}>
          <Text style={[styles.avatarSheetTitle, font('700'), { color: palette.primaryText }]}>
            更换头像
          </Text>
          <Text style={[styles.avatarSheetSub, font('400'), { color: palette.secondaryText }]}>
            从相册选择新的头像。
          </Text>
          <View style={styles.avatarSheetActions}>
            <Pressable
              onPress={() => setAvatarSheetVisible(false)}
              style={({ pressed }) => [styles.avatarSheetBtn, pressed && styles.pressed]}
            >
              <Text style={[styles.avatarSheetBtnText, font('500'), { color: palette.primaryText }]}>
                取消
              </Text>
            </Pressable>
            <Pressable
              onPress={handlePickAvatar}
              style={({ pressed }) => [styles.avatarSheetBtn, pressed && styles.pressed]}
            >
              <Text style={[styles.avatarSheetBtnText, font('600'), { color: palette.accent }]}>
                选择照片
              </Text>
            </Pressable>
          </View>
        </GlassSurface>
      </AppleSpringModal>

      {/* 更换主页背景底部弹性 Liquid Glass 卡片 */}
      <AppleSpringModal
        visible={coverSheetVisible}
        variant="sheet"
        onClose={() => setCoverSheetVisible(false)}
      >
        <GlassSurface dark={isDark} radius={26} style={styles.avatarSheetCard}>
          <Text style={[styles.avatarSheetTitle, font('700'), { color: palette.primaryText }]}>
            更换主页背景
          </Text>
          <Text style={[styles.avatarSheetSub, font('400'), { color: palette.secondaryText }]}>
            从相册选择图片作为个人主页头部背景。
          </Text>
          <View style={styles.avatarSheetActions}>
            <Pressable
              onPress={() => setCoverSheetVisible(false)}
              style={({ pressed }) => [styles.avatarSheetBtn, pressed && styles.pressed]}
            >
              <Text style={[styles.avatarSheetBtnText, font('500'), { color: palette.primaryText }]}>
                取消
              </Text>
            </Pressable>
            {localCoverUri ? (
              <Pressable
                onPress={() => {
                  void handleResetCover();
                }}
                style={({ pressed }) => [styles.avatarSheetBtn, pressed && styles.pressed]}
              >
                <Text style={[styles.avatarSheetBtnText, font('500'), { color: palette.danger }]}>
                  恢复默认
                </Text>
              </Pressable>
            ) : null}
            <Pressable
              onPress={() => {
                void handlePickCover();
              }}
              style={({ pressed }) => [styles.avatarSheetBtn, pressed && styles.pressed]}
            >
              <Text style={[styles.avatarSheetBtnText, font('600'), { color: palette.accent }]}>
                选择照片
              </Text>
            </Pressable>
          </View>
        </GlassSurface>
      </AppleSpringModal>

      <AppleSpringModal
        visible={activeModal !== null}
        variant="dialog"
        avoidKeyboard
        onClose={() => setActiveModal(null)}
      >
        <View style={[styles.modalCard, { backgroundColor: palette.cardBg }]}>
          <Text style={[styles.modalTitle, font('600'), { color: palette.primaryText }]}>
            {activeModal === 'nickname' ? '设置个性昵称' : '设置 Sync ID'}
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
            placeholderTextColor={palette.mutedText}
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={activeModal === 'nickname' ? NICKNAME_MAX : SYNC_ID_MAX}
          />

          <Text style={[styles.modalHint, { color: palette.secondaryText }]}>
            {activeModal === 'nickname'
              ? `${(editValue || '').trim().length}/${NICKNAME_MAX} 字符`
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
