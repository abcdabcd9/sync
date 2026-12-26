import type { ContactProfileParams } from '../types/navigation';
import React, { useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';

import { useAppTheme } from '../context/ThemeContext';
import { useHealthData } from '../hooks/useHealthData';
import { haptic } from '../constants/haptics';
import ChatAvatar from '../components/chat/ChatAvatar';
import ChatSubPageFrame from '../components/chat/ChatSubPageFrame';
import ChatCallOverlay, { type CallKind } from '../components/chat/ChatCallOverlay';
import { chatColors, chatType } from '../components/chat/chatDesign';
import GlassSurface from '../components/ui/GlassSurface';
import SemanticIcon from '../components/ui/SemanticIcon';
import { useSharedTypography } from '../components/ui/sharedTypography';

/**
 * 联系人详情页（Figma `308:1339` / `338:3023`）：
 * 居中 96×96 方圆头像 + 26/700 姓名 + 两条 Liquid Glass 主操作胶囊（「发送消息」「语音 / 视频通话」）
 * + 分组圆角卡片（聊天设置、好友动态、搭子关系、朋友设置）。
 */
export default function ContactProfileScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? chatColors.dark : chatColors.light;
  const font = useSharedTypography();
  const router = useRouter();
  const health = useHealthData();

  const { id, nickname, sync_id, username, remark } =
    useLocalSearchParams<Partial<ContactProfileParams>>();

  const displayName = remark || nickname || username || '未知用户';
  const displayId = sync_id || username || '';
  const isBoundPartner = Boolean(id && health?.partnerId === id);

  const handleOpenFriendSettings = () => {
    if (!id) return;
    haptic.light();
    router.push({
      pathname: '/chat/friend_settings',
      params: {
        id,
        nickname: nickname || '',
        username: username || '',
        sync_id: sync_id || '',
        remark: remark || '',
      },
    });
  };

  const handleOpenChatSettings = () => {
    if (!id) return;
    haptic.light();
    router.push({
      pathname: '/chat/chat_settings',
      params: { targetId: id, targetName: displayName },
    });
  };

  const handleSendMessage = () => {
    if (!id) return;
    haptic.medium();
    router.push({ pathname: '/chat_room', params: { targetId: id, targetName: displayName } });
  };

  const [callPickerVisible, setCallPickerVisible] = useState(false);
  const [callState, setCallState] = useState<{ visible: boolean; kind: CallKind }>({
    visible: false,
    kind: 'audio',
  });

  const handleCall = () => {
    haptic.light();
    setCallPickerVisible(true);
  };

  const launchCall = (kind: CallKind) => {
    setCallPickerVisible(false);
    setCallState({ visible: true, kind });
  };

  const handleOpenMoments = () => {
    if (!id) return;
    haptic.light();
    router.push({ pathname: '/chat/moments', params: { id, nickname: displayName } });
  };

  const handleOpenPartner = () => {
    haptic.light();
    router.push('/bind_partner');
  };

  return (
    <ChatSubPageFrame
      dark={isDark}
      rightSlot={
        <Pressable
          onPress={handleOpenFriendSettings}
          accessibilityRole="button"
          accessibilityLabel="朋友设置"
          style={({ pressed }) => [pressed && styles.pressed]}
        >
          <GlassSurface dark={isDark} radius={22} style={styles.circleBtn}>
            <SemanticIcon name="ellipsis" size={20} color={palette.primaryText} />
          </GlassSurface>
        </Pressable>
      }
    >
      <View style={styles.profileHeader}>
        <ChatAvatar
          seed={id || displayName}
          name={displayName}
          size={96}
          radius={24}
          dark={isDark}
        />
        <Text
          numberOfLines={1}
          style={[styles.nameText, font('700'), { color: palette.primaryText }]}
        >
          {displayName}
        </Text>
        {displayId !== '' && (
          <Text style={[chatType.rowSubtitle, font('400'), { color: palette.secondaryText }]}>
            Sync ID {displayId}
          </Text>
        )}
        {remark ? (
          <Text style={[chatType.timestamp, font('400'), { color: palette.mutedText }]}>
            原昵称 {nickname || username}
          </Text>
        ) : null}
      </View>

      <View style={styles.actionStack}>
        <Pressable
          onPress={handleSendMessage}
          accessibilityRole="button"
          accessibilityLabel="发送消息"
          style={({ pressed }) => [pressed && styles.pressed]}
        >
          <GlassSurface dark={isDark} radius={22} style={styles.actionPill}>
            <Text style={[styles.actionPillText, font('500'), { color: palette.accent }]}>
              发送消息
            </Text>
          </GlassSurface>
        </Pressable>

        <Pressable
          onPress={handleCall}
          accessibilityRole="button"
          accessibilityLabel="语音或视频通话"
          style={({ pressed }) => [pressed && styles.pressed]}
        >
          <GlassSurface dark={isDark} radius={22} style={styles.actionPill}>
            <Text style={[styles.actionPillText, font('500'), { color: palette.accent }]}>
              语音 / 视频通话
            </Text>
          </GlassSurface>
        </Pressable>
      </View>

      <View style={[styles.card, { backgroundColor: palette.cardBg }]}>
        <Pressable
          onPress={handleOpenChatSettings}
          accessibilityRole="button"
          accessibilityLabel="聊天设置"
          style={({ pressed }) => [
            styles.row,
            { borderBottomColor: palette.rowSeparator },
            pressed && styles.pressed,
          ]}
        >
          <Text style={[chatType.rowTitle, font('400'), { color: palette.primaryText }]}>聊天设置</Text>
          <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
        </Pressable>

        <Pressable
          onPress={handleOpenPartner}
          accessibilityRole="button"
          accessibilityLabel="搭子关系"
          style={({ pressed }) => [
            styles.row,
            { borderBottomColor: palette.rowSeparator },
            pressed && styles.pressed,
          ]}
        >
          <Text style={[chatType.rowTitle, font('400'), { color: palette.primaryText }]}>搭子关系</Text>
          <View style={styles.trailing}>
            <Text style={[chatType.rowSubtitle, font('400'), { color: palette.secondaryText }]}>
              {isBoundPartner ? '已绑定' : '未绑定'}
            </Text>
            <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
          </View>
        </Pressable>

        <Pressable
          onPress={handleOpenMoments}
          accessibilityRole="button"
          accessibilityLabel="好友动态"
          style={({ pressed }) => [
            styles.row,
            { borderBottomColor: palette.rowSeparator },
            pressed && styles.pressed,
          ]}
        >
          <Text style={[chatType.rowTitle, font('400'), { color: palette.primaryText }]}>好友动态</Text>
          <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
        </Pressable>

        <Pressable
          onPress={handleOpenFriendSettings}
          accessibilityRole="button"
          accessibilityLabel="朋友设置与删除好友"
          style={({ pressed }) => [styles.rowLast, pressed && styles.pressed]}
        >
          <Text style={[chatType.rowTitle, font('400'), { color: palette.primaryText }]}>朋友设置</Text>
          <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
        </Pressable>
      </View>
      <Modal
        visible={callPickerVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setCallPickerVisible(false)}
      >
        <Pressable style={styles.sheetBackdrop} onPress={() => setCallPickerVisible(false)}>
          <GlassSurface dark={isDark} radius={24} style={styles.sheetCard}>
            <Pressable
              onPress={() => launchCall('audio')}
              style={({ pressed }) => [
                styles.sheetRow,
                { borderBottomWidth: 1, borderBottomColor: palette.divider },
                pressed && styles.pressed,
              ]}
            >
              <Text style={[styles.sheetRowText, font('500'), { color: palette.accent }]}>
                语音通话
              </Text>
            </Pressable>
            <Pressable
              onPress={() => launchCall('video')}
              style={({ pressed }) => [
                styles.sheetRow,
                { borderBottomWidth: 1, borderBottomColor: palette.divider },
                pressed && styles.pressed,
              ]}
            >
              <Text style={[styles.sheetRowText, font('500'), { color: palette.accent }]}>
                视频通话
              </Text>
            </Pressable>
            <Pressable
              onPress={() => setCallPickerVisible(false)}
              style={({ pressed }) => [styles.sheetRow, pressed && styles.pressed]}
            >
              <Text style={[styles.sheetRowText, font('500'), { color: palette.secondaryText }]}>
                取消
              </Text>
            </Pressable>
          </GlassSurface>
        </Pressable>
      </Modal>

      <ChatCallOverlay
        visible={callState.visible}
        initialKind={callState.kind}
        peerName={displayName}
        onHangup={() => setCallState((prev) => ({ ...prev, visible: false }))}
      />
    </ChatSubPageFrame>
  );
}

const styles = StyleSheet.create({
  circleBtn: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  profileHeader: {
    alignItems: 'center',
    paddingTop: 18,
    paddingBottom: 24,
    gap: 8,
  },
  nameText: {
    fontSize: 26,
    lineHeight: 33,
    marginTop: 6,
    textAlign: 'center',
  },
  actionStack: {
    gap: 10,
    marginBottom: 24,
  },
  actionPill: {
    height: 46,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionPillText: {
    fontSize: 16,
    lineHeight: 21,
  },
  card: {
    borderRadius: 18,
    paddingHorizontal: 16,
  },
  row: {
    height: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rowLast: {
    height: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  trailing: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  pressed: { opacity: 0.68 },
  sheetBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.35)',
    justifyContent: 'flex-end',
    padding: 16,
    paddingBottom: 32,
  },
  sheetCard: {
    overflow: 'hidden',
    paddingHorizontal: 16,
  },
  sheetRow: {
    height: 54,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetRowText: {
    fontSize: 17,
  },
});
