import type { FriendSettingsParams } from '../../types/navigation';
import React, { useRef, useState } from 'react';
import { Platform, Alert, Pressable, Share, StyleSheet, Text, TextInput, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as Linking from 'expo-linking';
import * as Clipboard from 'expo-clipboard';

import { useQuery } from 'convex/react';
import { api } from '../../../convex/_generated/api';
import { deleteAgoraConversation } from '../../services/agoraChat';
import { enqueueOutboxOp, useOutboxFriendMetaOverlay } from '../../services/offlineOutbox';
import { useAppTheme } from '../../context/ThemeContext';
import { useAuth } from '../../hooks/useAuth';
import { haptic } from '../../constants/haptics';
import { cleanupFriendChatPrefs, useChatPrefs } from '../../hooks/chat/useChatPrefs';
import { getCachedFriendSync, removeCachedFriendSync } from '../../hooks/chat/useChatList';
import { clearChatMessagesMemory } from '../../hooks/chat/useChatMessages';
import { clearChatDraft } from '../../components/ChatInputBar';
import { clearVoiceTranscriptsForConversation } from '../../services/voiceTranscribe';
import { setHomePartnerCardSync } from '../../services/coldStartHydration';
import { prunePartnerPageMemory } from '../bind_partner';
import { useFriendActions } from '../../hooks/chat/useFriendActions';
import ChatSubPageFrame from '../../components/chat/ChatSubPageFrame';
import { chatColors, chatType } from '../../components/chat/chatDesign';
import FigmaSwitch from '../../components/ui/FigmaSwitch';
import SemanticIcon from '../../components/ui/SemanticIcon';
import { useSharedTypography } from '../../components/ui/sharedTypography';

// params: id, nickname, username, sync_id, remark
// 朋友设置页（通讯录详细页右上角「3 个点」跳转目标）
// 功能：设置朋友资料 / 朋友权限 / 推荐给朋友 / 添加到桌面 / 设为星标好友 /
//       加入黑名单 / 投诉 / 删除好友
export default function FriendSettingsScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? chatColors.dark : chatColors.light;
  const font = useSharedTypography();
  const router = useRouter();
  const { user, isConvexAuthenticated } = useAuth()!; // The chat routes are mounted inside AuthProvider.
  const { id, nickname, username, sync_id, remark } = useLocalSearchParams<{
    [Key in keyof FriendSettingsParams]: FriendSettingsParams[Key];
  }>();

  const prefs = useChatPrefs(user);
  const { deleteFriend } = useFriendActions(user);
  const liveFriends = useQuery(api.friends.listFriends, user && isConvexAuthenticated ? {} : 'skip');
  const liveFriend = liveFriends?.find((f) => String(f.id) === String(id)) ?? null;
  const cachedFriend = getCachedFriendSync(user?.id, id);
  const metaOverlay = useOutboxFriendMetaOverlay(user?.id, id);

  // 本地优先：离线编辑与云端实时值自动融合，按当前账号+好友作用域隔离，不串号
  const remarkScopeKey = `${user?.id ?? 'guest'}_${id ?? ''}`;
  const [localRemarkState, setLocalRemarkState] = useState<{ scope: string; value: string } | null>(null);
  const localRemarkOverride =
    localRemarkState && localRemarkState.scope === remarkScopeKey ? localRemarkState.value : null;
  const currentRemark =
    localRemarkOverride ??
    metaOverlay?.remark ??
    liveFriend?.remark ??
    cachedFriend?.remark ??
    remark ??
    '';

  const effectiveStarred =
    metaOverlay?.isStarred ??
    (liveFriend ? Boolean(liveFriend.isStarred) : cachedFriend ? Boolean(cachedFriend.is_starred) : prefs.isStarred(id));
  const effectiveBlocked =
    metaOverlay?.isBlocked ??
    (liveFriend ? Boolean(liveFriend.isBlocked) : cachedFriend ? Boolean(cachedFriend.isBlocked) : prefs.isBlocked(id));

  const displayName =
    currentRemark || liveFriend?.nickname || cachedFriend?.nickname || nickname || username || '未知用户';
  const displayId = liveFriend?.syncId || cachedFriend?.sync_id || sync_id || username || '暂无 ID';

  const [remarkEditing, setRemarkEditing] = useState(false);
  const [remarkDraft, setRemarkDraft] = useState(remark || '');
  const isDeletingRef = useRef(false);

  // ===== 1. 设置朋友资料（备注，本地优先立刻生效 + 离线队列后台静默同步）=====
  const handleSaveRemark = async () => {
    const nextRemark = remarkDraft.trim();
    haptic.success();
    setLocalRemarkState({ scope: remarkScopeKey, value: nextRemark });
    setRemarkDraft(nextRemark);
    setRemarkEditing(false);
    if (user?.id && id) {
      enqueueOutboxOp(user.id, {
        kind: 'friend.updateMeta',
        payload: { friendId: String(id), remark: nextRemark },
      });
    }
  };

  // ===== 2. 朋友权限 → 独立页 =====
  const handlePermission = () => {
    haptic.light();
    router.push({
      pathname: '/chat/friend_permission',
      params: { id, nickname: nickname || '' },
    });
  };

  // ===== 3. 推荐给朋友 =====
  const handleRecommend = async () => {
    haptic.light();
    try {
      await Share.share({
        message: `推荐你添加 Sync 好友「${displayName}」，Sync ID：${displayId}`,
      });
    } catch {
      // 用户取消分享，无需提示
    }
  };

  // ===== 4. 添加到桌面（生成深链，可复制或分享到桌面快捷方式）=====
  const handleAddToHome = () => {
    haptic.light();
    const deepLink = Linking.createURL('/chat_room', {
      queryParams: { targetId: id, targetName: displayName },
    });

    Alert.alert(
      '添加到桌面',
      `复制下面的专属链接，粘贴到系统「快捷指令 / 桌面快捷方式」中，即可一键直达与「${displayName}」的聊天。\n\n${deepLink}`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '复制链接',
          onPress: async () => {
            try {
              await Clipboard.setStringAsync(deepLink);
              haptic.success();
              Alert.alert('已复制', '专属链接已复制到剪贴板。');
            } catch {
              haptic.error();
              Alert.alert('复制失败', '请手动长按上方链接复制。');
            }
          },
        },
        {
          text: '分享',
          onPress: async () => {
            try {
              await Share.share({ message: `一键和「${displayName}」聊天：${deepLink}` });
            } catch {
              // 用户取消分享
            }
          },
        },
      ],
    );
  };

  // ===== 6. 加入黑名单 =====
  const handleBlock = () => {
    haptic.warning();
    const blocked = effectiveBlocked;
    Alert.alert(
      blocked ? '移出黑名单' : '加入黑名单',
      blocked
        ? `移出后，你将重新收到「${displayName}」的消息。`
        : `加入黑名单后，你将不再收到「${displayName}」的消息。`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: blocked ? '移出' : '加入',
          style: blocked ? 'default' : 'destructive',
          onPress: () => {
            const nextBlocked = !blocked;
            if (prefs.isBlocked(id) !== nextBlocked) prefs.toggleBlock(id);
            if (user?.id && id) {
              enqueueOutboxOp(user.id, {
                kind: 'friend.updateMeta',
                payload: { friendId: String(id), isBlocked: nextBlocked },
              });
            }
            haptic.success();
          },
        },
      ],
    );
  };

  // ===== 7. 投诉 → 独立页 =====
  const handleComplaint = () => {
    haptic.light();
    router.push({
      pathname: '/chat/complaint',
      params: { targetId: id, targetName: displayName, scope: 'friend' },
    });
  };

  // ===== 8. 删除好友 =====
  const handleDeleteFriend = () => {
    if (isDeletingRef.current) return;
    haptic.warning();
    Alert.alert(
      '删除好友',
      `确定要删除「${displayName}」吗？删除后聊天记录将不再显示，且需要重新添加才能继续聊天。`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '删除',
          style: 'destructive',
          onPress: async () => {
            if (isDeletingRef.current) return;
            isDeletingRef.current = true;
            try {
              const res = await deleteFriend(id);
              if (res.ok) {
                if (user?.id && id) {
                  void deleteAgoraConversation(String(id), user.id);
                  cleanupFriendChatPrefs(user.id, String(id));
                  removeCachedFriendSync(user.id, String(id));
                  clearChatMessagesMemory(user.id, String(id));
                  clearVoiceTranscriptsForConversation(user.id, String(id));
                  clearChatDraft(user.id, String(id));
                  prunePartnerPageMemory(user.id, String(id));
                  setHomePartnerCardSync(user.id, null);
                  AsyncStorage.multiRemove([
                    `@chatMessages_${user.id}_${id}`,
                    `@deletedMsgIds_${user.id}_${id}`,
                  ]).catch(() => {});
                  // 立刻从好友列表与搭子页本地缓存移除，避免返回瞬间闪烁残留
                  AsyncStorage.getItem(`@friends_list_${user.id}`)
                    .then((raw) => {
                      if (!raw) return;
                      const parsed = JSON.parse(raw);
                      if (Array.isArray(parsed)) {
                        const filtered = parsed.filter((f: { id?: string }) => String(f?.id) !== String(id));
                        return AsyncStorage.setItem(`@friends_list_${user.id}`, JSON.stringify(filtered));
                      }
                    })
                    .catch(() => {});
                  AsyncStorage.getItem(`@partner_page_data_${user.id}`)
                    .then((raw) => {
                      if (!raw) return;
                      const parsed = JSON.parse(raw) as { friends?: { id?: string }[]; boundPartnerId?: string | null };
                      if (parsed && typeof parsed === 'object') {
                        const nextFriends = Array.isArray(parsed.friends)
                          ? parsed.friends.filter((f) => String(f?.id) !== String(id))
                          : [];
                        const nextPartner =
                          parsed.boundPartnerId && String(parsed.boundPartnerId) === String(id)
                            ? null
                            : parsed.boundPartnerId ?? null;
                        return AsyncStorage.setItem(
                          `@partner_page_data_${user.id}`,
                          JSON.stringify({ ...parsed, friends: nextFriends, boundPartnerId: nextPartner }),
                        );
                      }
                    })
                    .catch(() => {});
                }
                haptic.success();
                router.replace('/(tabs)/chat');
              } else {
                haptic.error();
                Alert.alert('删除失败', res.error || '请稍后重试。');
              }
            } finally {
              isDeletingRef.current = false;
            }
          },
        },
      ],
    );
  };

  return (
    <ChatSubPageFrame dark={isDark} title="朋友设置">
      {/* 1. 设置朋友资料 */}
      <Text style={[chatType.sectionTitle, font('700'), styles.sectionHeadingFirst, { color: palette.primaryText }]}>
        资料与权限
      </Text>
      <View style={[styles.groupCard, { backgroundColor: palette.cardBg }]}>
        {remarkEditing ? (
          <View style={[styles.editRow, { borderBottomColor: palette.rowSeparator }]}>
            <TextInput
              style={[
                styles.input,
                font('400'),
                { color: palette.primaryText, borderBottomColor: palette.divider },
              ]}
              value={remarkDraft}
              onChangeText={setRemarkDraft}
              placeholder="输入备注名"
              placeholderTextColor={palette.mutedText}
              autoFocus
              returnKeyType="done"
              onSubmitEditing={handleSaveRemark}
            />
            <Pressable
              onPress={() => {
                setRemarkEditing(false);
                setRemarkDraft(currentRemark);
              }}
              accessibilityRole="button"
              accessibilityLabel="取消编辑备注"
              style={({ pressed }) => [pressed && styles.pressed]}
            >
              <Text style={[chatType.actionPill, font('500'), { color: palette.secondaryText }]}>取消</Text>
            </Pressable>
            <Pressable
              onPress={handleSaveRemark}
              accessibilityRole="button"
              accessibilityLabel="保存备注"
              style={({ pressed }) => [pressed && styles.pressed]}
            >
              <Text style={[chatType.actionPill, font('600'), { color: palette.accent }]}>保存</Text>
            </Pressable>
          </View>
        ) : (
          <Pressable
            style={({ pressed }) => [
              styles.row,
              { borderBottomColor: palette.rowSeparator },
              pressed && styles.pressed,
            ]}
            onPress={() => {
              haptic.light();
              setRemarkDraft(currentRemark || '');
              setRemarkEditing(true);
            }}
            accessibilityRole="button"
            accessibilityLabel="设置朋友资料"
          >
            <Text style={[chatType.rowTitle, font('400'), { color: palette.primaryText }]}>设置朋友资料</Text>
            <View style={styles.trailing}>
              <Text
                style={[chatType.rowSubtitle, font('400'), styles.valueText, { color: palette.secondaryText }]}
                numberOfLines={1}
              >
                {currentRemark || '未设置备注'}
              </Text>
              <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
            </View>
          </Pressable>
        )}

        <Pressable
          style={({ pressed }) => [
            styles.row,
            { borderBottomColor: palette.rowSeparator },
            pressed && styles.pressed,
          ]}
          onPress={handlePermission}
          accessibilityRole="button"
          accessibilityLabel="朋友权限"
        >
          <Text style={[chatType.rowTitle, font('400'), { color: palette.primaryText }]}>朋友权限</Text>
          <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
        </Pressable>

        <View style={styles.switchRow}>
          <View style={styles.switchTextCol}>
            <Text style={[chatType.rowTitle, font('400'), { color: palette.primaryText }]}>
              设为星标好友
            </Text>
            <Text style={[chatType.rowSubtitle, font('400'), { color: palette.secondaryText }]}>
              星标好友会排在通讯录最前
            </Text>
          </View>
          <FigmaSwitch
            value={effectiveStarred}
            onValueChange={() => {
              const nextStarred = !effectiveStarred;
              haptic.light();
              if (prefs.isStarred(id) !== nextStarred) prefs.toggleStar(id);
              if (user?.id && id) {
                enqueueOutboxOp(user.id, {
                  kind: 'friend.updateMeta',
                  payload: { friendId: String(id), isStarred: nextStarred },
                });
              }
            }}
            activeColor={palette.success}
            inactiveColor={isDark ? '#3a3b40' : '#e4e4e9'}
            accessibilityLabel="设为星标好友"
          />
        </View>
      </View>

      {/* 3 + 4. 推荐给朋友 / 添加到桌面 */}
      <Text style={[chatType.sectionTitle, font('700'), styles.sectionHeading, { color: palette.primaryText }]}>
        分享
      </Text>
      <View style={[styles.groupCard, { backgroundColor: palette.cardBg }]}>
        <Pressable
          style={({ pressed }) => [
            styles.row,
            { borderBottomColor: palette.rowSeparator },
            pressed && styles.pressed,
          ]}
          onPress={handleRecommend}
          accessibilityRole="button"
          accessibilityLabel="把它推荐给朋友"
        >
          <Text style={[chatType.rowTitle, font('400'), { color: palette.primaryText }]}>把它推荐给朋友</Text>
          <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
        </Pressable>

        <Pressable
          style={({ pressed }) => [styles.rowLast, pressed && styles.pressed]}
          onPress={handleAddToHome}
          accessibilityRole="button"
          accessibilityLabel="添加到桌面"
        >
          <Text style={[chatType.rowTitle, font('400'), { color: palette.primaryText }]}>添加到桌面</Text>
          <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
        </Pressable>
      </View>

      {/* 6 + 7 + 8. 黑名单 / 投诉 / 删除好友 */}
      <Text style={[chatType.sectionTitle, font('700'), styles.sectionHeading, { color: palette.primaryText }]}>
        安全
      </Text>
      <View style={[styles.groupCard, { backgroundColor: palette.cardBg }]}>
        <Pressable
          style={({ pressed }) => [
            styles.row,
            { borderBottomColor: palette.rowSeparator },
            pressed && styles.pressed,
          ]}
          onPress={handleBlock}
          accessibilityRole="button"
          accessibilityLabel={effectiveBlocked ? '移出黑名单' : '加入黑名单'}
        >
          <Text style={[chatType.rowTitle, font('400'), { color: palette.primaryText }]}>
            {effectiveBlocked ? '移出黑名单' : '加入黑名单'}
          </Text>
          <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
        </Pressable>

        <Pressable
          style={({ pressed }) => [
            styles.row,
            { borderBottomColor: palette.rowSeparator },
            pressed && styles.pressed,
          ]}
          onPress={handleComplaint}
          accessibilityRole="button"
          accessibilityLabel="投诉"
        >
          <Text style={[chatType.rowTitle, font('400'), { color: palette.primaryText }]}>投诉</Text>
          <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
        </Pressable>

        <Pressable
          style={({ pressed }) => [styles.rowLast, pressed && styles.pressed]}
          onPress={handleDeleteFriend}
          accessibilityRole="button"
          accessibilityLabel="删除好友"
        >
          <Text style={[chatType.rowTitle, font('500'), { color: palette.danger }]}>删除好友</Text>
        </Pressable>
      </View>
    </ChatSubPageFrame>
  );
}

const styles = StyleSheet.create({
  sectionHeadingFirst: {
    marginTop: 4,
    marginBottom: 10,
  },
  sectionHeading: {
    marginTop: 20,
    marginBottom: 10,
  },
  groupCard: {
    borderRadius: 18,
    paddingHorizontal: 16,
  },
  row: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 12,
  },
  rowLast: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  switchRow: {
    minHeight: 64,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  switchTextCol: { flex: 1, gap: 2 },
  trailing: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexShrink: 1,
  },
  valueText: { maxWidth: 160 },
  editRow: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  input: {
    flex: 1,
    fontSize: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingVertical: 6,
  },
  pressed: Platform.OS === 'ios' ? { opacity: 0.68 } : {},
});
