import type { GestureResponderEvent } from 'react-native';
import type { FriendProfile } from '../../hooks/chat/useChatList';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';

import { useAppTheme } from '../../context/ThemeContext';
import { useAuth } from '../../hooks/useAuth';
import { useAppSettings } from '../../hooks/useAppSettings';
import { haptic } from '../../constants/haptics';
import {
  deleteAgoraConversation,
  markAgoraConversationRead,
} from '../../services/agoraChat';
import { useChatList } from '../../hooks/chat/useChatList';
import { useOwnerKey } from '../../hooks/useOwnerKey';
import { useChatPrefs } from '../../hooks/chat/useChatPrefs';
import { clearChatMessagesMemory } from '../../hooks/chat/useChatMessages';
import { clearChatDraft } from '../../components/ChatInputBar';
import { clearVoiceTranscriptsForConversation } from '../../services/voiceTranscribe';
import ConversationRow from '../../components/chat/ConversationRow';
import ChatRoomInner from '../../components/ChatRoomInner';
import GlassSurface from '../../components/ui/GlassSurface';
import SemanticIcon from '../../components/ui/SemanticIcon';
import { SkeletonCrossfade } from '../../components/ui/Skeleton';
import { ConversationListSkeleton } from '../../components/ui/SkeletonPresets';
import { getDeviceLayout } from '../../components/ui/adaptiveLayout';
import { useSharedTypography } from '../../components/ui/sharedTypography';
import { chatColors, chatType, getChatLayoutGeometry } from '../../components/chat/chatDesign';

/**
 * 聊天主页面（Figma `257:505` / `257:546` / `328:6421` / `343:4233`）：
 * - 手机：全屏大标题 `聊天` + 右上 Liquid Glass `+` 按钮 + 底部 Liquid Glass 导航栏；
 * - 平板：顶部居中 Liquid Glass 导航栏 + 左侧会话栏 + 右侧嵌入式单聊双栏。
 * 完整保留 useChatList / useChatPrefs / ownerKey 遮罩 / 单边软删 / 隐藏基线恢复逻辑。
 */
export default function ChatMainScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? chatColors.dark : chatColors.light;
  const font = useSharedTypography();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { user, isAuthLoading } = useAuth()!;

  const { width: winWidth, height: winHeight } = useWindowDimensions();
  const layout = getDeviceLayout(winWidth, winHeight);
  const geo = getChatLayoutGeometry(layout, winWidth);
  const isTabletSplit = geo.split;

  const {
    conversations,
    requests,
    unreadCounts,
    friendsMap,
    latestMessages,
    lastMsgTimes,
    loading,
    refresh,
    getDisplayName,
    ownerKey: listOwnerKey,
  } = useChatList(user);

  const { ownerKey: currentOwnerKey } = useOwnerKey();
  const isOwnerMismatch = listOwnerKey !== currentOwnerKey;

  const prefs = useChatPrefs(user);
  const { settings: appSettings } = useAppSettings();
  const showMessagePreview = appSettings.messagePreview !== false;
  const pendingRequestCount = requests.length;

  const [selectedChatState, setSelectedChatState] = useState<{
    ownerKey: string;
    id: string;
    name: string | null | undefined;
  } | null>(null);
  const selectedChat =
    selectedChatState && selectedChatState.ownerKey === currentOwnerKey ? selectedChatState : null;
  const [menuConfig, setMenuConfig] = useState<{
    visible: boolean;
    top: number;
    left: number;
    chat: FriendProfile | null;
  }>({ visible: false, top: 0, left: 0, chat: null });
  const [plusMenuVisible, setPlusMenuVisible] = useState(false);

  const hiddenBaselineRef = useRef<Record<string, number>>({});
  const hiddenBaselineOwnerRef = useRef<string>(currentOwnerKey);
  const markHiddenBaseline = useCallback(
    (id: string) => {
      hiddenBaselineRef.current[id] = lastMsgTimes[id] || 0;
    },
    [lastMsgTimes],
  );

  useEffect(() => {
    if (hiddenBaselineOwnerRef.current !== currentOwnerKey) {
      hiddenBaselineOwnerRef.current = currentOwnerKey;
      hiddenBaselineRef.current = {};
    }
    // 必须等列表与偏好均加载完且身份一致后才登记基线，防止冷启动瞬间把基线写成 0 导致隐藏会话自动复活
    if (loading || isOwnerMismatch || !prefs.loaded || prefs.hidden.length === 0) return;
    prefs.hidden.forEach((id) => {
      const baseline = hiddenBaselineRef.current[id];
      const current = lastMsgTimes[id] || 0;
      if (baseline === undefined) {
        hiddenBaselineRef.current[id] = current;
        return;
      }
      if (current > baseline) {
        delete hiddenBaselineRef.current[id];
        prefs.unhide(id);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastMsgTimes, loading, isOwnerMismatch, currentOwnerKey, prefs.loaded, prefs.hidden]);

  const openChatRoom = (item: FriendProfile) => {
    haptic.light();
    const displayName = getDisplayName(item);
    if (isTabletSplit) {
      setSelectedChatState({ ownerKey: currentOwnerKey, id: item.id, name: displayName });
    } else {
      router.push({
        pathname: '/chat_room',
        params: { targetId: item.id, targetName: displayName },
      });
    }
  };

  const handleMarkRead = async (chat: FriendProfile | null) => {
    if (!chat || !user) return;
    haptic.success();
    await markAgoraConversationRead(chat.id, user.id);
    void refresh();
  };

  const handleTogglePin = (chat: FriendProfile | null) => {
    if (!chat) return;
    haptic.medium();
    prefs.togglePin(chat.id);
  };

  const handleHideChat = (chat: FriendProfile | null) => {
    if (!chat) return;
    haptic.medium();
    markHiddenBaseline(chat.id);
    prefs.hide(chat.id);
  };

  const handleDeleteChat = (chat: FriendProfile | null) => {
    if (!chat) return;
    haptic.warning();
    Alert.alert(
      '删除该聊天',
      `确定要删除与「${getDisplayName(chat)}」的聊天记录吗？\n\n仅从你的设备上删除，对方仍可看到这些消息。好友关系保留，之后可从「联系人」重新发起聊天。`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '删除',
          style: 'destructive',
          onPress: async () => {
            if (!user?.id) return;
            try {
              await deleteAgoraConversation(chat.id, user.id);
              clearChatMessagesMemory(user.id, chat.id);
              clearVoiceTranscriptsForConversation(user.id, chat.id);
              clearChatDraft(user.id, chat.id);

              await AsyncStorage.multiRemove([
                `@chatMessages_${user.id}_${chat.id}`,
                `@deletedMsgIds_${user.id}_${chat.id}`,
              ]);
              markHiddenBaseline(chat.id);
              prefs.hide(chat.id);
              if (isTabletSplit && selectedChat?.id === chat.id) setSelectedChatState(null);

              haptic.success();
              void refresh();
              Alert.alert('已删除', '聊天记录已从你的设备删除，对方不受影响。');
            } catch (e) {
              haptic.error();
              Alert.alert(
                '删除失败',
                (e as { message?: string } | null)?.message || '请稍后重试。',
              );
            }
          },
        },
      ],
    );
  };

  const handleLongPress = (item: FriendProfile, evt: GestureResponderEvent) => {
    haptic.heavy();
    const { pageX, pageY } = evt.nativeEvent;
    const menuW = 164;
    const menuH = 4 * 50 + 3;
    const gap = 8;

    let left = pageX;
    if (left + menuW > winWidth - 12) left = winWidth - menuW - 12;
    if (left < 12) left = 12;

    let top = pageY + gap;
    if (top + menuH > winHeight - 16) top = pageY - menuH - gap;
    if (top < insets.top + 12) top = insets.top + 12;

    setMenuConfig({ visible: true, top, left, chat: item });
  };

  const closeActionMenu = () => setMenuConfig((prev) => ({ ...prev, visible: false }));

  const visibleConversations = useMemo(() => {
    const list = conversations.filter((c) => c && !prefs.hidden.includes(c.id));
    if (prefs.pinned.length === 0) return list;
    const pinned = list.filter((c) => prefs.pinned.includes(c.id));
    const rest = list.filter((c) => !prefs.pinned.includes(c.id));
    return [...pinned, ...rest];
  }, [conversations, prefs.hidden, prefs.pinned]);

  if (!isAuthLoading && !user) {
    return (
      <View style={[styles.container, styles.authGate, { backgroundColor: palette.pageBg }]}>
        <Text style={[styles.authGateText, font('600'), { color: palette.primaryText }]}>
          请先登录体验云端通讯
        </Text>
      </View>
    );
  }

  const topPad = Math.max(insets.top + (geo.tablet ? 64 : 14), geo.topPadding);
  const bottomPad = geo.tablet
    ? Math.max(insets.bottom + 24, 32)
    : Math.max(insets.bottom + 112, 120);

  const plusMenuTop = topPad + 56;
  const plusMenuLeft = isTabletSplit ? Math.max(16, geo.sidebarWidth - 208) : undefined;
  const headerPaddingLeft = Math.max(20, insets.left + 12);
  const headerPaddingRight = Math.max(20, isTabletSplit ? 20 : insets.right + 12);

  const MasterColumn = (
    <View
      style={[
        styles.masterColumn,
        isTabletSplit && {
          width: geo.sidebarWidth,
          flex: 0,
          borderRightWidth: StyleSheet.hairlineWidth,
          borderRightColor: palette.divider,
        },
      ]}
    >
      <View style={styles.flex}>
        <ScrollView
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{ paddingTop: topPad, paddingBottom: bottomPad }}
        >
          <View
            style={[
              styles.header,
              { paddingLeft: headerPaddingLeft, paddingRight: headerPaddingRight + 52 },
            ]}
          >
            <Text style={[chatType.pageTitle, font('700'), { color: palette.primaryText }]}>
              聊天
            </Text>
          </View>
          <SkeletonCrossfade
            loading={loading || isOwnerMismatch}
            delayMs={100}
            fadeMs={180}
            skeleton={
              <ConversationListSkeleton
                count={6}
                avatarSize={52}
                horizontalPadding={headerPaddingLeft}
                dividerColor={palette.divider}
                dark={isDark}
              />
            }
          >
            {visibleConversations.length === 0 ? (
              <View style={styles.emptyBox}>
                <SemanticIcon name="chatBubbles" size={48} color={palette.mutedText} />
                <Text style={[styles.emptyText, font('400'), { color: palette.secondaryText }]}>
                  暂无聊天会话
                </Text>
              </View>
            ) : (
              visibleConversations.map((item, idx) => {
                if (!item) return null;
                const unreadNum = unreadCounts[item.id] || 0;
                const rawPreview = latestMessages[item.id];
                const previewText = showMessagePreview
                  ? rawPreview || '点击进入会话'
                  : unreadNum > 0
                    ? `[${unreadNum}条新消息]`
                    : rawPreview
                      ? '消息预览已关闭'
                      : '点击进入会话';
                return (
                  <ConversationRow
                    key={item.id}
                    item={item}
                    displayName={getDisplayName(item)!}
                    previewText={previewText}
                    lastMsgTime={lastMsgTimes[item.id]}
                    unreadNum={unreadNum}
                    isMuted={
                      typeof friendsMap[item.id]?.is_muted === 'boolean'
                        ? Boolean(friendsMap[item.id]?.is_muted)
                        : prefs.isMuted(item.id)
                    }
                    isPinned={prefs.isPinned(item.id)}
                    isSelected={isTabletSplit && selectedChat?.id === item.id}
                    showDivider={idx < visibleConversations.length - 1}
                    onPress={() => openChatRoom(item)}
                    onLongPress={(e) => handleLongPress(item, e)}
                  />
                );
              })
            )}
          </SkeletonCrossfade>
        </ScrollView>
      </View>

      {/* 右上悬浮 Liquid Glass「+」圆钮：上滑会话列表时内容自然穿透到玻璃按钮后方 */}
      <View
        pointerEvents="box-none"
        style={[styles.floatingPlusWrap, { top: topPad, right: headerPaddingRight }]}
      >
        <Pressable
          onPress={() => {
            haptic.light();
            setPlusMenuVisible(true);
          }}
          accessibilityRole="button"
          accessibilityLabel="更多操作"
          accessibilityHint="打开联系人或添加好友菜单"
          style={({ pressed }) => [pressed && styles.pressed]}
        >
          <GlassSurface dark={isDark} radius={22} style={styles.plusBtn}>
            <SemanticIcon name="add" size={22} color={palette.primaryText} />
            {pendingRequestCount > 0 ? <View style={styles.plusBadgeDot} /> : null}
          </GlassSurface>
        </Pressable>
      </View>
    </View>
  );

  return (
    <View style={[styles.container, { backgroundColor: palette.pageBg }]}>

      {isTabletSplit ? (
        <View style={styles.tabletRow}>
          {MasterColumn}
          <View style={[styles.flex, { backgroundColor: palette.pageBg }]}>
            {selectedChat ? (
              <View style={styles.flex}>
                <ChatRoomInner
                  key={selectedChat.id}
                  targetId={selectedChat.id}
                  targetName={
                    (() => {
                      const live = conversations.find((c) => c.id === selectedChat.id);
                      return live ? getDisplayName(live) : selectedChat.name;
                    })()
                  }
                  isTabletMode
                />
              </View>
            ) : (
              <View style={styles.tabletEmpty}>
                <Text style={[styles.tabletHint, font('400'), { color: palette.secondaryText }]}>
                  选择一段聊天
                </Text>
              </View>
            )}
          </View>
        </View>
      ) : (
        MasterColumn
      )}

      {/* 会话长按菜单（Liquid Glass） */}
      <Modal
        visible={menuConfig.visible}
        transparent
        statusBarTranslucent
        navigationBarTranslucent
        supportedOrientations={['portrait', 'landscape', 'landscape-left', 'landscape-right']}
        animationType="fade"
        onRequestClose={closeActionMenu}
      >
        <Pressable style={styles.modalBackdrop} onPress={closeActionMenu}>
          <View style={[styles.menuAnchor, { top: menuConfig.top, left: menuConfig.left }]}>
            <GlassSurface dark={isDark} radius={18} style={styles.contextMenu}>
              <Pressable
                style={({ pressed }) => [
                  styles.menuRow,
                  { borderBottomColor: palette.divider },
                  pressed && styles.pressed,
                ]}
                onPress={() => {
                  const chat = menuConfig.chat;
                  closeActionMenu();
                  if (chat) handleMarkRead(chat);
                }}
                accessibilityRole="button"
                accessibilityLabel="标为已读"
              >
                <Text style={[styles.menuRowText, font('500'), { color: palette.primaryText }]}>
                  标为已读
                </Text>
              </Pressable>

              <Pressable
                style={({ pressed }) => [
                  styles.menuRow,
                  { borderBottomColor: palette.divider },
                  pressed && styles.pressed,
                ]}
                onPress={() => {
                  const chat = menuConfig.chat;
                  closeActionMenu();
                  if (chat) handleTogglePin(chat);
                }}
                accessibilityRole="button"
                accessibilityLabel="置顶该聊天"
              >
                <Text style={[styles.menuRowText, font('500'), { color: palette.primaryText }]}>
                  {menuConfig.chat && prefs.isPinned(menuConfig.chat.id) ? '取消置顶' : '置顶该聊天'}
                </Text>
              </Pressable>

              <Pressable
                style={({ pressed }) => [
                  styles.menuRow,
                  { borderBottomColor: palette.divider },
                  pressed && styles.pressed,
                ]}
                onPress={() => {
                  const chat = menuConfig.chat;
                  closeActionMenu();
                  if (chat) handleHideChat(chat);
                }}
                accessibilityRole="button"
                accessibilityLabel="不显示该聊天"
              >
                <Text style={[styles.menuRowText, font('500'), { color: palette.primaryText }]}>
                  不显示该聊天
                </Text>
              </Pressable>

              <Pressable
                style={({ pressed }) => [styles.menuRowLast, pressed && styles.pressed]}
                onPress={() => {
                  const chat = menuConfig.chat;
                  closeActionMenu();
                  if (chat) handleDeleteChat(chat);
                }}
                accessibilityRole="button"
                accessibilityLabel="删除该聊天"
              >
                <Text style={[styles.menuRowText, font('500'), { color: palette.danger }]}>
                  删除该聊天
                </Text>
              </Pressable>
            </GlassSurface>
          </View>
        </Pressable>
      </Modal>

      {/* 右上角「+」Liquid Glass 弹出菜单（Figma `257:546`：联系人 › / 添加好友 ›） */}
      <Modal
        visible={plusMenuVisible}
        transparent
        statusBarTranslucent
        navigationBarTranslucent
        supportedOrientations={['portrait', 'landscape', 'landscape-left', 'landscape-right']}
        animationType="none"
        onRequestClose={() => setPlusMenuVisible(false)}
      >
        <Pressable style={styles.modalBackdrop} onPress={() => setPlusMenuVisible(false)}>
          <View
            style={[
              styles.plusMenuAnchor,
              {
                top: plusMenuTop,
                ...(plusMenuLeft !== undefined
                  ? { left: plusMenuLeft }
                  : { right: Math.max(20, insets.right + 12) }),
              },
            ]}
          >
            <GlassSurface dark={isDark} radius={20} style={styles.plusMenuCard}>
              <Pressable
                style={({ pressed }) => [
                  styles.plusRow,
                  { borderBottomColor: palette.divider },
                  pressed && styles.pressed,
                ]}
                onPress={() => {
                  haptic.light();
                  router.push('/chat/contacts');
                  setPlusMenuVisible(false);
                }}
                accessibilityRole="button"
                accessibilityLabel="联系人"
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Text style={[styles.plusRowText, font('500'), { color: palette.primaryText }]}>
                    联系人
                  </Text>
                  {pendingRequestCount > 0 ? (
                    <View style={styles.requestCountPill}>
                      <Text style={styles.requestCountText}>
                        {pendingRequestCount > 99 ? '99+' : pendingRequestCount}
                      </Text>
                    </View>
                  ) : null}
                </View>
                <SemanticIcon name="chevronRight" size={12} color={palette.mutedText} />
              </Pressable>

              <Pressable
                style={({ pressed }) => [styles.plusRowLast, pressed && styles.pressed]}
                onPress={() => {
                  haptic.light();
                  router.push('/chat/search');
                  setPlusMenuVisible(false);
                }}
                accessibilityRole="button"
                accessibilityLabel="添加好友"
              >
                <Text style={[styles.plusRowText, font('500'), { color: palette.primaryText }]}>
                  添加好友
                </Text>
                <SemanticIcon name="chevronRight" size={12} color={palette.mutedText} />
              </Pressable>
            </GlassSurface>
          </View>
        </Pressable>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  flex: { flex: 1 },
  masterColumn: { flex: 1, position: 'relative' },
  floatingPlusWrap: { position: 'absolute', zIndex: 20 },
  tabletRow: { flex: 1, flexDirection: 'row' },
  authGate: { justifyContent: 'center', alignItems: 'center' },
  authGateText: { fontSize: 17, lineHeight: 23 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: 12,
  },
  plusBtn: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  plusBadgeDot: {
    position: 'absolute',
    top: 8,
    right: 8,
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#ff3b30',
  },
  requestCountPill: {
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 5,
    backgroundColor: '#ff3b30',
    alignItems: 'center',
    justifyContent: 'center',
  },
  requestCountText: {
    color: '#ffffff',
    fontSize: 11,
    fontWeight: '700',
  },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  emptyBox: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: 120,
    gap: 12,
  },
  emptyText: { fontSize: 15, lineHeight: 20 },
  tabletEmpty: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabletHint: { fontSize: 17, lineHeight: 23 },
  modalBackdrop: { flex: 1, backgroundColor: 'transparent' },
  menuAnchor: { position: 'absolute', width: 164 },
  contextMenu: {
    paddingHorizontal: 16,
    paddingVertical: 2,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.16,
    shadowRadius: 24,
    elevation: 10,
  },
  menuRow: {
    height: 48,
    justifyContent: 'center',
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  menuRowLast: {
    height: 48,
    justifyContent: 'center',
  },
  menuRowText: { fontSize: 15, lineHeight: 20 },
  plusMenuAnchor: { position: 'absolute', width: 196 },
  plusMenuCard: {
    paddingHorizontal: 18,
    paddingVertical: 2,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.16,
    shadowRadius: 24,
    elevation: 10,
  },
  plusRow: {
    height: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  plusRowLast: {
    height: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  plusRowText: { fontSize: 16, lineHeight: 21 },
  pressed: Platform.OS === 'ios' ? { opacity: 0.68 } : {},
});
