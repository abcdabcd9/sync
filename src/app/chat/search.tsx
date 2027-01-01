import React, { useCallback, useRef, useState } from 'react';
import {
  Platform,
  ActivityIndicator,
  Alert,
  Keyboard,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { useAppTheme } from '../../context/ThemeContext';
import { useAuth } from '../../hooks/useAuth';
import { api } from '../../../convex/_generated/api';
import { convexClient } from '../../services/convex';
import { sendPushNotification } from '../../services/pushService';
import { haptic } from '../../constants/haptics';
import ChatSubPageFrame from '../../components/chat/ChatSubPageFrame';
import { chatColors, chatType } from '../../components/chat/chatDesign';
import GlassSurface from '../../components/ui/GlassSurface';
import SemanticIcon from '../../components/ui/SemanticIcon';
import { useSharedTypography } from '../../components/ui/sharedTypography';

/**
 * 添加好友页（Figma `315:1611`）：
 * 顶部 Liquid Glass 返回圆钮 + 大标题「添加好友」+ Liquid Glass 搜索胶囊。
 * 保留安全审计 #16 手动触发节流（至少 3 字符、在途去重、同词去重）与 #7 sender_id 强制归属校验。
 */
export default function ChatSearchScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? chatColors.dark : chatColors.light;
  const font = useSharedTypography();
  const { user } = useAuth()!;

  const [searchQuery, setSearchQuery] = useState('');
  const [isSearching, setIsSearching] = useState(false);

  const searchInFlightRef = useRef(false);
  const sendInFlightRef = useRef(false);
  const lastQueriedRef = useRef('');

  const handleSearchAdd = useCallback(async () => {
    const keyword = searchQuery.trim();
    if (!keyword) return;

    if (keyword.length < 3) {
      Alert.alert('提示', 'Sync ID 至少 3 个字符，请继续输入。');
      return;
    }

    if (searchInFlightRef.current) return;
    if (keyword === lastQueriedRef.current) return;

    if (!convexClient || !user?.id) {
      Alert.alert('提示', '请先登录后再搜索好友。');
      return;
    }
    if (!convexClient.connectionState().isWebSocketConnected) {
      Alert.alert('当前处于离线状态', '搜索好友需要联网，请恢复网络后重试。');
      return;
    }

    Keyboard.dismiss();
    setIsSearching(true);
    haptic.light();
    searchInFlightRef.current = true;
    lastQueriedRef.current = keyword;

    let targetUser: {
      id: typeof api.friends.sendRequest._args.toUserId;
      syncId: string;
      nickname: string;
      avatarUrl: string | null;
      allowFriendRequest: boolean;
    } | null = null;
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      targetUser = await Promise.race([
        convexClient.query(api.users.searchBySyncId, { keyword }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('SEARCH_TIMEOUT')), 8000);
        }),
      ]);
    } catch (e) {
      if ((e as { message?: unknown } | null)?.message === 'SEARCH_TIMEOUT') {
        timedOut = true;
      }
      targetUser = null;
    } finally {
      if (timer) clearTimeout(timer);
      searchInFlightRef.current = false;
      setIsSearching(false);
    }

    if (timedOut) {
      lastQueriedRef.current = '';
      Alert.alert('搜索超时', '网络响应超时，请稍后重试。');
      return;
    }

    if (!targetUser) {
      lastQueriedRef.current = '';
      Alert.alert('未找到用户', '请确认对方的 Sync ID 是否正确');
      return;
    }

    if (!targetUser.allowFriendRequest) {
      lastQueriedRef.current = '';
      Alert.alert('提示', '对方暂不接受好友申请');
      return;
    }

    const targetName = targetUser.nickname || targetUser.syncId;
    Alert.alert('找到用户', `向 [${targetName}] 发送好友请求？`, [
      {
        text: '取消',
        style: 'cancel',
        onPress: () => {
          lastQueriedRef.current = '';
        },
      },
      {
        text: '发送请求',
        onPress: async () => {
          if (sendInFlightRef.current) return;
          if (!user?.id || !convexClient) return;
          if (!convexClient.connectionState().isWebSocketConnected) {
            lastQueriedRef.current = '';
            Alert.alert('当前处于离线状态', '发送好友请求需要联网，请恢复网络后重试。');
            return;
          }
          sendInFlightRef.current = true;
          haptic.success();
          let sendTimer: ReturnType<typeof setTimeout> | null = null;
          try {
            const res = await Promise.race([
              convexClient.mutation(api.friends.sendRequest, {
                toUserId: targetUser.id,
              }),
              new Promise<never>((_, reject) => {
                sendTimer = setTimeout(() => reject(new Error('SEND_REQ_TIMEOUT')), 8000);
              }),
            ]);
            if ('alreadyFriends' in res && res.alreadyFriends) {
              Alert.alert('提示', '你们已经是好友了');
            } else {
              void sendPushNotification(targetUser.id, '', '请求添加你为好友', {
                type: 'friend_request',
                targetId: user.id,
              });
              Alert.alert('发送成功', '好友请求已发送，等待对方通过。');
              setSearchQuery('');
              lastQueriedRef.current = '';
            }
          } catch (e) {
            lastQueriedRef.current = '';
            const msg = (e as { data?: { message?: string }; message?: string } | null)?.data?.message;
            const rawMsg = String((e as { message?: unknown } | null)?.message ?? '');
            Alert.alert(
              '发送失败',
              rawMsg === 'SEND_REQ_TIMEOUT' ? '网络响应超时，请稍后重试。' : msg || '好友请求发送失败，请稍后重试。',
            );
          } finally {
            if (sendTimer) clearTimeout(sendTimer);
            sendInFlightRef.current = false;
          }
        },
      },
    ]);
  }, [searchQuery, user]);

  const handleSearchChange = (text: string) => {
    setSearchQuery(text);
    if (text.trim() !== lastQueriedRef.current) lastQueriedRef.current = '';
  };

  return (
    <ChatSubPageFrame dark={isDark} title="添加好友">
      <GlassSurface dark={isDark} radius={22} style={styles.searchPill}>
        <SemanticIcon name="search" size={18} color={palette.mutedText} />
        <TextInput
          style={[styles.searchInput, font('400'), { color: palette.primaryText }]}
          placeholder="输入 Sync ID"
          placeholderTextColor={palette.mutedText}
          value={searchQuery}
          onChangeText={handleSearchChange}
          onSubmitEditing={handleSearchAdd}
          returnKeyType="search"
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={24}
          autoFocus
        />
        <View style={styles.spinnerSlot}>
          {isSearching ? <ActivityIndicator size="small" color={palette.secondaryText} /> : null}
        </View>
      </GlassSurface>

      <Text style={[chatType.rowSubtitle, font('400'), styles.hint, { color: palette.secondaryText }]}>
        输入对方的 Sync ID 查找好友（至少 3 个字符）。Sync ID 可在「个人资料」页查看。
      </Text>

      <Pressable
        style={({ pressed }) => [
          styles.submitBtn,
          { backgroundColor: palette.bubbleOutBg },
          isSearching && styles.disabled,
          pressed && styles.pressed,
        ]}
        onPress={handleSearchAdd}
        disabled={isSearching}
        accessibilityRole="button"
        accessibilityLabel="搜索"
      >
        <Text style={[styles.submitText, font('600')]}>
          {isSearching ? '搜索中…' : '搜索'}
        </Text>
      </Pressable>
    </ChatSubPageFrame>
  );
}

const styles = StyleSheet.create({
  searchPill: {
    height: 46,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    gap: 10,
  },
  searchInput: {
    flex: 1,
    fontSize: 16,
    height: '100%',
  },
  spinnerSlot: {
    width: 20,
    height: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  hint: {
    marginTop: 14,
    paddingHorizontal: 4,
    lineHeight: 20,
  },
  submitBtn: {
    marginTop: 22,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  submitText: {
    color: '#ffffff',
    fontSize: 16,
    lineHeight: 21,
  },
  disabled: { opacity: 0.6 },
  pressed: Platform.OS === 'ios' ? { opacity: 0.72 } : {},
});
