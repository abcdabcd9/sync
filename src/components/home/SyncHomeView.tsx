import React, { useEffect, useState } from 'react';
import {
  DeviceEventEmitter,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { Image } from 'expo-image';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import SemanticIcon from '../ui/SemanticIcon';
import SpringGlassPressable from '../ui/SpringGlassPressable';
import { getDeviceLayout } from '../ui/adaptiveLayout';
import { useSharedTypography } from '../ui/sharedTypography';
import { useLocalAvatarUri } from '../../services/avatarDiskCache';
import {
  getSyncHomeGeometry,
  syncHomeColors,
  syncHomeType,
} from './syncHomeDesign';

export interface SyncHomeViewProps {
  dark: boolean;
  subtitle: string;
  selfId?: string | null;
  selfAvatarUrl: string | null;
  selfInitial: string;
  partnerId?: string | null;
  partnerBound: boolean;
  partnerName: string | null;
  partnerAvatarUrl: string | null;
  partnerInitial: string;
  partnerFooterText: string;
  healthSummaryText: string;
  recentActivitySubtitle: string;
  onPressPartner: () => void;
  onPressCinema: () => void;
  onPressChat: () => void;
  onPressHealth: () => void;
  onPressMoments: () => void;
  onPressRecentActivity: () => void;
}

interface QuickEntrySpec {
  id: string;
  title: string;
  description: string;
  actionLabel: string;
  accentColor: string;
  onPress: () => void;
}

/**
 * Sync 主界面（Figma `06 · Sync 主界面`：`247:403` / `251:452` / `252:491` / `252:574` / `252:658` / `252:741`）。
 * 严格遵循 `UI-GLOBAL` 信息分隔规范：留白、对齐、字号与字重分层，无冗余中点/竖线分隔符。
 */
export default function SyncHomeView({
  dark,
  subtitle,
  selfId,
  selfAvatarUrl,
  selfInitial,
  partnerId,
  partnerBound,
  partnerName,
  partnerAvatarUrl,
  partnerInitial,
  partnerFooterText,
  healthSummaryText,
  recentActivitySubtitle,
  onPressPartner,
  onPressCinema,
  onPressChat,
  onPressHealth,
  onPressMoments,
  onPressRecentActivity,
}: SyncHomeViewProps) {
  const palette = dark ? syncHomeColors.dark : syncHomeColors.light;
  const font = useSharedTypography();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const layout = getDeviceLayout(width, height);
  const geo = getSyncHomeGeometry(layout, width);

  const topPad = Math.max(insets.top + (geo.tablet ? 68 : 16), geo.topPadding);
  const bottomPad = geo.tablet
    ? Math.max(insets.bottom + 28, 36)
    : Math.max(insets.bottom + 114, 122);

  const entries: QuickEntrySpec[] = [
    {
      id: 'cinema',
      title: '影院',
      description: '一起观看电影',
      actionLabel: '继续观影',
      accentColor: palette.accentCinema,
      onPress: onPressCinema,
    },
    {
      id: 'chat',
      title: '聊天',
      description: '与搭子分享日常',
      actionLabel: '打开聊天',
      accentColor: palette.accentChat,
      onPress: onPressChat,
    },
    {
      id: 'health',
      title: '健康',
      description: healthSummaryText,
      actionLabel: '查看健康',
      accentColor: palette.accentHealth,
      onPress: onPressHealth,
    },
    {
      id: 'moments',
      title: '动态',
      description: '记录与分享此刻',
      actionLabel: '查看动态',
      accentColor: palette.accentBrowser,
      onPress: onPressMoments,
    },
  ];

  const partnerTitle = partnerBound && partnerName ? partnerName : '我的搭子';
  const partnerSubtitle = partnerBound ? '查看聊天与互动' : '绑定你的专属搭子';
  const { uri: resolvedSelfAvatarUri, markBroken: markSelfAvatarBroken } = useLocalAvatarUri(
    selfId ?? null,
    selfAvatarUrl,
    'avatar',
  );
  const { uri: resolvedPartnerAvatarUri, markBroken: markPartnerAvatarBroken } = useLocalAvatarUri(
    partnerBound ? (partnerId ?? null) : null,
    partnerBound ? partnerAvatarUrl : null,
    'avatar',
  );
  const [failedSelfAvatar, setFailedSelfAvatar] = useState<string | null>(null);
  const [failedPartnerAvatar, setFailedPartnerAvatar] = useState<string | null>(null);

  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('SYNC_NETWORK_RECONNECTED', () => {
      setFailedSelfAvatar(null);
      setFailedPartnerAvatar(null);
    });
    return () => sub.remove();
  }, []);

  const showSelfAvatar = Boolean(resolvedSelfAvatarUri && failedSelfAvatar !== resolvedSelfAvatarUri);
  const showPartnerAvatar = Boolean(
    partnerBound && resolvedPartnerAvatarUri && failedPartnerAvatar !== resolvedPartnerAvatarUri,
  );

  const partnerCard = (
    <SpringGlassPressable
      testID="sync-home-partner-card"
      onPress={onPressPartner}
      scaleTo={0.97}
      accessibilityRole="button"
      accessibilityLabel={`${partnerTitle}，${partnerSubtitle}`}
      contentStyle={[styles.partnerCard, { backgroundColor: palette.cardBg }]}
    >
      <View style={styles.partnerTopRow}>
        <View style={styles.avatarPair}>
          <View style={[styles.avatarCircle, { backgroundColor: palette.avatarMe }]}>
            {selfInitial ? (
              <Text style={[styles.avatarInitial, font('500'), { color: palette.avatarText }]}>
                {selfInitial}
              </Text>
            ) : null}
            {showSelfAvatar && resolvedSelfAvatarUri ? (
              <Image
                source={{ uri: resolvedSelfAvatarUri }}
                style={[StyleSheet.absoluteFill, { width: '100%', height: '100%' }]}
                contentFit="cover"
                cachePolicy="memory-disk"
                transition={0}
                recyclingKey={selfId ? `home-self-${selfId}` : 'home-self'}
                onError={() => {
                  markSelfAvatarBroken(resolvedSelfAvatarUri);
                  setFailedSelfAvatar(resolvedSelfAvatarUri);
                }}
              />
            ) : null}
          </View>
          <View
            style={[
              styles.avatarCircle,
              styles.avatarOverlap,
              { backgroundColor: palette.avatarPartner, borderColor: palette.cardBg },
            ]}
          >
            {partnerBound && partnerInitial ? (
              <Text style={[styles.avatarInitial, font('500'), { color: palette.avatarText }]}>
                {partnerInitial}
              </Text>
            ) : null}
            {showPartnerAvatar && resolvedPartnerAvatarUri ? (
              <Image
                source={{ uri: resolvedPartnerAvatarUri }}
                style={[StyleSheet.absoluteFill, { width: '100%', height: '100%' }]}
                contentFit="cover"
                cachePolicy="memory-disk"
                transition={0}
                recyclingKey={partnerId ? `home-partner-${partnerId}` : 'home-partner'}
                onError={() => {
                  markPartnerAvatarBroken(resolvedPartnerAvatarUri);
                  setFailedPartnerAvatar(resolvedPartnerAvatarUri);
                }}
              />
            ) : null}
          </View>
        </View>

        <View style={styles.partnerTextCol}>
          <Text
            numberOfLines={1}
            style={[syncHomeType.cardTitle, font('500'), { color: palette.primaryText }]}
          >
            {partnerTitle}
          </Text>
          <Text
            numberOfLines={1}
            style={[syncHomeType.cardSubtitle, font('400'), { color: palette.secondaryText }]}
          >
            {partnerSubtitle}
          </Text>
        </View>

        <SemanticIcon name="chevronRight" size={14} color={palette.chevron} />
      </View>

      <Text
        numberOfLines={1}
        style={[
          syncHomeType.cardSubtitle,
          font('400'),
          styles.partnerFooter,
          { color: palette.secondaryText },
        ]}
      >
        {partnerFooterText}
      </Text>
    </SpringGlassPressable>
  );

  const renderEntryCard = (item: QuickEntrySpec) => (
    <SpringGlassPressable
      key={item.id}
      testID={`sync-home-entry-${item.id}`}
      onPress={item.onPress}
      scaleTo={0.95}
      accessibilityRole="button"
      accessibilityLabel={`${item.title}，${item.description}，${item.actionLabel}`}
      style={styles.entryFlex}
      contentStyle={[
        styles.entryCard,
        {
          height: geo.entryHeight,
          backgroundColor: palette.cardBg,
        },
      ]}
    >
      <View>
        <View style={styles.entryHeader}>
          <View style={[styles.accentMarker, { backgroundColor: item.accentColor }]} />
          <Text
            numberOfLines={1}
            style={[syncHomeType.cardTitle, font('500'), { color: palette.primaryText }]}
          >
            {item.title}
          </Text>
        </View>
        <Text
          numberOfLines={2}
          style={[
            syncHomeType.entryDesc,
            font('400'),
            styles.entryDesc,
            { color: palette.secondaryText },
          ]}
        >
          {item.description}
        </Text>
      </View>

      <View style={styles.entryFooter}>
        <Text style={[syncHomeType.entryAction, font('500'), { color: palette.link }]}>
          {item.actionLabel}
        </Text>
        <SemanticIcon name="chevronRight" size={12} color={palette.chevron} />
      </View>
    </SpringGlassPressable>
  );

  const quickEntriesGrid = (
    <View style={{ gap: geo.gridGap }}>
      <View style={[styles.entryRow, { gap: geo.gridGap }]}>
        {renderEntryCard(entries[0]!)}
        {renderEntryCard(entries[1]!)}
      </View>
      <View style={[styles.entryRow, { gap: geo.gridGap }]}>
        {renderEntryCard(entries[2]!)}
        {renderEntryCard(entries[3]!)}
      </View>
    </View>
  );

  const recentActivityCard = (
    <SpringGlassPressable
      testID="sync-home-recent-card"
      onPress={onPressRecentActivity}
      scaleTo={0.97}
      accessibilityRole="button"
      accessibilityLabel={`观看历史，${recentActivitySubtitle}`}
      contentStyle={[styles.recentCard, { backgroundColor: palette.cardBg }]}
    >
      <View style={styles.recentTextCol}>
        <Text
          numberOfLines={1}
          style={[syncHomeType.recentTitle, font('500'), { color: palette.primaryText }]}
        >
          观看历史
        </Text>
        <Text
          numberOfLines={1}
          style={[syncHomeType.recentSubtitle, font('400'), { color: palette.secondaryText }]}
        >
          {recentActivitySubtitle}
        </Text>
      </View>
      <SemanticIcon name="chevronRight" size={14} color={palette.chevron} />
    </SpringGlassPressable>
  );

  return (
    <View style={[styles.root, { backgroundColor: palette.pageBg }]}>
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{
          paddingTop: topPad,
          paddingBottom: bottomPad,
          paddingHorizontal: geo.inset,
        }}
      >
        {/* 顶部品牌区 */}
        <View style={styles.brandHeader}>
          <Text style={[syncHomeType.brandTitle, font('700'), { color: palette.primaryText }]}>
            Sync
          </Text>
          <Text
            numberOfLines={1}
            style={[syncHomeType.brandSubtitle, font('400'), { color: palette.secondaryText }]}
          >
            {subtitle}
          </Text>
        </View>

        {geo.landscape ? (
          <View style={[styles.landscapeSplit, { gap: geo.splitGap }]}>
            <View style={styles.landscapeLeft}>
              <Text
                style={[
                  syncHomeType.sectionTitle,
                  font('700'),
                  styles.sectionHeading,
                  { color: palette.primaryText },
                ]}
              >
                快捷入口
              </Text>
              {quickEntriesGrid}
            </View>

            <View style={{ width: geo.rightColumnWidth, gap: geo.sectionGap }}>
              <View>
                <Text
                  style={[
                    syncHomeType.sectionTitle,
                    font('700'),
                    styles.sectionHeading,
                    { color: palette.primaryText },
                  ]}
                >
                  我的搭子
                </Text>
                {partnerCard}
              </View>

              <View>
                <Text
                  style={[
                    syncHomeType.sectionTitle,
                    font('700'),
                    styles.sectionHeading,
                    { color: palette.primaryText },
                  ]}
                >
                  最近活动
                </Text>
                {recentActivityCard}
              </View>
            </View>
          </View>
        ) : (
          <View style={{ gap: geo.sectionGap }}>
            {partnerCard}

            <View>
              <Text
                style={[
                  syncHomeType.sectionTitle,
                  font('700'),
                  styles.sectionHeading,
                  { color: palette.primaryText },
                ]}
              >
                快捷入口
              </Text>
              {quickEntriesGrid}
            </View>

            <View>
              <Text
                style={[
                  syncHomeType.sectionTitle,
                  font('700'),
                  styles.sectionHeading,
                  { color: palette.primaryText },
                ]}
              >
                最近活动
              </Text>
              {recentActivityCard}
            </View>
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  entryFlex: { flex: 1 },
  brandHeader: {
    gap: 6,
    marginBottom: 22,
  },
  landscapeSplit: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  landscapeLeft: {
    flex: 1,
  },
  sectionHeading: {
    marginBottom: 14,
  },
  partnerCard: {
    borderRadius: 22,
    paddingHorizontal: 16,
    paddingTop: 18,
    paddingBottom: 16,
    minHeight: 116,
    justifyContent: 'space-between',
  },
  partnerTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  avatarPair: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  avatarCircle: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  avatarOverlap: {
    marginLeft: -12,
    borderWidth: 2,
  },
  avatarInitial: {
    fontSize: 16,
    lineHeight: 20,
  },
  partnerTextCol: {
    flex: 1,
    gap: 4,
  },
  partnerFooter: {
    marginTop: 16,
  },
  entryRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
  },
  entryCard: {
    width: '100%',
    borderRadius: 22,
    paddingHorizontal: 16,
    paddingVertical: 14,
    justifyContent: 'space-between',
  },
  entryHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
  },
  accentMarker: {
    width: 5,
    height: 21,
    borderRadius: 2.5,
  },
  entryDesc: {
    marginTop: 8,
  },
  entryFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  recentCard: {
    borderRadius: 22,
    paddingHorizontal: 16,
    paddingVertical: 12,
    minHeight: 60,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  recentTextCol: {
    flex: 1,
    gap: 3,
  },
});
