// --- START OF FILE src/app/settings/security.tsx ---
import React, { useState } from 'react';
import { Platform, ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { router } from 'expo-router';

import { useAppTheme } from '../../context/ThemeContext';
import { DEVICE_DATA_PROTECTION_NOTES } from '../../constants/security';
import { haptic } from '../../constants/haptics';
import { useMutation } from 'convex/react';
import { api } from '../../../convex/_generated/api';
import { convexClient } from '../../services/convex';
import { clearMediaCacheForOwner } from '../../services/mediaCache';
import { clearOutboxForUser } from '../../services/offlineOutbox';
import { clearColdStartHydrationForUser, forgetLastActiveTabMemory } from '../../services/coldStartHydration';
import { clearLocalProfileMediaMemory } from '../../services/avatarDiskCache';
import { clearVoiceTranscriptsMemoryForUser } from '../../services/voiceTranscribe';
import { clearSignedUrlCache } from '../../hooks/chat/useSignedMediaUrl';
import { clearAllChatMessagesMemoryForUser } from '../../hooks/chat/useChatMessages';
import { clearChatListMemoryForUser } from '../../hooks/chat/useChatList';
import { clearAllChatDraftsForUser } from '../../components/ChatInputBar';
import { clearHealthPrefsMemory } from '../../hooks/health/useHealthPrefsStore';
import { clearHealthStorageMemory } from '../../hooks/health/useHealthStorage';
import { clearHealthV2MemoryForUser } from '../../hooks/health/useHealthV2Store';
import { clearPartnerHealthMemoryForUser } from '../../hooks/health/useHealthCloud';
import { clearBrowserHistoryMemory } from '../../hooks/browser/useBrowserHistory';
import { clearSkipIntroOutroMemory } from '../../hooks/browser/useSkipIntroOutro';
import { clearBrowserLastUrlMemory } from '../../context/BrowserSessionContext';
import { clearMomentsMemoryForUser } from '../moments';
import { clearPrivateSpaceMemoryForUser } from '../private';
import { prunePartnerPageMemory } from '../bind_partner';
import { useAuth } from '../../hooks/useAuth';
import { useAccountSwitcher } from '../../hooks/useAccountSwitcher';
import SettingsPage, { GroupTitle } from '../../components/settings/SettingsPage';
import { useSharedTypography } from '../../components/ui/sharedTypography';
import { profileColors, profileType } from '../../components/profile/profileDesign';

// 🔒 安全审计 #29：账号安全说明
const SECURITY_SECTIONS = [
  {
    title: '登录与会话安全',
    body: '账号使用邮箱 + 密码登录，密码要求至少 8 位且包含字母与数字。登录凭证由 Convex Auth 托管，本地仅通过系统硬件钥匙串保存加密后的会话令牌。',
  },
  {
    title: '推送通知安全',
    body: '推送令牌仅存储在服务端，客户端无法读取他人令牌。所有推送请求必须携带有效登录凭证，并由服务端校验双方社交关系后才允许发送。',
  },
  {
    title: '数据清除',
    body: '如需清除本机缓存数据，可在「健康与打卡偏好」中重置今日打卡数据，或在「存储空间」中清理本地缓存；如需彻底删除云端全部数据，请使用本页底部的「注销账号」，该操作需二次确认且不可逆。',
  },
  {
    title: '注销账号',
    body: '注销将永久删除账号、聊天记录、媒体文件、健康数据与好友关系。为防误触，注销流程包含两次确认弹窗，确认后立即执行且无法撤销。',
  },
  // 🔒 安全审计 #26：设备敏感数据保护说明（文案源：src/constants/security.js）
  ...DEVICE_DATA_PROTECTION_NOTES,
];

// 🧹 P2-19：仅属于「当前用户」的本地存储 key 前缀（以 user.id 结尾）
const USER_SCOPED_KEY_PREFIXES = [
  'sync_chat_favorites_v1_', // 聊天收藏（useChatFavorites）
  'sync_chat_prefs_v1_',     // 会话级偏好：置顶/隐藏/免打扰/星标/拉黑/背景（useChatPrefs）
];

// 🆔 TASK-P0.3 / B1-F：V2 用户作用域 key 前缀（user.id 位于末尾）
//    ⚠️ 必须精确匹配「当前用户」的命名空间，绝不能按前缀一刀切删除，
//       否则会把其他账号的 V2 健康/浏览器/资料缓存一并清掉。
const USER_SCOPED_V2_KEY_PREFIXES = [
  '@sync_health_v2_',            // 健康本地数据（useHealthStorage）
  '@sync_browser_history_v2_',   // 浏览历史（useBrowserHistory）
  '@sync_browser_bookmarks_v2_', // 书签（useBrowserHistory）
  '@sync_browser_bookmarks_seed_v2_', // 书签种子版本（useBrowserHistory）
  '@user_profile_cache_v2_',     // 个人资料缓存（useProfileCache）
];

// 🧹 M-6：聊天消息缓存的「用户维度」前缀（user.id 位于中间，后接对方 ID）
//    改造后 Key 形如 @chatMessages_<userId>_<targetId>，
//    因此不能再用 startsWith 匹配，需用 includes 判断 user.id 是否在 Key 中。
const USER_SCOPED_CHAT_CACHE_PREFIXES = [
  '@chatMessages_',   // 消息缓存（useChatMessages / invite_friend / bind_partner）
  '@deletedMsgIds_',  // 本地已删除消息 ID 集合
  '@sync_chat_draft_v1_',       // 聊天草稿
  '@sync_voice_transcript_v1_', // 语音转文字缓存
  '@partner_health_v2_',        // 搭子健康缓存（viewerId_partnerId_date）
  '@friend_moments_',           // 好友动态缓存（ownerId_friendId）
  '@chat_bg_',                  // 聊天背景设置
];

// 🚫 绝对不能删除的「全局 / 设备级」key（多账号共享或与账号无关）
const GLOBAL_EXACT_KEYS = new Set([
  '@app_known_accounts', // 本机多账号档案
  '@app_theme_mode',     // 全局主题
  '@app_settings',       // 全局设备级默认偏好（注意：@app_settings_user_<uid> 属于当前用户，必须允许清理）
  '@sync_device_id',     // 放映室设备 ID
  '@water', '@meals', '@maxWater', '@motto', '@mealGuides', // 健康数据（旧全局，保留）
  '@streak', '@lastCheckIn', '@lastActive',
  '@browser_bookmarks', '@browser_history', // 浏览器书签/历史（旧全局，保留）
]);

const isGlobalKey = (key: string) => GLOBAL_EXACT_KEYS.has(key);

/**
 * 🆔 B1-F：判断 key 是否属于「当前用户」的 V2 命名空间。
 * 形如 `@sync_health_v2_<userId>_water` / `@sync_browser_history_v2_<userId>`。
 */
const isCurrentUserV2Key = (key: string, userId: string) => {
  if (!userId) return false;
  return USER_SCOPED_V2_KEY_PREFIXES.some((prefix) => {
    if (!key.startsWith(prefix)) return false;
    const rest = key.slice(prefix.length);
    return rest === userId || rest.startsWith(`${userId}_`);
  });
};

// 🧹 M-6：严格按「归属主账号段」校验聊天与双人复合 key，
//    Key 格式：`<prefix><ownerId>_<peerId>`（例如 @chatMessages_A_B 归属 A，绝不在 B 注销时误删）
const isCurrentUserOwnedCompoundKey = (key: string, userId: string) => {
  if (!userId) return false;
  return USER_SCOPED_CHAT_CACHE_PREFIXES.some((prefix) => {
    if (!key.startsWith(prefix)) return false;
    const rest = key.slice(prefix.length);
    return rest === userId || rest.startsWith(`${userId}_`) || rest.startsWith(`${userId}::`);
  });
};

/**
 * 判断任意未知前缀的 key 是否明确归属当前 userId（仅匹配 `_${userId}` 结尾或紧接子字段，
 * 排除 `otherUserId_${userId}` 作为对方 peerId 出现在其他账号命名空间的情况）。
 */
const isSafeOwnedUserKey = (key: string, userId: string): boolean => {
  if (!userId || !key.includes(userId)) return false;
  if (isGlobalKey(key)) return false;
  if (USER_SCOPED_V2_KEY_PREFIXES.some((p) => key.startsWith(p))) {
    return isCurrentUserV2Key(key, userId);
  }
  if (USER_SCOPED_CHAT_CACHE_PREFIXES.some((p) => key.startsWith(p))) {
    return isCurrentUserOwnedCompoundKey(key, userId);
  }
  // 常见用户单段归属键（以 _<userId> / ::<userId> 结尾，如 @app_settings_user_<uid>、@friends_list_<uid>、@sync_cinema_session_v1_<uid>）
  return (
    key.endsWith(`_${userId}`) ||
    key.endsWith(`::${userId}`) ||
    key.includes(`_${userId}_`) && !key.startsWith('@chat') && !key.startsWith('@deleted') && !key.startsWith('@partner_health')
  );
};

/**
 * 精准清理「当前用户」相关的本地存储与全模块内存镜像，绝不误删其他账号数据。
 */
const clearCurrentUserLocalState = async (userId: string | null) => {
  if (!userId) return;

  // 先清理全模块内存镜像，防止注销返回后闪现旧账号数据
  clearColdStartHydrationForUser(userId);
  forgetLastActiveTabMemory(userId);
  clearLocalProfileMediaMemory(userId);
  clearAllChatMessagesMemoryForUser(userId);
  clearChatListMemoryForUser(userId);
  clearVoiceTranscriptsMemoryForUser(userId);
  clearAllChatDraftsForUser(userId);
  clearHealthPrefsMemory(userId);
  clearHealthStorageMemory(userId);
  clearHealthV2MemoryForUser(userId);
  clearPartnerHealthMemoryForUser(userId);
  clearBrowserHistoryMemory(userId);
  clearSkipIntroOutroMemory(userId);
  clearBrowserLastUrlMemory(userId);
  clearMomentsMemoryForUser(userId);
  clearPrivateSpaceMemoryForUser(userId);
  prunePartnerPageMemory(userId);
  clearSignedUrlCache(userId);

  const keysToRemove = new Set<string>();

  // ① 显式用户级 key
  USER_SCOPED_KEY_PREFIXES.forEach((prefix) => keysToRemove.add(`${prefix}${userId}`));

  // ② 扫描全部 key，严格按主归属过滤当前 userId 的键（绝不误删其他账号以 userId 为对方 peer 的聊天/健康记录）
  try {
    const allKeys = await AsyncStorage.getAllKeys();
    allKeys.forEach((key) => {
      if (isSafeOwnedUserKey(key, userId)) {
        keysToRemove.add(key);
      }
    });
  } catch {
    // 扫描失败时仍保留 ① 中的显式 key，继续执行移除
  }

  if (keysToRemove.size === 0) return;
  await AsyncStorage.multiRemove([...keysToRemove]);
};

export default function SecurityScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? profileColors.dark : profileColors.light;
  const font = useSharedTypography();
  const { signOut, user } = useAuth()!; // Settings are mounted inside AuthProvider.
  const { forgetAccount } = useAccountSwitcher();
  const deleteMyAccountMutation = useMutation(api.users.deleteMyAccount);
  const [isDeleting, setIsDeleting] = useState(false);

  // 🔒 安全审计 #9：真正的注销执行体（仅在二次确认通过后调用）
  const performAccountDeletion = async () => {
    if (!convexClient?.connectionState().isWebSocketConnected) {
      Alert.alert('需要联网', '注销账号需要联网同步清除云端数据，请恢复网络后重试。');
      return;
    }
    haptic.heavy();
    setIsDeleting(true);

    // 必须在 signOut 之前捕获 user.id，否则会话清除后无法定位用户级 key
    const currentUserId = user?.id ?? null;

    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      await Promise.race([
        deleteMyAccountMutation({}),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('DELETE_ACCOUNT_TIMEOUT')), 15000);
        }),
      ]);
    } catch (err) {
      const msg = String((err as { message?: unknown } | null)?.message ?? '');
      Alert.alert(
        '注销失败',
        msg === 'DELETE_ACCOUNT_TIMEOUT' ? '网络请求超时，请检查网络后重试。' : '注销失败，请稍后重试。',
      );
      setIsDeleting(false);
      return;
    } finally {
      if (timer) clearTimeout(timer);
    }

    // 🔒 P2-19：注销成功后仅清除「当前用户」的本地状态，
    //    不再使用 AsyncStorage.clear() 误删全盘数据（其他账号的聊天记录与全局偏好必须保留）
    try {
      await clearCurrentUserLocalState(currentUserId);
      if (currentUserId) {
        await clearMediaCacheForOwner(currentUserId);
        await clearOutboxForUser(currentUserId);
        await forgetAccount(currentUserId);
      }
    } catch {
      // 清缓存失败不阻断注销流程
    }

    haptic.success();

    // 先结束会话（signOut 内部会抹除云端 expo_push_token），再强制跳转登录页
    try {
      await signOut();
    } catch {
      // 会话已失效时忽略
    }

    setIsDeleting(false);
    Alert.alert('账号已注销', '您在云端的所有数据已被彻底抹除。', [
      { text: '好的', onPress: () => router.replace('/auth') },
    ]);
  };

  // 🔒 安全审计 #9：二次确认 —— 第一次弹窗说明后果，第二次弹窗再次明确「不可逆」
  const handleDeleteAccount = () => {
    if (isDeleting) return;
    haptic.warning();
    Alert.alert(
      '永久注销账号',
      '您的账号、所有聊天记录、图片、健康数据及好友关系将被永久删除且无法恢复！\n\n您确定要进行此操作吗？',
      [
        { text: '手滑了', style: 'cancel' },
        {
          text: '继续',
          style: 'destructive',
          onPress: () => {
            // 第二次确认：明确警示不可逆，用户再次确认后才真正执行
            Alert.alert(
              '⚠️ 最后确认',
              '此操作不可逆，将永久删除所有聊天与打卡数据，且无法通过任何方式找回。\n\n确认永久注销？',
              [
                { text: '取消', style: 'cancel' },
                { text: '确认永久注销', style: 'destructive', onPress: performAccountDeletion },
              ]
            );
          },
        },
      ]
    );
  };

  return (
    <SettingsPage
      title="账户与安全"
      footer={'最后更新：2026 年 10 月\n如对本说明有任何疑问，可通过「个人资料」页面联系我们。'}
    >
      <Text style={[profileType.caption, font('400'), styles.intro, { color: palette.secondaryText }]}>
        我们采用业界通行的安全措施保护你的账号与数据。以下说明帮助你了解账号安全机制与数据清除方式。
      </Text>

      {SECURITY_SECTIONS.map((section) => (
        <View
          key={section.title}
          style={[styles.card, { backgroundColor: palette.cardBg }]}
        >
          <Text style={[profileType.rowTitle, font('600'), styles.cardTitle, { color: palette.primaryText }]}>
            {section.title}
          </Text>
          <Text style={[profileType.caption, font('400'), styles.cardBody, { color: palette.secondaryText }]}>
            {section.body}
          </Text>
        </View>
      ))}

      {/* 🔒 危险操作区：注销账号 */}
      <GroupTitle>危险操作</GroupTitle>
      <Pressable
        style={({ pressed }) => [
          styles.dangerBtn,
          { backgroundColor: palette.cardBg },
          isDeleting && styles.dangerBtnDisabled,
          pressed && styles.pressed,
        ]}
        onPress={handleDeleteAccount}
        disabled={isDeleting}
        accessibilityRole="button"
        accessibilityLabel="注销账号"
        accessibilityHint="永久删除账号及全部云端数据，需二次确认"
      >
        {isDeleting ? (
          <ActivityIndicator size="small" color={palette.danger} />
        ) : (
          <Text style={[profileType.rowTitle, font('600'), { color: palette.danger }]}>注销账号</Text>
        )}
      </Pressable>
      <Text style={[profileType.tileSubtitle, font('400'), styles.dangerHint, { color: palette.secondaryText }]}>
        注销后账号、聊天记录、媒体文件、健康数据与好友关系将被永久删除，无法恢复。
      </Text>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  intro: { lineHeight: 20, marginBottom: 16, paddingHorizontal: 4 },
  card: { borderRadius: 18, padding: 18, marginBottom: 12 },
  cardTitle: { marginBottom: 8 },
  cardBody: { lineHeight: 21 },
  dangerBtn: {
    minHeight: 56,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dangerBtnDisabled: { opacity: 0.5 },
  dangerHint: { lineHeight: 18, marginTop: 10, paddingHorizontal: 4 },
  pressed: Platform.OS === 'ios' ? { opacity: 0.68 } : {},
});
// --- END OF FILE src/app/settings/security.tsx ---
