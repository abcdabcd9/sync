// --- START OF FILE src/app/browser/watch-history.tsx ---
import type { WatchRecord } from '../../hooks/browser/watchHistoryLogic';
import { useCallback } from 'react';
import { Alert } from 'react-native';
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
import EmptyState from '../../components/ui/EmptyState';
import SemanticIcon from '../../components/ui/SemanticIcon';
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
 *   - 列表展示：标题 / 域名 / 最后观看时间（精确到秒）/ 播放位置 / 总时长 / 进度条
 *   - 点击续播：把「待续播任务」交给浏览器页（通过 BrowserSession 的 pendingUrl 通道）
 *   - 单条删除 / 一键清空
 *
 * 🔗 续播交接方式：
 *   本页不直接操作播放器（播放器在 CinemaProvider 中，且需要 WebView 上下文）。
 *   点击记录时把「原始播放页 URL」写入 pendingUrl 并回退到浏览器页；
 *   浏览器页消费 pendingUrl 时，会先检查是否存在待续播任务（见 browser/index.js）。
 *   ⚠️ 若记录没有可用播放页（仅有直链），则直接以直链作为 pendingUrl 交给浏览器，
 *      由浏览器导航层识别为直链视频并进入影院（与手动输入直链行为一致）。
 */
export default function WatchHistoryScreen() {
  const { isDark } = useAppTheme();
  const colors = browserChromeColors[isDark ? 'dark' : 'light'];
  const { origin } = useLocalSearchParams<{ origin?: string }>();
  const { user, authEpoch } = useAuth()!; // The browser routes have an AuthProvider.
  const { watchList, deleteWatchRecord, clearWatchHistory } = useWatchHistory(
    user?.id ?? null,
    authEpoch
  );
  const { setPendingUrl, setPendingResume } = useBrowserSession();

  // ▶ 点击记录：由 decideResume 决定「直接播放并 seek」还是「回原始页重新嗅探」
  //    ⚠️ 绝不盲目选择第一个候选资源；无可用地址时明确提示。
  //    🛡️ P0-2：decideResume 已改为「优先回原始播放页」——脱敏后的直链不再被视为
  //       必然可用（签名参数已被剥离，直接播放大概率 403）。因此：
  //         - 有 pageUrl → NAVIGATE_TO_PAGE（回原页重新嗅探，最可靠）
  //         - 仅直链（无 pageUrl）→ PLAY_AND_SEEK 但标记 unverified，由影院页
  //           在播放失败时回退（不无限等待，超时自动作废）
  const handleResume = useCallback(
    (item: WatchRecord, leaveHistory: () => void = () => router.back()) => {
      if (!item) return;
      // 本页没有实时候选列表，因此 candidates 传空：
      //   - 有 pageUrl → NAVIGATE_TO_PAGE（Case B，回原页重新嗅探）
      //   - 仅有 mediaUrl → PLAY_AND_SEEK / PLAY_FROM_START（Case A，unverified）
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
      // The same validated page is used by both halves of the handoff.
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
      <BrowserRecordList
        colors={colors}
        sections={groupBrowserRecordsByDate(watchList, (item) => item.lastWatchedAt)}
        keyExtractor={(item) => item.id}
        empty={<EmptyState iconView={<SemanticIcon name="cinema" size={48} color={colors.secondaryText} />} title="暂无观看记录" subtitle="在浏览器中播放视频后，会自动记录进度并支持续播" />}
        renderRow={(item) => {
          const title = item.title || item.domain || '未知视频';
          const hasDuration = item.durationMillis > 0;
          const position = formatDuration(item.positionMillis);
          const action = shouldResume(item) ? '续播' : '重播';
          return (
            <BrowserRecordRow
              colors={colors}
              title={title}
              subtitle={item.episodeLabel || item.domain || formatWatchTime(item.lastWatchedAt)}
              detail={hasDuration ? `${position} / ${formatDuration(item.durationMillis)}` : position}
              actionLabel={`${action} ${title}，${formatWatchTime(item.lastWatchedAt)}`}
              onPress={() => handleResume(item, origin === 'cinema-home' ? () => router.replace('/browser') : undefined)}
              onDelete={() => handleDelete(item.id)}
              progress={hasDuration ? computeProgressRatio(item.positionMillis, item.durationMillis) : undefined}
              completed={item.completed}
              tall
            />
          );
        }}
      />
    </BrowserPageFrame>
  );
}
