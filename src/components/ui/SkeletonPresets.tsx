import React from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Skeleton, { SkeletonCircle } from './Skeleton';

interface BasePresetProps {
  dark?: boolean;
  style?: StyleProp<ViewStyle>;
}

/**
 * 1. 会话 / 好友列表骨架（聊天主屏、联系人、绑定搭子、影院邀请好友共用）
 */
export function ConversationListSkeleton({
  count = 6,
  avatarSize = 52,
  showTime = true,
  cardBg,
  dividerColor,
  horizontalPadding = 20,
  dark,
  style,
}: BasePresetProps & {
  count?: number;
  avatarSize?: number;
  showTime?: boolean;
  cardBg?: string;
  dividerColor?: string;
  horizontalPadding?: number;
}) {
  const titleWidths: `${number}%`[] = ['42%', '34%', '52%', '38%', '46%', '32%', '48%'];
  const subWidths: `${number}%`[] = ['72%', '58%', '64%', '50%', '68%', '54%', '62%'];

  return (
    <View
      style={[
        cardBg ? [styles.cardWrap, { backgroundColor: cardBg }] : null,
        style,
      ]}
    >
      {Array.from({ length: count }).map((_, idx) => (
        <View
          key={idx}
          style={[
            styles.convRow,
            { paddingHorizontal: horizontalPadding },
            idx > 0 && dividerColor
              ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: dividerColor }
              : null,
          ]}
        >
          <SkeletonCircle size={avatarSize} dark={dark} />
          <View style={styles.convMeta}>
            <View style={styles.convTopLine}>
              <Skeleton width={titleWidths[idx % titleWidths.length]} height={15} radius={6} dark={dark} />
              {showTime ? <Skeleton width={38} height={11} radius={5} dark={dark} /> : null}
            </View>
            <Skeleton width={subWidths[idx % subWidths.length]} height={12} radius={5} dark={dark} />
          </View>
        </View>
      ))}
    </View>
  );
}

/**
 * 2. 单聊消息流骨架（左右交替文字/语音气泡）
 */
export function ChatMessagesSkeleton({
  topPadding = 16,
  dark,
  style,
}: BasePresetProps & { topPadding?: number }) {
  const bubbles: { me: boolean; width: `${number}%`; height: number; radius: number }[] = [
    { me: false, width: '62%', height: 42, radius: 20 },
    { me: true, width: '48%', height: 38, radius: 20 },
    { me: false, width: '44%', height: 40, radius: 22 },
    { me: true, width: '68%', height: 54, radius: 20 },
    { me: false, width: '52%', height: 38, radius: 20 },
    { me: true, width: '38%', height: 40, radius: 22 },
  ];

  return (
    <View style={[styles.chatFeed, { paddingTop: topPadding }, style]}>
      <Skeleton width={76} height={12} radius={6} dark={dark} style={styles.chatTimePill} />
      {bubbles.map((b, idx) => (
        <View
          key={idx}
          style={[
            styles.chatBubbleRow,
            b.me ? styles.chatBubbleRowMe : styles.chatBubbleRowOther,
          ]}
        >
          <Skeleton width={b.width} height={b.height} radius={b.radius} dark={dark} />
        </View>
      ))}
    </View>
  );
}

/**
 * 3. 影院首页「观看历史」横向 3 卡片骨架（严格对齐 CinemaHomeView historyTile 几何）
 */
export function CinemaHomeHistorySkeleton({
  tileWidth,
  gap,
  cardBg,
  dark,
  style,
}: BasePresetProps & {
  tileWidth: number;
  gap: number;
  cardBg: string;
}) {
  const thumbHeight = Math.round((tileWidth * 9) / 16);
  return (
    <View style={[styles.cinemaRow, { gap }, style]}>
      {[0, 1, 2].map((idx) => (
        <View
          key={idx}
          style={[
            styles.cinemaTile,
            { width: tileWidth, backgroundColor: cardBg },
          ]}
        >
          <Skeleton width="100%" height={thumbHeight} radius={10} dark={dark} />
          <View style={styles.cinemaTileMeta}>
            <Skeleton width="76%" height={13} radius={5} dark={dark} />
            <Skeleton width="52%" height={11} radius={5} dark={dark} />
          </View>
        </View>
      ))}
    </View>
  );
}

/**
 * 4. 完整观看历史列表骨架（带 16:9 封面缩略图 + 剧名 + 集数进度条）
 */
export function WatchHistoryListSkeleton({
  count = 5,
  cardBg,
  dividerColor,
  dark,
  style,
}: BasePresetProps & {
  count?: number;
  cardBg: string;
  dividerColor: string;
}) {
  return (
    <View style={[styles.historyPageWrap, style]}>
      <Skeleton width={56} height={13} radius={6} dark={dark} style={styles.sectionTag} />
      <View style={[styles.cardWrap, { backgroundColor: cardBg }]}>
        {Array.from({ length: count }).map((_, idx) => (
          <View
            key={idx}
            style={[
              styles.historyRow,
              idx > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: dividerColor },
            ]}
          >
            <Skeleton width={88} height={52} radius={10} dark={dark} />
            <View style={styles.historyMeta}>
              <Skeleton width={idx % 2 === 0 ? '68%' : '54%'} height={15} radius={6} dark={dark} />
              <Skeleton width="42%" height={12} radius={5} dark={dark} />
              <Skeleton width="84%" height={4} radius={2} dark={dark} />
            </View>
          </View>
        ))}
      </View>
    </View>
  );
}

/**
 * 5. 影院选集网格骨架（普通选集抽屉 + 全屏选集面板共用）
 */
export function EpisodeGridSkeleton({
  chipWidth,
  chipHeight = 42,
  gap = 10,
  count = 12,
  dark,
  style,
}: BasePresetProps & {
  chipWidth: number;
  chipHeight?: number;
  gap?: number;
  count?: number;
}) {
  return (
    <View style={[styles.episodeGrid, { gap }, style]}>
      {Array.from({ length: count }).map((_, idx) => (
        <Skeleton
          key={idx}
          width={chipWidth}
          height={chipHeight}
          radius={12}
          dark={dark}
        />
      ))}
    </View>
  );
}

/**
 * 6. 个人资料页骨架（大头像 + 昵称 + 分组资料卡片）
 */
export function AccountInfoSkeleton({
  cardBg,
  dividerColor,
  dark,
  style,
}: BasePresetProps & { cardBg: string; dividerColor: string }) {
  return (
    <View style={[styles.accountWrap, style]}>
      <View style={styles.accountHero}>
        <SkeletonCircle size={76} dark={dark} />
        <Skeleton width={116} height={20} radius={8} dark={dark} style={styles.accountNameGap} />
        <Skeleton width={148} height={13} radius={6} dark={dark} />
      </View>
      <SettingsGroupSkeleton
        rows={4}
        cardBg={cardBg}
        dividerColor={dividerColor}
        dark={dark}
      />
    </View>
  );
}

/**
 * 7. 设置分组列表骨架（账号管理、存储空间、通用分组卡片）
 */
export function SettingsGroupSkeleton({
  rows = 3,
  withAvatar = false,
  cardBg,
  dividerColor,
  dark,
  style,
}: BasePresetProps & {
  rows?: number;
  withAvatar?: boolean;
  cardBg?: string;
  dividerColor?: string;
}) {
  return (
    <View
      style={[
        cardBg ? [styles.cardWrap, { backgroundColor: cardBg }] : null,
        style,
      ]}
    >
      {Array.from({ length: rows }).map((_, idx) => (
        <View
          key={idx}
          style={[
            styles.settingsRow,
            idx > 0 && dividerColor
              ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: dividerColor }
              : null,
          ]}
        >
          {withAvatar ? <SkeletonCircle size={40} dark={dark} /> : null}
          <View style={styles.settingsLeft}>
            <Skeleton width={idx % 2 === 0 ? '44%' : '56%'} height={15} radius={6} dark={dark} />
            {withAvatar ? <Skeleton width="62%" height={12} radius={5} dark={dark} /> : null}
          </View>
          <Skeleton width={56} height={14} radius={6} dark={dark} />
        </View>
      ))}
    </View>
  );
}

/**
 * 8. 相册媒体网格骨架（聊天发送图片 / 视频选择器）
 */
export function MediaGridSkeleton({
  columns = 4,
  rows = 4,
  dark,
  style,
}: BasePresetProps & { columns?: number; rows?: number }) {
  const total = columns * rows;
  const basis = `${100 / columns}%` as `${number}%`;
  return (
    <View style={[styles.mediaGrid, style]}>
      {Array.from({ length: total }).map((_, idx) => (
        <View key={idx} style={[styles.mediaCell, { width: basis }]}>
          <Skeleton width="100%" height="100%" radius={4} dark={dark} />
        </View>
      ))}
    </View>
  );
}

/**
 * 9. 好友动态流骨架
 */
export function MomentsFeedSkeleton({
  count = 3,
  dividerColor,
  dark,
  style,
}: BasePresetProps & { count?: number; dividerColor?: string }) {
  return (
    <View style={style}>
      {Array.from({ length: count }).map((_, idx) => (
        <View
          key={idx}
          style={[
            styles.momentCard,
            idx > 0 && dividerColor
              ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: dividerColor }
              : null,
          ]}
        >
          <Skeleton width="88%" height={15} radius={6} dark={dark} />
          <Skeleton width="62%" height={15} radius={6} dark={dark} />
          {idx === 0 ? (
            <View style={styles.momentPhotoRow}>
              <Skeleton width={88} height={88} radius={10} dark={dark} />
              <Skeleton width={88} height={88} radius={10} dark={dark} />
            </View>
          ) : null}
          <Skeleton width={92} height={11} radius={5} dark={dark} />
        </View>
      ))}
    </View>
  );
}

/**
 * 10. 位置卡片骨架（聊天发送位置）
 */
export function LocationCardSkeleton({ dark, style }: BasePresetProps) {
  return (
    <View style={[styles.locationWrap, style]}>
      <SkeletonCircle size={48} dark={dark} />
      <Skeleton width="72%" height={16} radius={7} dark={dark} />
      <Skeleton width="46%" height={12} radius={6} dark={dark} />
    </View>
  );
}

/**
 * 11. 搜索结果骨架（聊天记录搜索）
 */
export function SearchResultsSkeleton({
  count = 4,
  dividerColor,
  dark,
  style,
}: BasePresetProps & { count?: number; dividerColor?: string }) {
  return (
    <View style={style}>
      {Array.from({ length: count }).map((_, idx) => (
        <View
          key={idx}
          style={[
            styles.searchRow,
            idx > 0 && dividerColor
              ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: dividerColor }
              : null,
          ]}
        >
          <Skeleton width={idx % 2 === 0 ? '82%' : '66%'} height={15} radius={6} dark={dark} />
          <Skeleton width={104} height={11} radius={5} dark={dark} />
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  cardWrap: {
    borderRadius: 20,
    overflow: 'hidden',
  },
  convRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 13,
    gap: 12,
  },
  convMeta: {
    flex: 1,
    gap: 8,
  },
  convTopLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  chatFeed: {
    flex: 1,
    paddingHorizontal: 16,
    gap: 14,
  },
  chatTimePill: {
    alignSelf: 'center',
    marginBottom: 4,
  },
  chatBubbleRow: {
    flexDirection: 'row',
    width: '100%',
  },
  chatBubbleRowMe: {
    justifyContent: 'flex-end',
  },
  chatBubbleRowOther: {
    justifyContent: 'flex-start',
  },
  cinemaRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  cinemaTile: {
    borderRadius: 14,
    padding: 8,
    gap: 8,
  },
  cinemaTileMeta: {
    gap: 6,
    paddingHorizontal: 2,
    paddingBottom: 2,
  },
  historyPageWrap: {
    paddingHorizontal: 20,
    paddingTop: 12,
    gap: 10,
  },
  sectionTag: {
    marginLeft: 4,
  },
  historyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 12,
  },
  historyMeta: {
    flex: 1,
    gap: 7,
  },
  episodeGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    paddingTop: 14,
    paddingBottom: 8,
  },
  accountWrap: {
    gap: 18,
  },
  accountHero: {
    alignItems: 'center',
    paddingTop: 18,
    paddingBottom: 8,
    gap: 8,
  },
  accountNameGap: {
    marginTop: 6,
  },
  settingsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 15,
    gap: 12,
  },
  settingsLeft: {
    flex: 1,
    gap: 6,
  },
  mediaGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    padding: 2,
  },
  mediaCell: {
    aspectRatio: 1,
    padding: 2,
  },
  momentCard: {
    paddingHorizontal: 16,
    paddingVertical: 14,
    gap: 9,
  },
  momentPhotoRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 2,
  },
  locationWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 20,
    gap: 12,
  },
  searchRow: {
    paddingHorizontal: 16,
    paddingVertical: 14,
    gap: 8,
  },
});
