import type { FriendProfile, FriendRelation, FriendRequestWithProfile } from '../../hooks/chat/useChatList';
import React, { useCallback } from 'react';
import { Platform, Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';

import { useAppTheme } from '../../context/ThemeContext';
import { useAuth } from '../../hooks/useAuth';
import { supabase } from '../../services/supabase';
import { haptic } from '../../constants/haptics';
import { useChatList } from '../../hooks/chat/useChatList';
import ChatAvatar from '../../components/chat/ChatAvatar';
import ChatSubPageFrame from '../../components/chat/ChatSubPageFrame';
import { chatColors, chatType } from '../../components/chat/chatDesign';
import GlassSurface from '../../components/ui/GlassSurface';
import SemanticIcon from '../../components/ui/SemanticIcon';
import { SkeletonCrossfade } from '../../components/ui/Skeleton';
import { ConversationListSkeleton } from '../../components/ui/SkeletonPresets';
import { useSharedTypography } from '../../components/ui/sharedTypography';

/**
 * 联系人页（Figma `257:593`）：
 * 顶部 Liquid Glass 返回 + 右上「+」添加好友，大标题「联系人」，好友申请 + 我的好友列表。
 * 保留安全审计 #6 / #7 归属校验，只能处理发给当前登录用户的好友请求。
 */
export default function ChatContactsScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? chatColors.dark : chatColors.light;
  const font = useSharedTypography();
  const { user } = useAuth()!;
  const { friends, requests, loading, refresh, getDisplayName } = useChatList(user);

  const handleAcceptRequest = useCallback(
    async (request: FriendRequestWithProfile) => {
      if (!user || !request || request.receiver_id !== user.id) return;
      if (!request.sender_id || request.sender_id === user.id) return;

      try {
        haptic.success();
        await supabase!
          .from('friend_requests')
          .update({ status: 'accepted' })
          .eq('id', request.id!)
          .eq('receiver_id', user.id);
        await supabase!
          .from('friends')
          .insert({ user_id: user.id, friend_id: request.sender_id })
          .select('id');
        refresh();
      } catch {
        Alert.alert('操作失败', '同意好友请求失败，请稍后重试。');
      }
    },
    [user, refresh],
  );

  const handleRejectRequest = useCallback(
    async (request: FriendRequestWithProfile) => {
      if (!user || !request || request.receiver_id !== user.id) return;

      haptic.light();
      await supabase!
        .from('friend_requests')
        .delete()
        .eq('id', request.id!)
        .eq('receiver_id', user.id);
      refresh();
    },
    [user, refresh],
  );

  const openContactProfile = (item: FriendProfile) => {
    haptic.light();
    const rel: (FriendProfile & Pick<FriendRelation, 'remark'>) | undefined = friends.find(
      (f) => f.id === item.id,
    );
    router.push({
      pathname: '/contact_profile',
      params: {
        id: item.id,
        sync_id: item.sync_id,
        nickname: item.nickname,
        username: item.username,
        remark: rel?.remark || '',
      },
    });
  };

  return (
    <ChatSubPageFrame
      dark={isDark}
      title="联系人"
      rightSlot={
        <Pressable
          onPress={() => {
            haptic.light();
            router.push('/chat/search');
          }}
          accessibilityRole="button"
          accessibilityLabel="添加好友"
          style={({ pressed }) => [pressed && styles.pressed]}
        >
          <GlassSurface dark={isDark} radius={22} style={styles.addBtn}>
            <SemanticIcon name="add" size={22} color={palette.primaryText} />
          </GlassSurface>
        </Pressable>
      }
    >
      <SkeletonCrossfade
        loading={loading}
        delayMs={90}
        fadeMs={180}
        skeleton={
          <ConversationListSkeleton
            count={6}
            avatarSize={46}
            showTime={false}
            dividerColor={palette.divider}
            horizontalPadding={20}
            dark={isDark}
          />
        }
      >
        <View style={styles.body}>
          {requests.length > 0 && (
            <View style={styles.section}>
              <Text style={[chatType.sectionTitle, font('700'), styles.sectionTitle, { color: palette.primaryText }]}>
                好友申请
              </Text>
              <View style={styles.requestList}>
                {requests.map((req) => {
                  const displayName =
                    req.sender_profile?.nickname || req.sender_profile?.username || '未知用户';
                  return (
                    <View
                      key={req.id}
                      style={[styles.requestRow, { borderBottomColor: palette.divider }]}
                    >
                      <ChatAvatar
                        seed={req.sender_id || req.id || displayName}
                        name={displayName}
                        avatarUrl={
                          (req.sender_profile as { avatar_url?: string | null } | undefined)
                            ?.avatar_url ?? null
                        }
                        size={48}
                        radius={14}
                        dark={isDark}
                      />
                      <View style={styles.requestTextCol}>
                        <Text
                          numberOfLines={1}
                          style={[chatType.rowTitle, font('500'), { color: palette.primaryText }]}
                        >
                          {displayName}
                        </Text>
                        <Text
                          numberOfLines={1}
                          style={[chatType.rowSubtitle, font('400'), { color: palette.secondaryText }]}
                        >
                          请求添加你为好友
                        </Text>
                      </View>
                      <View style={styles.requestActions}>
                        <Pressable
                          style={({ pressed }) => [
                            styles.acceptBtn,
                            { backgroundColor: palette.bubbleOutBg },
                            pressed && styles.pressed,
                          ]}
                          onPress={() => handleAcceptRequest(req)}
                          accessibilityRole="button"
                          accessibilityLabel={`接受 ${displayName}`}
                        >
                          <Text style={[styles.acceptText, font('600')]}>接受</Text>
                        </Pressable>
                        <Pressable
                          style={({ pressed }) => [styles.rejectBtn, pressed && styles.pressed]}
                          onPress={() => handleRejectRequest(req)}
                          accessibilityRole="button"
                          accessibilityLabel={`拒绝 ${displayName}`}
                        >
                          <Text style={[styles.rejectText, font('500'), { color: palette.primaryText }]}>
                            拒绝
                          </Text>
                        </Pressable>
                      </View>
                    </View>
                  );
                })}
              </View>
            </View>
          )}

          <View style={styles.section}>
            <Text style={[chatType.sectionTitle, font('700'), styles.sectionTitle, { color: palette.primaryText }]}>
              我的好友
            </Text>

            {friends.length === 0 ? (
              <View style={[styles.emptyCard, { backgroundColor: palette.cardBg }]}>
                <Text style={[chatType.rowSubtitle, font('400'), { color: palette.secondaryText }]}>
                  暂无好友，点击右上角「+」通过 Sync ID 添加好友
                </Text>
              </View>
            ) : (
              <View>
                {friends.map((item, idx) => {
                  if (!item) return null;
                  const displayName = getDisplayName(item) || '好友';
                  return (
                    <Pressable
                      key={item.id}
                      onPress={() => openContactProfile(item)}
                      accessibilityRole="button"
                      accessibilityLabel={`查看 ${displayName} 资料`}
                      style={({ pressed }) => [styles.contactRow, pressed && styles.pressed]}
                    >
                      <View style={styles.avatarWrap}>
                        <ChatAvatar
                          seed={item.id}
                          name={displayName}
                          avatarUrl={(item as { avatar_url?: string | null }).avatar_url ?? null}
                          size={48}
                          radius={14}
                          dark={isDark}
                        />
                      </View>
                      <View
                        style={[
                          styles.contactContent,
                          idx < friends.length - 1 && {
                            borderBottomWidth: StyleSheet.hairlineWidth,
                            borderBottomColor: palette.divider,
                          },
                        ]}
                      >
                        <Text
                          numberOfLines={1}
                          style={[chatType.rowTitle, font('500'), styles.contactName, { color: palette.primaryText }]}
                        >
                          {displayName}
                        </Text>
                        <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            )}
          </View>
        </View>
      </SkeletonCrossfade>
    </ChatSubPageFrame>
  );
}

const styles = StyleSheet.create({
  addBtn: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  center: { paddingTop: 80, alignItems: 'center' },
  body: { gap: 26 },
  section: { gap: 10 },
  sectionTitle: { marginBottom: 4 },
  requestList: { gap: 8 },
  requestRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  requestTextCol: { flex: 1, minWidth: 0, gap: 3 },
  requestActions: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  acceptBtn: {
    height: 34,
    paddingHorizontal: 18,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  acceptText: { color: '#ffffff', fontSize: 14, lineHeight: 18 },
  rejectBtn: {
    height: 34,
    paddingHorizontal: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rejectText: { fontSize: 14, lineHeight: 18 },
  emptyCard: {
    borderRadius: 18,
    paddingVertical: 24,
    paddingHorizontal: 18,
    alignItems: 'center',
  },
  contactRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  avatarWrap: {
    paddingVertical: 10,
    paddingRight: 14,
  },
  contactContent: {
    flex: 1,
    minHeight: 68,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  contactName: { flex: 1, flexShrink: 1 },
  pressed: Platform.OS === 'ios' ? { opacity: 0.68 } : {},
});
