import React from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import GlassSurface from '../ui/GlassSurface';
import InviteFriendRow from '../ui/InviteFriendRow';
import SemanticIcon from '../ui/SemanticIcon';
import { SkeletonCrossfade } from '../ui/Skeleton';
import { ConversationListSkeleton } from '../ui/SkeletonPresets';
import { glassControlColors, glassControlType, typeStyle } from '../ui/glassControls';
import { useSharedTypography } from '../ui/sharedTypography';

export interface InviteFriendItem {
  id: string;
  name: string;
  initial: string;
  avatarUrl?: string | null;
  subtitle?: string;
}

export interface InviteFriendsContentProps {
  dark: boolean;
  fullscreen?: boolean;
  loading: boolean;
  query: string;
  onQueryChange: (value: string) => void;
  friends: InviteFriendItem[];
  invitedIds: ReadonlySet<string>;
  sendingId: string | null;
  onInvite: (friend: InviteFriendItem) => void;
  onClose: () => void;
}

/**
 * 邀请好友纯展示与交互内容（普通全屏页 `44:586` 与全屏浮层 `105:802` 共用）。
 */
export default function InviteFriendsContent({
  dark,
  fullscreen = false,
  loading,
  query,
  onQueryChange,
  friends,
  invitedIds,
  sendingId,
  onInvite,
  onClose,
}: InviteFriendsContentProps) {
  const palette = dark ? glassControlColors.dark : glassControlColors.light;
  const type = useSharedTypography();
  const pageBg = fullscreen ? 'transparent' : dark ? '#161618' : '#f6f6f8';
  const searchBg = fullscreen ? 'rgba(255,255,255,0.12)' : palette.searchSurface;
  const listBg = fullscreen ? 'rgba(255,255,255,0.08)' : palette.surface;

  return (
    <View style={[styles.root, { backgroundColor: pageBg }]}>
      {fullscreen ? (
        <View style={styles.fullscreenHeader}>
          <Text style={[typeStyle(glassControlType.inviteTitle), type('700'), { color: palette.primaryText }]}>
            邀请好友
          </Text>
          <Pressable
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel="关闭邀请好友"
            style={({ pressed }) => [styles.closeLink, pressed && styles.pressed]}
          >
            <Text style={[styles.closeLabel, type('500'), { color: '#d1d1d6' }]}>关闭</Text>
          </Pressable>
        </View>
      ) : (
        <View style={styles.ordinaryHeader}>
          <Pressable
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel="返回"
            style={({ pressed }) => [pressed && styles.pressed]}
          >
            <GlassSurface dark={dark} radius={22} style={styles.backBtn}>
              <SemanticIcon name="chevronBack" size={20} color={palette.primaryText} />
            </GlassSurface>
          </Pressable>
          <Text style={[typeStyle(glassControlType.inviteTitle), type('700'), { color: palette.primaryText }]}>
            邀请好友
          </Text>
          <View style={styles.backSpacer} />
        </View>
      )}

      <Text
        style={[
          typeStyle(glassControlType.inviteSubtitle),
          type('400'),
          styles.subtitle,
          { color: fullscreen ? '#c7c7cc' : palette.tertiaryText },
        ]}
      >
        邀请好友一起观看当前影片
      </Text>

      <View style={[styles.searchBox, { backgroundColor: searchBg }]}>
        <TextInput
          value={query}
          onChangeText={onQueryChange}
          placeholder="搜索好友"
          placeholderTextColor={fullscreen ? '#aeaeb2' : palette.secondaryText}
          accessibilityLabel="搜索好友"
          style={[
            typeStyle(glassControlType.searchPlaceholder),
            type('400'),
            styles.searchInput,
            { color: palette.primaryText },
          ]}
        />
      </View>

      <Text
        style={[
          typeStyle(glassControlType.friendSectionTitle),
          type('700'),
          styles.sectionTitle,
          { color: palette.primaryText },
        ]}
      >
        我的好友
      </Text>

      <SkeletonCrossfade
        loading={loading}
        delayMs={90}
        fadeMs={180}
        style={styles.listScroll}
        skeleton={
          <ConversationListSkeleton
            count={fullscreen ? 3 : 4}
            avatarSize={fullscreen ? 36 : 42}
            showTime={false}
            cardBg={listBg}
            dividerColor={dark ? 'rgba(255,255,255,0.08)' : 'rgba(23,23,26,0.06)'}
            horizontalPadding={14}
            dark={dark}
          />
        }
      >
      {friends.length === 0 ? (
        <View style={[styles.emptyCard, { backgroundColor: listBg }]}>
          <Text style={[styles.emptyText, type('400'), { color: palette.secondaryText }]}>
            {query.trim() ? '未找到匹配的好友' : '你还没有添加好友'}
          </Text>
        </View>
      ) : (
        <ScrollView
          showsVerticalScrollIndicator={false}
          style={styles.listScroll}
          contentContainerStyle={styles.listScrollContent}
        >
          <View style={[styles.listCard, { backgroundColor: listBg }]}>
            {friends.map((friend, index) => (
              <InviteFriendRow
                key={friend.id}
                entityId={friend.id}
                friend={friend.name}
                initial={friend.initial}
                avatarUrl={friend.avatarUrl}
                subtitle={friend.subtitle ?? 'Sync 好友'}
                compact={fullscreen}
                dark={dark}
                invited={invitedIds.has(friend.id)}
                disabled={sendingId === friend.id}
                actionLabel={sendingId === friend.id ? '发送中' : '邀请'}
                showDivider={index < friends.length - 1}
                onInvite={() => onInvite(friend)}
              />
            ))}
          </View>
        </ScrollView>
      )}
      </SkeletonCrossfade>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 16,
  },
  ordinaryHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    height: 44,
    marginBottom: 16,
  },
  backBtn: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  backSpacer: {
    width: 44,
    height: 44,
  },
  fullscreenHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  closeLink: {
    paddingVertical: 4,
    paddingHorizontal: 6,
  },
  closeLabel: {
    fontSize: 15,
    lineHeight: 20,
  },
  subtitle: {
    marginBottom: 14,
  },
  searchBox: {
    height: 42,
    borderRadius: 12,
    paddingHorizontal: 14,
    justifyContent: 'center',
    marginBottom: 20,
  },
  searchInput: {
    flex: 1,
    paddingVertical: 0,
  },
  sectionTitle: {
    marginBottom: 12,
  },
  listScroll: {
    flex: 1,
  },
  listScrollContent: {
    paddingBottom: 12,
  },
  listCard: {
    borderRadius: 18,
    overflow: 'hidden',
  },
  centerState: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 32,
  },
  emptyCard: {
    borderRadius: 18,
    paddingVertical: 28,
    paddingHorizontal: 16,
    alignItems: 'center',
  },
  emptyText: {
    fontSize: 14,
    lineHeight: 19,
  },
  pressed: Platform.OS === 'ios' ? { opacity: 0.65 } : {},
});
