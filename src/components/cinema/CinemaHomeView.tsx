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
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { WatchRecord } from '../../hooks/browser/watchHistoryLogic';
import {
  buildPosterImageHeaders,
  isUsablePosterUrl,
  resolveDisplayTitle,
} from '../../services/cinema/webPosterResolver';
import { haptic } from '../../constants/haptics';
import { getDeviceLayout } from '../ui/adaptiveLayout';
import GlassSurface from '../ui/GlassSurface';
import SemanticIcon from '../ui/SemanticIcon';
import { SkeletonCrossfade } from '../ui/Skeleton';
import { CinemaHomeHistorySkeleton } from '../ui/SkeletonPresets';
import SpringGlassPressable from '../ui/SpringGlassPressable';
import { useSharedTypography } from '../ui/sharedTypography';
import { cinemaHomePlaceholderAssets } from './cinemaHomeAssets';
import {
  cinemaHomeColors,
  cinemaHomeType,
  getCinemaHomeGeometry,
} from './cinemaHomeDesign';

export type WatchHistoryLoadStatus = 'loading' | 'ready' | 'error';

export interface CinemaHomeViewProps {
  dark: boolean;
  status: WatchHistoryLoadStatus;
  featured?: WatchRecord;
  recent: WatchRecord[];
  posters?: Record<string, string>;
  titles?: Record<string, string>;
  onPosterError?: (record: WatchRecord) => void;
  activeDownloadCount?: number;
  offlineCount?: number;
  onResume: (record: WatchRecord) => void;
  onBrowser: () => void;
  onRoom: () => void;
  onHistory: () => void;
  onDownloads?: () => void;
}

function formatClock(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '00:00';
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function progressRatio(record: WatchRecord): number {
  if (record.completed) return 1;
  if (!record.durationMillis || record.durationMillis <= 0) return 0;
  return Math.max(0.03, Math.min(1, record.positionMillis / record.durationMillis));
}

function historyTileTitle(record: WatchRecord, resolvedTitle?: string): string {
  return resolveDisplayTitle(record, resolvedTitle, '未命名影片');
}

function historyTileStatus(record: WatchRecord, displayTitle: string): string {
  const episode = record.episodeLabel?.trim() || '';
  const showEp = episode && episode !== displayTitle ? `${episode}  ` : '';
  if (record.completed) return `${showEp}已看完`;
  return showEp ? `${showEp}${formatClock(record.positionMillis)}` : `观看至 ${formatClock(record.positionMillis)}`;
}

/**
 * 影院主页（Figma `01 · 影院主页`：`12:79` / `21:624` / `28:148` / `28:258` / `34:280` / `34:341`）。
 * 严格遵循 `UI-GLOBAL` 信息分隔规范：留白与字重分层，不用无意义中点/竖线分隔。
 */
export default function CinemaHomeView({
  dark,
  status,
  featured,
  recent,
  posters,
  titles,
  onPosterError,
  activeDownloadCount = 0,
  offlineCount = 0,
  onResume,
  onBrowser,
  onRoom,
  onHistory,
  onDownloads,
}: CinemaHomeViewProps) {
  const palette = dark ? cinemaHomeColors.dark : cinemaHomeColors.light;
  const font = useSharedTypography();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const layout = getDeviceLayout(width, height);
  const geometry = getCinemaHomeGeometry(layout, width);
  const tablet = geometry.tablet;

  const topPad = Math.max(insets.top + (tablet ? 68 : 12), geometry.topPadding);
  const bottomPad = tablet
    ? Math.max(insets.bottom + 28, 36)
    : Math.max(insets.bottom + 112, 120);

  const heroTitle = featured
    ? resolveDisplayTitle(featured, titles?.[featured.id], '未命名影片')
    : '前往浏览器挑选影片';
  const heroEpisodeRaw = featured?.episodeLabel?.trim() || '';
  const heroEpisode = heroEpisodeRaw && heroEpisodeRaw !== heroTitle ? heroEpisodeRaw : '';
  const heroEyebrow = featured ? '继续观看' : '开始观看';
  const heroTime = featured
    ? featured.durationMillis > 0
      ? `${formatClock(featured.positionMillis)} / ${formatClock(featured.durationMillis)}`
      : formatClock(featured.positionMillis)
    : '';
  const heroRatio = featured ? progressRatio(featured) : 0;
  const playSize = tablet ? 64 : 50;

  const [failedPosterUrls, setFailedPosterUrls] = useState<Record<string, true>>({});
  const retriedPosterRecordsRef = React.useRef<Set<string>>(new Set());

  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('SYNC_NETWORK_RECONNECTED', () => {
      setFailedPosterUrls({});
      retriedPosterRecordsRef.current.clear();
    });
    return () => sub.remove();
  }, []);
  const handlePosterLoadError = (record: WatchRecord, url: string) => {
    setFailedPosterUrls((prev) => (prev[url] ? prev : { ...prev, [url]: true }));
    if (onPosterError && !retriedPosterRecordsRef.current.has(record.id)) {
      retriedPosterRecordsRef.current.add(record.id);
      onPosterError(record);
    }
  };

  const heroPageUrl = featured?.episodePageUrl || featured?.pageUrl;
  const heroRemotePoster = featured
    ? (posters?.[featured.id] ||
      (isUsablePosterUrl(featured.posterUrl, heroPageUrl) ? featured.posterUrl! : ''))
    : '';
  const heroUseRemote = Boolean(heroRemotePoster && !failedPosterUrls[heroRemotePoster]);
  const heroSource = heroUseRemote
    ? {
        uri: heroRemotePoster,
        headers: buildPosterImageHeaders(heroPageUrl),
      }
    : cinemaHomePlaceholderAssets.hero;

  const heroCard = (
    <SpringGlassPressable
      testID="cinema-home-hero"
      onPress={() => (featured ? onResume(featured) : onBrowser())}
      scaleTo={0.97}
      accessibilityRole="button"
      accessibilityLabel={featured ? `继续观看 ${heroTitle} ${heroEpisode}` : '前往浏览器挑选影片'}
      contentStyle={[
        styles.heroCard,
        {
          width: geometry.heroWidth,
          height: geometry.heroHeight,
          borderRadius: geometry.heroRadius,
        },
      ]}
    >
      <Image
        source={heroSource}
        contentFit="cover"
        cachePolicy="memory-disk"
        transition={0}
        recyclingKey={featured?.id ? `cinema-hero-${featured.id}` : 'cinema-hero-placeholder'}
        style={StyleSheet.absoluteFill}
        onError={
          featured && heroUseRemote
            ? () => handlePosterLoadError(featured, heroRemotePoster)
            : undefined
        }
      />
      <LinearGradient
        pointerEvents="none"
        colors={['rgba(21,27,37,0)', 'rgba(16,22,34,0.86)']}
        style={styles.heroScrim}
      />

      {/* 居中播放圆钮 */}
      <View
        testID="cinema-home-play"
        pointerEvents="none"
        style={[
          styles.playCircle,
          {
            top: geometry.playCenter as `${number}%`,
            width: playSize,
            height: playSize,
            borderRadius: playSize / 2,
            marginTop: -(playSize / 2),
          },
        ]}
      >
        <SemanticIcon name="play" size={tablet ? 26 : 20} color="#ffffff" />
      </View>

      {/* 底部元信息 + 进度条（独立文字图层，留白分隔） */}
      <View style={[styles.heroFooter, { paddingHorizontal: tablet ? 22 : 16, paddingBottom: tablet ? 18 : 14 }]}>
        <Text
          testID="cinema-home-eyebrow"
          style={[styles.heroEyebrow, tablet && styles.heroEyebrowTablet, font('500')]}
        >
          {heroEyebrow}
        </Text>
        <View style={styles.heroMetaRow}>
          <View style={styles.heroTitleGroup}>
            <Text
              testID="cinema-home-hero-title"
              numberOfLines={1}
              style={[tablet ? cinemaHomeType.heroTablet : cinemaHomeType.hero, font('700'), styles.heroTitle]}
            >
              {heroTitle}
            </Text>
            {heroEpisode !== '' && (
              <Text
                numberOfLines={1}
                style={[tablet ? cinemaHomeType.heroTablet : cinemaHomeType.hero, font('700'), styles.heroEpisode]}
              >
                {heroEpisode}
              </Text>
            )}
          </View>
          {heroTime !== '' && (
            <Text
              testID="cinema-home-time"
              numberOfLines={1}
              style={[styles.heroTime, tablet && styles.heroTimeTablet, font('500')]}
            >
              {heroTime}
            </Text>
          )}
        </View>
        {featured ? (
          <View style={[styles.progressTrack, { backgroundColor: palette.progressTrack }]}>
            <View
              style={[
                styles.progressFill,
                { width: `${Math.round(heroRatio * 100)}%`, backgroundColor: palette.progressFill },
              ]}
            />
          </View>
        ) : null}
      </View>
    </SpringGlassPressable>
  );

  const actionCard = (
    testID: string,
    icon: 'room' | 'browser',
    title: string,
    subtitle: string,
    onPress: () => void,
  ) => (
    <SpringGlassPressable
      testID={testID}
      onPress={onPress}
      scaleTo={0.95}
      accessibilityRole="button"
      accessibilityLabel={`${title}，${subtitle}`}
      style={geometry.landscape ? undefined : styles.actionCardFlex}
      contentStyle={[
        styles.actionCard,
        {
          height: geometry.actionCardHeight,
          backgroundColor: palette.cardBg,
        },
      ]}
    >
      <View style={styles.actionIconWrap}>
        <SemanticIcon name={icon} size={tablet ? 28 : 24} color={palette.primaryText} />
      </View>
      <View style={styles.actionBottom}>
        <View style={styles.actionTextGroup}>
          <Text
            numberOfLines={1}
            style={[cinemaHomeType.cardTitle, font('700'), { color: palette.primaryText }]}
          >
            {title}
          </Text>
          <Text
            numberOfLines={1}
            style={[cinemaHomeType.cardSubtitle, font('400'), { color: palette.secondaryText }]}
          >
            {subtitle}
          </Text>
        </View>
        <SemanticIcon name="chevronRight" size={14} color={palette.iconMuted} />
      </View>
    </SpringGlassPressable>
  );

  const actionCards = (
    <View
      style={
        geometry.landscape
          ? [styles.actionColumn, { gap: 16 }]
          : [styles.actionRow, { gap: geometry.cardGap }]
      }
    >
      {actionCard('cinema-home-room', 'room', '同步放映厅', '与好友一起观看', onRoom)}
      {actionCard('cinema-home-browser', 'browser', '浏览器', '浏览与选择影片', onBrowser)}
    </View>
  );

  return (
    <View style={[styles.screen, { backgroundColor: palette.pageBg }]}>
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{
          paddingTop: topPad,
          paddingBottom: bottomPad,
          paddingHorizontal: geometry.inset,
        }}
      >
        {/* 顶栏标题：影院大标题随内容滚动，右上两个 Liquid Glass 按钮绝对悬浮穿透 */}
        <View
          testID="cinema-home-header"
          style={[styles.header, { marginBottom: tablet ? 20 : 18, paddingRight: onDownloads ? 104 : 52 }]}
        >
          <Text style={[cinemaHomeType.pageTitle, font('700'), { color: palette.primaryText }]}>
            影院
          </Text>
        </View>

        {/* 主视觉区域：横屏平板采用左右分栏，其余垂直排布 */}
        {geometry.landscape ? (
          <View style={[styles.landscapeSplit, { gap: geometry.cardGap, marginBottom: geometry.sectionGap }]}>
            {heroCard}
            <View style={styles.landscapeRight}>{actionCards}</View>
          </View>
        ) : (
          <View style={{ gap: geometry.cardGap, marginBottom: geometry.sectionGap }}>
            {heroCard}
            {actionCards}
          </View>
        )}

        {/* 观看历史区块 */}
        <View style={styles.sectionHeader}>
          <Text style={[cinemaHomeType.sectionTitle, font('700'), { color: palette.primaryText }]}>
            观看历史
          </Text>
          <SpringGlassPressable
            testID="cinema-home-history-all"
            onPress={onHistory}
            scaleTo={0.93}
            accessibilityRole="button"
            accessibilityLabel="查看全部观看历史"
            contentStyle={styles.sectionLink}
          >
            <Text style={[cinemaHomeType.sectionAction, font('500'), { color: palette.secondaryText }]}>
              全部
            </Text>
            <SemanticIcon name="chevronRight" size={12} color={palette.iconMuted} />
          </SpringGlassPressable>
        </View>

        <SkeletonCrossfade
          loading={status === 'loading'}
          delayMs={100}
          fadeMs={180}
          skeleton={
            <CinemaHomeHistorySkeleton
              tileWidth={geometry.historyWidth}
              gap={geometry.historyGap}
              cardBg={palette.cardBg}
              dark={dark}
            />
          }
        >
        {status === 'error' ? (
          <View style={[styles.stateBox, { backgroundColor: palette.cardBg, borderColor: palette.cardBorder }]}>
            <Text style={[cinemaHomeType.cardSubtitle, font('400'), { color: palette.secondaryText }]}>
              观看历史加载失败，请点击右上角重试查看
            </Text>
          </View>
        ) : recent.length === 0 ? (
          <View style={[styles.stateBox, { backgroundColor: palette.cardBg, borderColor: palette.cardBorder }]}>
            <Text style={[cinemaHomeType.cardSubtitle, font('400'), { color: palette.secondaryText }]}>
              暂无更多观看记录，去浏览器发现想看的影片吧
            </Text>
          </View>
        ) : (
          <View style={[styles.historyRow, { gap: geometry.historyGap }]}>
            {recent.slice(0, 3).map((item, idx) => {
              const fallbackThumb = cinemaHomePlaceholderAssets.thumbs[idx % 3]!;
              const itemPageUrl = item.episodePageUrl || item.pageUrl;
              const remotePoster =
                posters?.[item.id] ||
                (isUsablePosterUrl(item.posterUrl, itemPageUrl) ? item.posterUrl! : '');
              const useRemote = Boolean(remotePoster && !failedPosterUrls[remotePoster]);
              const thumbSource = useRemote
                ? {
                    uri: remotePoster,
                    headers: buildPosterImageHeaders(itemPageUrl),
                  }
                : fallbackThumb;
              const tileTitle = historyTileTitle(item, titles?.[item.id]);
              const tileStatus = historyTileStatus(item, tileTitle);
              const ratio = progressRatio(item);
              return (
                <SpringGlassPressable
                  key={item.id}
                  testID={`cinema-home-history-item-${idx}`}
                  onPress={() => onResume(item)}
                  scaleTo={0.94}
                  accessibilityRole="button"
                  accessibilityLabel={`${tileTitle} ${tileStatus}`}
                  contentStyle={[
                    styles.historyTile,
                    { width: geometry.historyWidth },
                  ]}
                >
                  <View
                    style={[
                      styles.historyThumb,
                      {
                        width: geometry.historyWidth,
                        height: geometry.historyThumbHeight,
                        borderRadius: geometry.historyRadius,
                      },
                    ]}
                  >
                    <Image
                      source={thumbSource}
                      contentFit="cover"
                      cachePolicy="memory-disk"
                      transition={0}
                      recyclingKey={`cinema-thumb-${item.id}`}
                      style={StyleSheet.absoluteFill}
                      onError={
                        useRemote ? () => handlePosterLoadError(item, remotePoster) : undefined
                      }
                    />
                    <View style={[styles.tileTrack, { backgroundColor: palette.progressTrack }]}>
                      <View
                        style={[
                          styles.tileFill,
                          { width: `${Math.round(ratio * 100)}%`, backgroundColor: palette.progressFill },
                        ]}
                      />
                    </View>
                  </View>
                  <Text
                    numberOfLines={1}
                    style={[
                      cinemaHomeType.thumbTitle,
                      font('500'),
                      styles.tileTitle,
                      { color: palette.primaryText },
                    ]}
                  >
                    {tileTitle}
                  </Text>
                  <Text
                    numberOfLines={1}
                    style={[
                      cinemaHomeType.thumbMeta,
                      font('400'),
                      { color: palette.secondaryText },
                    ]}
                  >
                    {tileStatus}
                  </Text>
                </SpringGlassPressable>
              );
            })}
          </View>
        )}
        </SkeletonCrossfade>
      </ScrollView>

      {/* 右上悬浮 Liquid Glass 快捷按钮（离线/本地视频 + 观看历史）：上滑时内容自然穿透到玻璃圆钮后方 */}
      <View
        pointerEvents="box-none"
        style={[styles.floatingHeaderActions, { top: topPad, right: geometry.inset }]}
      >
        {onDownloads && (
          <SpringGlassPressable
            testID="cinema-home-downloads-btn"
            onPress={() => {
              haptic.light();
              onDownloads();
            }}
            accessibilityLabel="离线下载与本地视频"
            style={styles.actionBtnWrap}
          >
            <GlassSurface dark={dark} radius={22} style={styles.historyBtn}>
              <SemanticIcon name="download" size={21} color={palette.primaryText} />
            </GlassSurface>
            {(activeDownloadCount > 0 || offlineCount > 0) && (
              <View
                pointerEvents="none"
                style={[
                  styles.downloadBadge,
                  { backgroundColor: activeDownloadCount > 0 ? palette.accent : palette.secondaryText },
                ]}
              >
                <Text style={[styles.downloadBadgeText, font('700')]}>
                  {activeDownloadCount > 0 ? activeDownloadCount : offlineCount}
                </Text>
              </View>
            )}
          </SpringGlassPressable>
        )}
        <SpringGlassPressable
          testID="cinema-home-history-btn"
          onPress={() => {
            haptic.light();
            onHistory();
          }}
          accessibilityLabel="观看历史"
          style={styles.actionBtnWrap}
        >
          <GlassSurface dark={dark} radius={22} style={styles.historyBtn}>
            <SemanticIcon name="history" size={22} color={palette.primaryText} />
          </GlassSurface>
        </SpringGlassPressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, position: 'relative' },
  actionCardFlex: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 46,
  },
  floatingHeaderActions: {
    position: 'absolute',
    zIndex: 20,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  actionBtnWrap: {
    position: 'relative',
  },
  downloadBadge: {
    position: 'absolute',
    top: -3,
    right: -3,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  downloadBadgeText: {
    color: '#FFFFFF',
    fontSize: 10,
    lineHeight: 13,
  },
  historyBtn: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  landscapeSplit: {
    flexDirection: 'row',
    alignItems: 'stretch',
  },
  landscapeRight: {
    flex: 1,
  },
  heroCard: {
    overflow: 'hidden',
    backgroundColor: '#1f2837',
    justifyContent: 'flex-end',
  },
  heroScrim: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: '44%',
  },
  playCircle: {
    position: 'absolute',
    alignSelf: 'center',
    backgroundColor: 'rgba(255,255,255,0.22)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.38)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingLeft: 2,
  },
  heroFooter: {
    gap: 6,
  },
  heroEyebrow: {
    fontSize: 13,
    lineHeight: 17,
    color: '#e1e3e9',
  },
  heroEyebrowTablet: {
    fontSize: 14,
    lineHeight: 19,
  },
  heroMetaRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: 12,
  },
  heroTitleGroup: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 10,
  },
  heroTitle: {
    color: '#ffffff',
    flexShrink: 1,
  },
  heroEpisode: {
    color: '#ffffff',
    flexShrink: 0,
  },
  heroTime: {
    fontSize: 11,
    lineHeight: 15,
    color: '#d8dce5',
    flexShrink: 0,
  },
  heroTimeTablet: {
    fontSize: 13,
    lineHeight: 17,
  },
  progressTrack: {
    height: 4,
    borderRadius: 2,
    overflow: 'hidden',
    marginTop: 4,
  },
  progressFill: {
    height: '100%',
    borderRadius: 2,
  },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
  },
  actionColumn: {
    flex: 1,
    justifyContent: 'space-between',
  },
  actionCard: {
    borderRadius: 22,
    paddingHorizontal: 18,
    paddingVertical: 16,
    justifyContent: 'space-between',
  },
  actionIconWrap: {
    width: 32,
    height: 32,
    justifyContent: 'center',
  },
  actionBottom: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  actionTextGroup: {
    flex: 1,
    gap: 3,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 14,
  },
  sectionLink: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 4,
    paddingLeft: 8,
  },
  historyRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  historyTile: {
    gap: 4,
  },
  historyThumb: {
    overflow: 'hidden',
    backgroundColor: '#242c3a',
    justifyContent: 'flex-end',
    padding: 8,
  },
  tileTrack: {
    height: 3,
    borderRadius: 1.5,
    overflow: 'hidden',
  },
  tileFill: {
    height: '100%',
    borderRadius: 1.5,
  },
  tileTitle: {
    marginTop: 4,
  },
  stateBox: {
    borderRadius: 18,
    paddingVertical: 24,
    paddingHorizontal: 18,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: 10,
  },
});
