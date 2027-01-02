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
import Constants from 'expo-constants';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import GlassSurface from '../ui/GlassSurface';
import SemanticIcon from '../ui/SemanticIcon';
import Skeleton, { SkeletonCircle } from '../ui/Skeleton';
import SpringGlassPressable from '../ui/SpringGlassPressable';
import { getDeviceLayout } from '../ui/adaptiveLayout';
import { useSharedTypography } from '../ui/sharedTypography';
import { useLocalAvatarUri } from '../../services/avatarDiskCache';
import {
  getInitialChar,
  getProfileLayoutGeometry,
  profileColors,
  profileType,
} from './profileDesign';

export interface ProfileMainViewProps {
  dark: boolean;
  isSignedIn: boolean;
  loadingProfile: boolean;
  selfId?: string | null;
  partnerId?: string | null;
  avatarUrl?: string | null;
  coverUrl?: string | null;
  nickname: string;
  syncIdText: string;
  bioText: string;
  friendsCount: number;
  watchHistoryCount: number;
  favoritesCount: number;
  partnerBound: boolean;
  partnerName: string | null;
  partnerAvatarUrl?: string | null;
  partnerSubtitle: string;
  onEditProfile: () => void;
  onEditCover?: () => void;
  onOpenFriends: () => void;
  onOpenWatchHistory: () => void;
  onOpenFavorites: () => void;
  onOpenPartnerSpace: () => void;
  onOpenMoments: () => void;
  onOpenPrivate?: () => void;
  onOpenHealth: () => void;
  onOpenSettings: () => void;
}

/**
 * 个人中心主页视图（Figma `08 · 个人中心`）：
 * - Phone Light/Dark (`385:19076` / `416:5802`)：单列纵排
 * - iPad Portrait (`427:3921`)：居中单列（顶部避让 Liquid Glass Dock）
 * - iPad Landscape (`427:4099`)：左右双栏（左：封面/资料/统计/搭子，右：我的空间/账户与应用）
 */
export default function ProfileMainView({
  dark,
  isSignedIn,
  loadingProfile,
  selfId,
  partnerId,
  avatarUrl,
  coverUrl,
  nickname,
  syncIdText,
  bioText,
  friendsCount,
  watchHistoryCount,
  favoritesCount,
  partnerBound,
  partnerName,
  partnerAvatarUrl,
  partnerSubtitle,
  onEditProfile,
  onEditCover,
  onOpenFriends,
  onOpenWatchHistory,
  onOpenFavorites,
  onOpenPartnerSpace,
  onOpenMoments,
  onOpenPrivate,
  onOpenHealth,
  onOpenSettings,
}: ProfileMainViewProps) {
  const palette = dark ? profileColors.dark : profileColors.light;
  const font = useSharedTypography();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const layout = getDeviceLayout(width, height);
  const geo = getProfileLayoutGeometry(layout, width);

  const horizontalInset = Math.max(geo.inset, insets.left + 12, insets.right + 12);
  const topPad = Math.max(insets.top + (geo.tablet ? 68 : 14), geo.topPadding);
  const bottomPad = geo.tablet
    ? Math.max(insets.bottom + 36, 48)
    : Math.max(insets.bottom + 116, 128);

  const avatarChar = getInitialChar(nickname, 'S');
  const partnerChar = partnerBound ? getInitialChar(partnerName, '搭') : '+';
  const { uri: resolvedSelfAvatarUri, markBroken: markSelfAvatarBroken } = useLocalAvatarUri(
    isSignedIn ? (selfId ?? null) : null,
    isSignedIn ? (avatarUrl ?? null) : null,
    'avatar',
  );
  const { uri: resolvedCoverUri, markBroken: markCoverBroken } = useLocalAvatarUri(
    isSignedIn ? (selfId ?? null) : null,
    isSignedIn ? (coverUrl ?? null) : null,
    'cover',
  );
  const { uri: resolvedPartnerAvatarUri, markBroken: markPartnerAvatarBroken } = useLocalAvatarUri(
    partnerBound ? (partnerId ?? null) : null,
    partnerBound ? (partnerAvatarUrl ?? null) : null,
    'avatar',
  );
  const [failedSelfAvatar, setFailedSelfAvatar] = useState<string | null>(null);
  const [failedPartnerAvatar, setFailedPartnerAvatar] = useState<string | null>(null);
  const [failedCover, setFailedCover] = useState<string | null>(null);

  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('SYNC_NETWORK_RECONNECTED', () => {
      setFailedSelfAvatar(null);
      setFailedPartnerAvatar(null);
      setFailedCover(null);
    });
    return () => sub.remove();
  }, []);

  const showSelfAvatar = Boolean(resolvedSelfAvatarUri && failedSelfAvatar !== resolvedSelfAvatarUri);
  const showPartnerAvatar = Boolean(
    partnerBound && resolvedPartnerAvatarUri && failedPartnerAvatar !== resolvedPartnerAvatarUri,
  );
  const showCover = Boolean(coverUrl !== null && resolvedCoverUri && failedCover !== resolvedCoverUri);

  const identitySection = (
    <View>
      <Text
        style={[
          profileType.pageTitle,
          font('700'),
          styles.pageTitle,
          { color: palette.primaryText },
        ]}
      >
        我的
      </Text>

      {/* 封面 Banner（支持自定义背景图，点击可更换；未设置时展示默认渐变） */}
      <SpringGlassPressable
        onPress={onEditCover}
        disabled={!onEditCover}
        scaleTo={0.98}
        accessibilityRole="button"
        accessibilityLabel="更换个人主页背景图片"
        contentStyle={[styles.coverWrap, { height: geo.coverHeight }]}
      >
        <LinearGradient
          colors={[...palette.coverGradient]}
          locations={[0.096, 0.536, 0.896]}
          start={{ x: 0.1, y: 0 }}
          end={{ x: 0.9, y: 1 }}
          style={StyleSheet.absoluteFill}
        />
        {showCover && resolvedCoverUri ? (
          <Image
            source={{ uri: resolvedCoverUri }}
            contentFit="cover"
            cachePolicy="memory-disk"
            transition={0}
            recyclingKey={selfId ? `profile-cover-${selfId}` : 'profile-cover'}
            style={StyleSheet.absoluteFill}
            onError={() => {
              markCoverBroken(resolvedCoverUri);
              setFailedCover(resolvedCoverUri);
            }}
          />
        ) : null}
      </SpringGlassPressable>

      {/* 重叠头像 + 右侧 Liquid Glass「编辑资料」胶囊按钮 */}
      <View style={styles.identityBar}>
        <SpringGlassPressable
          onPress={onEditProfile}
          scaleTo={0.92}
          accessibilityRole="button"
          accessibilityLabel={isSignedIn ? '查看或编辑个人资料' : '登录云端账号'}
          contentStyle={[styles.avatarCircle, { backgroundColor: palette.avatarBg }]}
        >
          {loadingProfile ? (
            <SkeletonCircle size={76} dark={dark} />
          ) : (
            <>
              <Text style={[styles.avatarChar, font('700'), { color: palette.avatarText }]}>
                {avatarChar}
              </Text>
              {showSelfAvatar && resolvedSelfAvatarUri ? (
                <Image
                  source={{ uri: resolvedSelfAvatarUri }}
                  style={[StyleSheet.absoluteFill, styles.avatarImg]}
                  contentFit="cover"
                  cachePolicy="memory-disk"
                  transition={0}
                  recyclingKey={selfId ? `profile-self-${selfId}` : 'profile-self'}
                  onError={() => {
                    markSelfAvatarBroken(resolvedSelfAvatarUri);
                    setFailedSelfAvatar(resolvedSelfAvatarUri);
                  }}
                />
              ) : null}
            </>
          )}
        </SpringGlassPressable>

        <SpringGlassPressable
          onPress={onEditProfile}
          scaleTo={0.92}
          accessibilityRole="button"
          accessibilityLabel={isSignedIn ? '编辑资料' : '连接账号'}
          style={styles.editBtnWrap}
        >
          <GlassSurface dark={dark} radius={19} style={styles.editGlassBtn}>
            <Text style={[styles.editBtnText, font('500'), { color: palette.accent }]}>
              {isSignedIn ? '编辑资料' : '登录账号'}
            </Text>
          </GlassSurface>
        </SpringGlassPressable>
      </View>

      {/* 昵称 / Sync ID / 个人签名 */}
      <View style={styles.identityMeta}>
        {loadingProfile ? (
          <>
            <Skeleton width={128} height={24} radius={8} dark={dark} />
            <Skeleton width={156} height={14} radius={6} dark={dark} style={styles.syncIdText} />
            <Skeleton width="72%" height={14} radius={6} dark={dark} style={styles.bioText} />
          </>
        ) : (
          <>
            <Text
              numberOfLines={1}
              style={[profileType.nickname, font('700'), { color: palette.primaryText }]}
            >
              {nickname}
            </Text>
            <Text
              numberOfLines={1}
              style={[profileType.body, font('400'), styles.syncIdText, { color: palette.secondaryText }]}
            >
              {syncIdText}
            </Text>
            <Text
              numberOfLines={2}
              style={[profileType.body, font('400'), styles.bioText, { color: palette.secondaryText }]}
            >
              {bioText}
            </Text>
          </>
        )}
      </View>

      {/* 三项统计胶囊（好友 / 观影记录 / 收藏） */}
      <View style={[styles.statsPill, { backgroundColor: palette.cardBg }]}>
        <SpringGlassPressable
          onPress={onOpenFriends}
          scaleTo={0.91}
          accessibilityRole="button"
          accessibilityLabel={`好友 ${friendsCount}`}
          style={styles.statCellFlex}
          contentStyle={styles.statCell}
        >
          <Text style={[profileType.statValue, font('700'), { color: palette.primaryText }]}>
            {friendsCount}
          </Text>
          <Text style={[profileType.statLabel, font('400'), { color: palette.secondaryText }]}>
            好友
          </Text>
        </SpringGlassPressable>

        <SpringGlassPressable
          onPress={onOpenWatchHistory}
          scaleTo={0.91}
          accessibilityRole="button"
          accessibilityLabel={`观影记录 ${watchHistoryCount}`}
          style={styles.statCellFlex}
          contentStyle={styles.statCell}
        >
          <Text style={[profileType.statValue, font('700'), { color: palette.primaryText }]}>
            {watchHistoryCount}
          </Text>
          <Text style={[profileType.statLabel, font('400'), { color: palette.secondaryText }]}>
            观影记录
          </Text>
        </SpringGlassPressable>

        <SpringGlassPressable
          onPress={onOpenFavorites}
          scaleTo={0.91}
          accessibilityRole="button"
          accessibilityLabel={`收藏 ${favoritesCount}`}
          style={styles.statCellFlex}
          contentStyle={styles.statCell}
        >
          <Text style={[profileType.statValue, font('700'), { color: palette.primaryText }]}>
            {favoritesCount}
          </Text>
          <Text style={[profileType.statLabel, font('400'), { color: palette.secondaryText }]}>
            收藏
          </Text>
        </SpringGlassPressable>
      </View>

      {/* 搭子空间卡片 */}
      <SpringGlassPressable
        onPress={onOpenPartnerSpace}
        scaleTo={0.97}
        accessibilityRole="button"
        accessibilityLabel={`搭子空间，${partnerSubtitle}`}
        contentStyle={[styles.partnerCard, { backgroundColor: palette.cardBg }]}
      >
        <View style={styles.partnerAvatars}>
          <View
            style={[
              styles.partnerDot,
              { backgroundColor: palette.partnerMeBg, borderColor: palette.cardBg },
            ]}
          >
            <Text style={[styles.partnerDotText, font('500'), { color: palette.partnerMeText }]}>
              我
            </Text>
            {isSignedIn && showSelfAvatar && resolvedSelfAvatarUri ? (
              <Image
                source={{ uri: resolvedSelfAvatarUri }}
                style={[StyleSheet.absoluteFill, { width: '100%', height: '100%' }]}
                contentFit="cover"
                cachePolicy="memory-disk"
                transition={0}
                recyclingKey={selfId ? `profile-mini-self-${selfId}` : 'profile-mini-self'}
                onError={() => {
                  markSelfAvatarBroken(resolvedSelfAvatarUri);
                  setFailedSelfAvatar(resolvedSelfAvatarUri);
                }}
              />
            ) : null}
          </View>
          <View
            style={[
              styles.partnerDot,
              styles.partnerDotSecond,
              { backgroundColor: palette.partnerOtherBg, borderColor: palette.cardBg },
            ]}
          >
            <Text style={[styles.partnerDotText, font('500'), { color: palette.partnerOtherText }]}>
              {partnerChar}
            </Text>
            {showPartnerAvatar && resolvedPartnerAvatarUri ? (
              <Image
                source={{ uri: resolvedPartnerAvatarUri }}
                style={[StyleSheet.absoluteFill, { width: '100%', height: '100%' }]}
                contentFit="cover"
                cachePolicy="memory-disk"
                transition={0}
                recyclingKey={partnerId ? `profile-mini-partner-${partnerId}` : 'profile-mini-partner'}
                onError={() => {
                  markPartnerAvatarBroken(resolvedPartnerAvatarUri);
                  setFailedPartnerAvatar(resolvedPartnerAvatarUri);
                }}
              />
            ) : null}
          </View>
        </View>
        <View style={styles.partnerMeta}>
          <Text numberOfLines={1} style={[profileType.tileTitle, font('500'), { color: palette.primaryText }]}>
            搭子空间
          </Text>
          <Text
            numberOfLines={1}
            style={[profileType.caption, font('400'), styles.partnerSub, { color: palette.secondaryText }]}
          >
            {partnerSubtitle}
          </Text>
        </View>
        <SemanticIcon name="chevronRight" size={14} color={palette.secondaryText} />
      </SpringGlassPressable>
    </View>
  );

  const spaceAndAccountSection = (
    <View style={geo.twoColumn ? styles.rightColOffset : styles.singleColSection}>
      {/* 我的空间 2×2 */}
      <Text
        style={[
          profileType.sectionTitle,
          font('700'),
          styles.sectionTitle,
          { color: palette.primaryText },
        ]}
      >
        我的空间
      </Text>
      <View style={styles.tileGrid}>
        <SpringGlassPressable
          onPress={onOpenMoments}
          scaleTo={0.95}
          accessibilityRole="button"
          accessibilityLabel="我的动态，记录与分享日常"
          style={styles.tileWrap}
          contentStyle={[styles.tileCardFull, { backgroundColor: palette.cardBg }]}
        >
          <Text numberOfLines={1} style={[profileType.tileTitle, font('500'), { color: palette.primaryText }]}>
            我的动态
          </Text>
          <Text
            numberOfLines={1}
            style={[profileType.tileSubtitle, font('400'), styles.tileSub, { color: palette.secondaryText }]}
          >
            记录与分享日常
          </Text>
        </SpringGlassPressable>

        <SpringGlassPressable
          onPress={onOpenFavorites}
          scaleTo={0.95}
          accessibilityRole="button"
          accessibilityLabel="我的收藏，收藏的聊天内容"
          style={styles.tileWrap}
          contentStyle={[styles.tileCardFull, { backgroundColor: palette.cardBg }]}
        >
          <Text numberOfLines={1} style={[profileType.tileTitle, font('500'), { color: palette.primaryText }]}>
            我的收藏
          </Text>
          <Text
            numberOfLines={1}
            style={[profileType.tileSubtitle, font('400'), styles.tileSub, { color: palette.secondaryText }]}
          >
            收藏的聊天内容
          </Text>
        </SpringGlassPressable>

        <SpringGlassPressable
          onPress={onOpenWatchHistory}
          scaleTo={0.95}
          accessibilityRole="button"
          accessibilityLabel="观影记录，查看历史与进度"
          style={styles.tileWrap}
          contentStyle={[styles.tileCardFull, { backgroundColor: palette.cardBg }]}
        >
          <Text numberOfLines={1} style={[profileType.tileTitle, font('500'), { color: palette.primaryText }]}>
            观影记录
          </Text>
          <Text
            numberOfLines={1}
            style={[profileType.tileSubtitle, font('400'), styles.tileSub, { color: palette.secondaryText }]}
          >
            查看历史与进度
          </Text>
        </SpringGlassPressable>

        <SpringGlassPressable
          onPress={onOpenHealth}
          scaleTo={0.95}
          accessibilityRole="button"
          accessibilityLabel="健康记录，查看每日健康打卡"
          style={styles.tileWrap}
          contentStyle={[styles.tileCardFull, { backgroundColor: palette.cardBg }]}
        >
          <Text numberOfLines={1} style={[profileType.tileTitle, font('500'), { color: palette.primaryText }]}>
            健康记录
          </Text>
          <Text
            numberOfLines={1}
            style={[profileType.tileSubtitle, font('400'), styles.tileSub, { color: palette.secondaryText }]}
          >
            查看每日健康打卡
          </Text>
        </SpringGlassPressable>

        {onOpenPrivate ? (
          <SpringGlassPressable
            onPress={onOpenPrivate}
            scaleTo={0.95}
            accessibilityRole="button"
            accessibilityLabel="私密空间，本机私密笔记与相册"
            style={styles.tileWrap}
            contentStyle={[styles.tileCardFull, { backgroundColor: palette.cardBg }]}
          >
            <Text numberOfLines={1} style={[profileType.tileTitle, font('500'), { color: palette.primaryText }]}>
              私密空间
            </Text>
            <Text
              numberOfLines={1}
              style={[profileType.tileSubtitle, font('400'), styles.tileSub, { color: palette.secondaryText }]}
            >
              仅本机私密笔记与相册
            </Text>
          </SpringGlassPressable>
        ) : null}
      </View>

      {/* 账户与应用 2 列 */}
      <Text
        style={[
          profileType.sectionTitle,
          font('700'),
          styles.sectionTitleSecond,
          { color: palette.primaryText },
        ]}
      >
        账户与应用
      </Text>
      <View style={styles.tileGrid}>
        <SpringGlassPressable
          onPress={onOpenFriends}
          scaleTo={0.95}
          accessibilityRole="button"
          accessibilityLabel="我的好友，查看与管理好友"
          style={styles.tileWrap}
          contentStyle={[styles.tileCardFull, { backgroundColor: palette.cardBg }]}
        >
          <Text numberOfLines={1} style={[profileType.tileTitle, font('500'), { color: palette.primaryText }]}>
            我的好友
          </Text>
          <Text
            numberOfLines={1}
            style={[profileType.tileSubtitle, font('400'), styles.tileSub, { color: palette.secondaryText }]}
          >
            查看与管理好友
          </Text>
        </SpringGlassPressable>

        <SpringGlassPressable
          onPress={onOpenSettings}
          scaleTo={0.95}
          accessibilityRole="button"
          accessibilityLabel="全部设置，管理账户与应用"
          style={styles.tileWrap}
          contentStyle={[styles.tileCardFull, { backgroundColor: palette.cardBg }]}
        >
          <Text numberOfLines={1} style={[profileType.tileTitle, font('500'), { color: palette.primaryText }]}>
            全部设置
          </Text>
          <Text
            numberOfLines={1}
            style={[profileType.tileSubtitle, font('400'), styles.tileSub, { color: palette.secondaryText }]}
          >
            管理账户与应用
          </Text>
        </SpringGlassPressable>
      </View>

      <View style={styles.brandFooter}>
        <Text style={[profileType.caption, font('400'), { color: palette.secondaryText }]}>
          {`Sync App v${Constants.expoConfig?.version ?? '2.2.0'}`}
        </Text>
      </View>
    </View>
  );

  return (
    <View style={[styles.root, { backgroundColor: palette.pageBg }]}>
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{
          paddingTop: topPad,
          paddingBottom: bottomPad,
          paddingHorizontal: horizontalInset,
        }}
      >
        <View
          style={[
            styles.wrapper,
            geo.tablet && { maxWidth: geo.maxWidth, alignSelf: 'center', width: '100%' },
          ]}
        >
          {geo.twoColumn ? (
            <View style={[styles.twoColRow, { gap: geo.columnGap }]}>
              <View style={{ width: geo.leftColumnWidth }}>{identitySection}</View>
              <View style={styles.rightColFlex}>{spaceAndAccountSection}</View>
            </View>
          ) : (
            <>
              {identitySection}
              {spaceAndAccountSection}
            </>
          )}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  wrapper: { width: '100%' },
  twoColRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  rightColFlex: { flex: 1, minWidth: 0 },
  rightColOffset: { paddingTop: 4 },
  singleColSection: { marginTop: 28 },
  pageTitle: {
    marginBottom: 14,
  },
  coverWrap: {
    width: '100%',
    borderRadius: 20,
    overflow: 'hidden',
  },
  identityBar: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    marginTop: -42,
    paddingHorizontal: 8,
  },
  avatarCircle: {
    width: 76,
    height: 76,
    borderRadius: 38,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarImg: {
    width: '100%',
    height: '100%',
  },
  avatarChar: {
    fontSize: 31,
    lineHeight: 36,
  },
  editBtnWrap: {
    marginBottom: 2,
  },
  editGlassBtn: {
    height: 38,
    minWidth: 106,
    paddingHorizontal: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  editBtnText: {
    fontSize: 14,
    lineHeight: 19,
  },
  identityMeta: {
    paddingHorizontal: 8,
    marginTop: 12,
  },
  syncIdText: {
    marginTop: 2,
  },
  bioText: {
    marginTop: 4,
  },
  statsPill: {
    marginTop: 18,
    height: 76,
    borderRadius: 38,
    flexDirection: 'row',
    alignItems: 'center',
  },
  statCellFlex: {
    flex: 1,
  },
  statCell: {
    width: '100%',
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  partnerCard: {
    marginTop: 18,
    minHeight: 82,
    borderRadius: 18,
    paddingHorizontal: 15,
    paddingVertical: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  partnerAvatars: {
    flexDirection: 'row',
    alignItems: 'center',
    width: 66,
  },
  partnerDot: {
    width: 36,
    height: 36,
    borderRadius: 18,
    overflow: 'hidden',
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  partnerDotSecond: {
    marginLeft: -7,
  },
  partnerDotText: {
    fontSize: 14,
    lineHeight: 18,
  },
  partnerMeta: {
    flex: 1,
    minWidth: 0,
  },
  partnerSub: {
    marginTop: 3,
  },
  sectionTitle: {
    marginBottom: 12,
  },
  sectionTitleSecond: {
    marginTop: 26,
    marginBottom: 12,
  },
  tileGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  tileWrap: {
    flexBasis: '47%',
    flexGrow: 1,
  },
  tileCardFull: {
    width: '100%',
    minHeight: 82,
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 14,
    justifyContent: 'center',
  },
  tileSub: {
    marginTop: 6,
  },
  brandFooter: {
    alignItems: 'center',
    marginTop: 28,
  },
});
