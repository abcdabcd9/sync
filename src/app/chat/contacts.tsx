import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { router } from 'expo-router';
import { useMutation, useQuery } from 'convex/react';

import { api } from '../../../convex/_generated/api';
import type { Id } from '../../../convex/_generated/dataModel';
import { convexClient } from '../../services/convex';
import { useAppTheme } from '../../context/ThemeContext';
import { useAuth } from '../../hooks/useAuth';
import { getCachedChatListSync, getCachedFriendsListSync } from '../../hooks/chat/useChatList';
import { useOutboxAllFriendMetaOverlay } from '../../services/offlineOutbox';
import { haptic } from '../../constants/haptics';
import ChatAvatar from '../../components/chat/ChatAvatar';
import ChatSubPageFrame from '../../components/chat/ChatSubPageFrame';
import { chatColors, chatType } from '../../components/chat/chatDesign';
import GlassSurface from '../../components/ui/GlassSurface';
import SemanticIcon from '../../components/ui/SemanticIcon';
import { SkeletonCrossfade } from '../../components/ui/Skeleton';
import { ConversationListSkeleton } from '../../components/ui/SkeletonPresets';
import { useSharedTypography } from '../../components/ui/sharedTypography';

/**
 * 联系人页（Convex 实时响应式订阅）：
 * 顶部 Liquid Glass 返回 + 右上「+」添加好友，大标题「联系人」，好友申请 + 我的好友列表。
 */
export default function ChatContactsScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? chatColors.dark : chatColors.light;
  const font = useSharedTypography();
  const { user, isConvexAuthenticated } = useAuth()!;

  const friendsRaw = useQuery(
    api.friends.listFriends,
    user && isConvexAuthenticated ? {} : 'skip',
  );
  const requestsRaw = useQuery(
    api.friends.listPendingRequests,
    user && isConvexAuthenticated ? {} : 'skip',
  );
  const respondRequest = useMutation(api.friends.respondRequest);
  const pendingMeta = useOutboxAllFriendMetaOverlay(user?.id);

  type CachedFriendRow = {
    id: string;
    syncId: string;
    nickname: string;
    username: string;
    remark: string | null;
    avatarUrl: string | null;
    isStarred: boolean;
  };
  const [cachedFriends, setCachedFriends] = useState<{ ownerId: string; rows: CachedFriendRow[] } | null>(() => {
    const uid = user?.id;
    if (!uid) return null;
    const mem = getCachedFriendsListSync(uid);
    if (!mem) return null;
    return {
      ownerId: uid,
      rows: mem.map((p) => ({
        id: p.id,
        syncId: p.sync_id || '',
        nickname: p.nickname || '',
        username: p.username || '',
        remark: p.remark ?? null,
        avatarUrl: p.avatar_url ?? null,
        isStarred: Boolean(p.is_starred),
      })),
    };
  });

  useEffect(() => {
    const uid = user?.id;
    if (!uid) return undefined;
    let active = true;
    AsyncStorage.getItem(`@friends_list_${uid}`)
      .then((raw) => {
        if (!active) return;
        if (!raw) {
          setCachedFriends({ ownerId: uid, rows: [] });
          return;
        }
        const parsed = JSON.parse(raw) as {
          id: string;
          sync_id?: string;
          nickname?: string;
          username?: string;
          remark?: string | null;
          avatar_url?: string | null;
          is_starred?: boolean;
        }[];
        if (Array.isArray(parsed)) {
          setCachedFriends({
            ownerId: uid,
            rows: parsed.map((p) => ({
              id: p.id,
              syncId: p.sync_id || '',
              nickname: p.nickname || '',
              username: p.username || '',
              remark: p.remark ?? null,
              avatarUrl: p.avatar_url ?? null,
              isStarred: Boolean(p.is_starred),
            })),
          });
        } else {
          setCachedFriends({ ownerId: uid, rows: [] });
        }
      })
      .catch(() => {
        if (active) setCachedFriends({ ownerId: uid, rows: [] });
      });
    return () => {
      active = false;
    };
  }, [user?.id]);

  const activeCachedRows = user?.id && cachedFriends?.ownerId === user.id ? cachedFriends.rows : null;

  // 实时好友列表更新时，保留全部字段写回本地快照（含 bio/cover_url/权限），避免擦除其他页缓存
  useEffect(() => {
    const uid = user?.id;
    if (!uid || !friendsRaw) return;
    AsyncStorage.setItem(
      `@friends_list_${uid}`,
      JSON.stringify(
        friendsRaw.map((f) => ({
          id: String(f.id),
          sync_id: f.syncId,
          nickname: f.nickname,
          username: f.username,
          bio: f.bio ?? null,
          remark: f.remark ?? null,
          avatar_url: f.avatarUrl ?? null,
          cover_url: f.coverUrl ?? null,
          is_starred: Boolean(f.isStarred),
          isMuted: Boolean(f.isMuted),
          isBlocked: Boolean(f.isBlocked),
          hideMyMoments: Boolean(f.hideMyMoments),
          hideTheirMoments: Boolean(f.hideTheirMoments),
        })),
      ),
    ).catch(() => {});
  }, [user?.id, friendsRaw]);

  // 本地优先：有磁盘缓存时离线也能 0 骨架屏秒开联系人列表
  const loading = Boolean(user) && friendsRaw === undefined && activeCachedRows === null;
  const friends = useMemo(() => {
    const source: CachedFriendRow[] = friendsRaw
      ? friendsRaw.map((f) => ({
          id: String(f.id),
          syncId: f.syncId,
          nickname: f.nickname,
          username: f.username,
          remark: f.remark,
          avatarUrl: f.avatarUrl,
          isStarred: f.isStarred,
        }))
      : (activeCachedRows ?? []);
    return source
      .map((f) => {
        const ov = pendingMeta[f.id];
        if (!ov) return f;
        return {
          ...f,
          ...(ov.remark !== undefined ? { remark: ov.remark } : {}),
          ...(ov.isStarred !== undefined ? { isStarred: ov.isStarred } : {}),
        };
      })
      .sort((a, b) => Number(Boolean(b.isStarred)) - Number(Boolean(a.isStarred)));
  }, [friendsRaw, activeCachedRows, pendingMeta]);
  const requests = useMemo(() => {
    if (requestsRaw) return requestsRaw;
    const cachedReqs = getCachedChatListSync(user?.id)?.requests ?? [];
    return cachedReqs
      .filter((r) => Boolean(r.id && r.sender_id))
      .map((r) => ({
        id: r.id as Id<'friendRequests'>,
        fromUserId: r.sender_id as Id<'users'>,
        fromNickname: r.sender_profile?.nickname || '好友申请',
        fromSyncId: r.sender_profile?.sync_id || '',
        fromAvatarUrl: r.sender_profile?.avatar_url ?? null,
        message: typeof r.message === 'string' ? r.message : null,
        createdAt: typeof r.createdAt === 'number' ? r.createdAt : 0,
      }));
  }, [requestsRaw, user?.id]);
  const busyReqIdsRef = useRef<Set<string>>(new Set());

  const handleAcceptRequest = useCallback(
    async (requestId: Id<'friendRequests'>) => {
      if (!user) return;
      const key = String(requestId);
      if (busyReqIdsRef.current.has(key)) return;
      if (!convexClient?.connectionState().isWebSocketConnected) {
        Alert.alert('当前处于离线状态', '处理好友请求需要联网，请恢复网络后重试。');
        return;
      }
      busyReqIdsRef.current.add(key);
      let timer: ReturnType<typeof setTimeout> | null = null;
      try {
        haptic.success();
        await Promise.race([
          respondRequest({ requestId, accept: true }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('ACCEPT_REQ_TIMEOUT')), 8000);
          }),
        ]);
      } catch {
        Alert.alert('操作失败', '同意好友请求失败，请检查网络后重试。');
      } finally {
        if (timer) clearTimeout(timer);
        busyReqIdsRef.current.delete(key);
      }
    },
    [user, respondRequest],
  );

  const handleRejectRequest = useCallback(
    async (requestId: Id<'friendRequests'>) => {
      if (!user) return;
      const key = String(requestId);
      if (busyReqIdsRef.current.has(key)) return;
      if (!convexClient?.connectionState().isWebSocketConnected) {
        Alert.alert('当前处于离线状态', '处理好友请求需要联网，请恢复网络后重试。');
        return;
      }
      busyReqIdsRef.current.add(key);
      let timer: ReturnType<typeof setTimeout> | null = null;
      try {
        haptic.light();
        await Promise.race([
          respondRequest({ requestId, accept: false }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('REJECT_REQ_TIMEOUT')), 8000);
          }),
        ]);
      } catch {
        Alert.alert('操作失败', '拒绝好友请求失败，请检查网络后重试。');
      } finally {
        if (timer) clearTimeout(timer);
        busyReqIdsRef.current.delete(key);
      }
    },
    [user, respondRequest],
  );

  const openContactProfile = (item: (typeof friends)[number]) => {
    haptic.light();
    router.push({
      pathname: '/contact_profile',
      params: {
        id: item.id,
        sync_id: item.syncId,
        nickname: item.nickname,
        username: item.username,
        remark: item.remark || '',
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
                  const displayName = req.fromNickname || req.fromSyncId || '未知用户';
                  return (
                    <View
                      key={req.id}
                      style={[styles.requestRow, { borderBottomColor: palette.divider }]}
                    >
                      <ChatAvatar
                        seed={req.fromUserId || req.id || displayName}
                        name={displayName}
                        avatarUrl={req.fromAvatarUrl ?? null}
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
                          {req.message || '请求添加你为好友'}
                        </Text>
                      </View>
                      <View style={styles.requestActions}>
                        <Pressable
                          style={({ pressed }) => [
                            styles.acceptBtn,
                            { backgroundColor: palette.bubbleOutBg },
                            pressed && styles.pressed,
                          ]}
                          onPress={() => handleAcceptRequest(req.id)}
                          accessibilityRole="button"
                          accessibilityLabel={`接受 ${displayName}`}
                        >
                          <Text style={[styles.acceptText, font('600')]}>接受</Text>
                        </Pressable>
                        <Pressable
                          style={({ pressed }) => [styles.rejectBtn, pressed && styles.pressed]}
                          onPress={() => handleRejectRequest(req.id)}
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
                  const displayName = item.remark || item.nickname || item.username || '好友';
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
                          avatarUrl={item.avatarUrl ?? null}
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
