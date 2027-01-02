// --- START OF FILE src/app/browser/watch-history.tsx ---
import type { WatchRecord } from '../../hooks/browser/watchHistoryLogic';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, DeviceEventEmitter, StyleSheet, View } from 'react-native';
import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { useAppTheme } from '../../context/ThemeContext';
import { useBrowserSession } from '../../context/BrowserSessionContext';
import { useAuth } from '../../hooks/useAuth';
import { useWatchHistory } from '../../hooks/browser/useWatchHistory';
import {
  computeProgressRatio,
  decideResume,
  formatDuration,
  formatWatchTime,
  RESUME_ACTION,
  resolveHistoryNavigationTarget,
  resolveResumeSeconds,
  shouldResume,
} from '../../hooks/browser/watchHistoryLogic';
import {
  buildPosterImageHeaders,
  isUsablePosterUrl,
  resolveDisplayTitle,
  useCinemaRecordMedia,
} from '../../services/cinema/webPosterResolver';
import { cinemaHomePlaceholderAssets } from '../../components/cinema/cinemaHomeAssets';
import EmptyState from '../../components/ui/EmptyState';
import SemanticIcon from '../../components/ui/SemanticIcon';
import { SkeletonCrossfade } from '../../components/ui/Skeleton';
import { WatchHistoryListSkeleton } from '../../components/ui/SkeletonPresets';
import BrowserPageFrame from '../../components/browser/BrowserPageFrame';
import BrowserRecordList, {
  BrowserRecordRow, groupBrowserRecordsByDate,
} from '../../components/browser/BrowserRecordList';
import { browserChromeColors } from '../../components/browser/browserDesign';
import { haptic } from '../../constants/haptics';

/**
 * 🎬 视频观看历史独立页（V1）
 *
 * 功能：
 *   - 列表展示：影片真实封面图 / 真实影视剧名 / 集数 / 播放位置 / 总时长 / 进度条
 *   - 点击续播：把「待续播任务」交给浏览器页（通过 BrowserSession 的 pendingUrl 通道）
 *   - 单条删除 / 一键清空
 */
export default function WatchHistoryScreen() {
  const { isDark } = useAppTheme();
  const colors = browserChromeColors[isDark ? 'dark' : 'light'];
  const { origin } = useLocalSearchParams<{ origin?: string }>();
  const { user, authEpoch } = useAuth()!; // The browser routes have an AuthProvider.
  const { watchList, loadStatus: watchStatus, deleteWatchRecord, clearWatchHistory } = useWatchHistory(
    user?.id ?? null,
    authEpoch,
    { reportLoadStatus: true },
  );
  const { setPendingUrl, setPendingResume } = useBrowserSession();
  const { posters, titles, retryRecordPoster } = useCinemaRecordMedia(watchList);

  const [failedPosterUrls, setFailedPosterUrls] = useState<Record<string, true>>({});
  const retriedPosterRecordsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('SYNC_NETWORK_RECONNECTED', () => {
      setFailedPosterUrls({});
      retriedPosterRecordsRef.current.clear();
    });
    return () => sub.remove();
  }, []);

  const handlePosterError = useCallback(
    (item: WatchRecord, url: string) => {
      setFailedPosterUrls((prev) => (prev[url] ? prev : { ...prev, [url]: true }));
      if (!retriedPosterRecordsRef.current.has(item.id)) {
        retriedPosterRecordsRef.current.add(item.id);
        retryRecordPoster(item);
      }
    },
    [retryRecordPoster]
  );

  // ▶ 点击记录：由 decideResume 决定「直接播放并 seek」还是「回原始页重新嗅探」
  const handleResume = useCallback(
    (item: WatchRecord, leaveHistory: () => void = () => router.back()) => {
      if (!item) return;
      const decision = decideResume(item, []);
      if (decision.action === RESUME_ACTION.UNAVAILABLE) {
        Alert.alert('无法续播', '该记录缺少可用的播放地址，请重新搜索该视频。');
        return;
      }
      const decisionUrl = decision.action === RESUME_ACTION.NAVIGATE_TO_PAGE ? decision.url : '';
      const target = resolveHistoryNavigationTarget({ record: item, decisionUrl });
      if (!target) {
        Alert.alert('无法打开播放页', '该记录缺少可用的剧集播放页，请重新搜索该视频。');
        return;
      }
      haptic.light();
      const seekSeconds = resolveResumeSeconds(item);
      setPendingResume({
        recordKey: item.recordKey || item.mediaKey,
        mediaKey: item.mediaKey,
        pageUrl: target,
        mediaUrl: item.mediaUrl,
        seekSeconds,
        title: item.title,
        episodeLabel: item.episodeLabel,
      });
      setPendingUrl(target);
      leaveHistory();
    },
    [setPendingUrl, setPendingResume]
  );

  const handleDelete = useCallback(
    (id: string) => {
      haptic.light();
      deleteWatchRecord(id);
    },
    [deleteWatchRecord]
  );

  const handleClear = useCallback(() => {
    haptic.medium();
    Alert.alert('清空观看历史', '确定要删除全部视频观看历史吗？此操作不可恢复。', [
      { text: '取消', style: 'cancel' },
      { text: '清空', style: 'destructive', onPress: () => clearWatchHistory() },
    ]);
  }, [clearWatchHistory]);

  return (
    <BrowserPageFrame
      dark={isDark}
      title="观看历史"
      onBack={() => router.back()}
      onClear={handleClear}
      clearDisabled={watchList.length === 0}
    >
      <SkeletonCrossfade
        loading={watchStatus === 'loading'}
        delayMs={100}
        fadeMs={180}
        style={{ flex: 1 }}
        skeleton={
          <WatchHistoryListSkeleton
            count={5}
            cardBg={colors.card}
            dividerColor={colors.divider}
            dark={isDark}
          />
        }
      >
      <BrowserRecordList
        colors={colors}
        sections={groupBrowserRecordsByDate(watchList, (item) => item.lastWatchedAt)}
        keyExtractor={(item) => item.id}
        empty={<EmptyState iconView={<SemanticIcon name="cinema" size={48} color={colors.secondaryText} />} title="暂无观看记录" subtitle="在浏览器中播放视频后，会自动记录进度并支持续播" />}
        renderRow={(item) => {
          const title = resolveDisplayTitle(item, titles[item.id], '未知视频');
          const hasDuration = item.durationMillis > 0;
          const position = formatDuration(item.positionMillis);
          const action = shouldResume(item) ? '续播' : '重播';
          const itemPageUrl = item.episodePageUrl || item.pageUrl;
          const remotePoster =
            posters[item.id] ||
            (isUsablePosterUrl(item.posterUrl, itemPageUrl) ? item.posterUrl! : '');
          const useRemote = Boolean(remotePoster && !failedPosterUrls[remotePoster]);
          const fallbackIdx = Math.abs(item.id.charCodeAt(0) || 0) % 3;
          const posterSource = useRemote
            ? {
                uri: remotePoster,
                headers: buildPosterImageHeaders(itemPageUrl),
              }
            : cinemaHomePlaceholderAssets.thumbs[fallbackIdx]!;
          const episodeLabel = item.episodeLabel?.trim() || '';
          const subtitle =
            (episodeLabel && episodeLabel !== title ? episodeLabel : '') ||
            formatWatchTime(item.lastWatchedAt) ||
            item.domain;

          return (
            <BrowserRecordRow
              colors={colors}
              title={title}
              subtitle={subtitle}
              detail={hasDuration ? `${position} / ${formatDuration(item.durationMillis)}` : position}
              actionLabel={`${action} ${title}，${formatWatchTime(item.lastWatchedAt)}`}
              thumbnail={
                <View style={styles.coverWrap}>
                  <Image
                    source={posterSource}
                    contentFit="cover"
                    cachePolicy="memory-disk"
                    transition={0}
                    recyclingKey={`watch-cover-${item.id}`}
                    style={StyleSheet.absoluteFill}
                    onError={
                      useRemote ? () => handlePosterError(item, remotePoster) : undefined
                    }
                  />
                </View>
              }
              onPress={() => handleResume(item, origin === 'cinema-home' ? () => router.replace('/browser') : undefined)}
              onDelete={() => handleDelete(item.id)}
              progress={hasDuration ? computeProgressRatio(item.positionMillis, item.durationMillis) : undefined}
              completed={item.completed}
              tall
            />
          );
        }}
      />
      </SkeletonCrossfade>
    </BrowserPageFrame>
  );
}

const styles = StyleSheet.create({
  coverWrap: {
    width: 52,
    height: 70,
    borderRadius: 10,
    overflow: 'hidden',
    backgroundColor: '#242c3a',
  },
});
