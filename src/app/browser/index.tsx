// --- START OF FILE src/app/browser/index.tsx ---
import React, { useRef, useState, useMemo, useCallback, useEffect, type ComponentProps, type ComponentRef } from 'react';
import { View, StyleSheet, Text, Keyboard, Platform, UIManager, Alert, Animated, TextInput, useWindowDimensions, AppState } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { HistoryNavigation } from '../../hooks/browser/watchHistoryLogic';
import type { PendingResumeTask } from '../../context/BrowserSessionContext';
import type { SniffedMedia } from '../../types/browser';
import type { BrowserParams } from '../../types/navigation';
import { WebView } from 'react-native-webview';
import SemanticIcon from '../../components/ui/SemanticIcon';
import { useLocalSearchParams, router } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { useAppTheme } from '../../context/ThemeContext';
import { useBrowserSession, useBrowserSettings } from '../../context/BrowserSessionContext';
import { useCinema } from '../../hooks/useCinema';
import { startOfflineDownload } from '../../services/cinema/offlineDownloadManager';
import {
  cleanWebMediaTitle,
  getCachedWebTitle,
  isPlaceholderMediaTitle,
  PAGE_POSTER_EXTRACT_SCRIPT,
  rememberWebMediaMeta,
  rememberWebTitle,
} from '../../services/cinema/webPosterResolver';
import { useAuth } from '../../hooks/useAuth';

// 🧩 领域 Hook（阶段 2~5 抽离）
import { useBrowserHistory } from '../../hooks/browser/useBrowserHistory';
import { useBrowserSniffer } from '../../hooks/browser/useBrowserSniffer';
import { useAdBlocker } from '../../hooks/browser/useAdBlocker';
import { useBrowserProgress } from '../../hooks/browser/useBrowserProgress';
import { useBrowserNavigation } from '../../hooks/browser/useBrowserNavigation';
import {
  buildMediaKey,
  buildRecordKey,
  isPendingResumeMatch,
  isResumeTaskExpired,
  matchResumeCandidates,
  parseEpisodeTriple,
  RESUME_TASK_STATUS,
  decideHistoryNavigation,
  confirmTargetPageLoaded,
} from '../../hooks/browser/watchHistoryLogic';

// 🧩 UI 弹窗组件（阶段 4 抽离）
import BrowserMenuModal from '../../components/browser/BrowserMenuModal';
import SniffedMediaModal from '../../components/browser/SniffedMediaModal';
import BrowserGlassChrome from '../../components/browser/BrowserGlassChrome';
import { browserChromeColors, browserChromeMetrics, browserPageGeometry } from '../../components/browser/browserDesign';
import { browserViewportTop } from '../../components/browser/browserViewport';
import { getDeviceLayout } from '../../components/ui/adaptiveLayout';
import BrowserStartPage from '../../components/browser/BrowserStartPage';

// 🌐 常量与注入脚本（阶段 1 抽离）
import { MOBILE_USER_AGENT, DESKTOP_USER_AGENT, isSafeUrl } from '../../constants/browser';
import { buildBeforeLoadScript, AD_DOM_WATCHER_SCRIPT } from '../../scripts/browser';
import { haptic } from '../../constants/haptics';

if (Platform.OS === 'android' && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

// params: { targetUrl?: string }
// 浏览器主页：WebView 主体 + 嗅探投屏；历史/书签已拆为独立页
type BrowserWebViewProps = ComponentProps<typeof WebView>;
type HandoffState = 'idle' | 'sniffing' | 'matched' | 'ambiguous' | 'failed';

export default function BrowserScreen() {
  const { isDark } = useAppTheme();
  const palette = browserChromeColors[isDark ? 'dark' : 'light'];
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const geometry = browserPageGeometry(getDeviceLayout(width, height), insets);
  const { user, authEpoch } = useAuth()!;
  const params = useLocalSearchParams<BrowserParams & { targetUrl?: string; restore?: string }>();
  const { loadUrl, emitCommand } = useCinema()!; // BrowserScreen mounts below CinemaProvider.
  const {
    pendingUrl, pendingSeq, consumePendingUrl,
    pendingResume, updatePendingResumeStatus,
    lastUrl, rememberUrl,
  } = useBrowserSession();
  const { pendingSettings, pendingSettingsSeq, consumePendingSettings, reportBrowserSettings } = useBrowserSettings();

  // 普通打开停留在起始页。换片返回可恢复上次网址，显式导航优先。
  const restoreLastUrl = params.restore === '1';
  const canRestore = restoreLastUrl && !pendingUrl && !pendingResume;
  const startUrl = params.targetUrl || (canRestore ? lastUrl : null) || '';
  const startUrlAppliedRef = useRef(!!startUrl);
  const webViewRef = useRef<WebView<unknown> | null>(null);
  const [webViewRenderKey, setWebViewRenderKey] = useState(0);
  const [recoveredUri, setRecoveredUri] = useState<string | null>(null);
  const lastWebViewRecoverAtRef = useRef(0);
  const addressInputRef = useRef<ComponentRef<typeof TextInput> | null>(null);
  const [bookmarkEntryEpoch, setBookmarkEntryEpoch] = useState<number | null>(null);
  const blurTargetRef = useRef<ComponentRef<typeof View> | null>(null);

  // The three top controls stay fixed. iOS uses the native scroll-view inset,
  // so its content can scroll THROUGH the inset behind the glass. Android has
  // no native contentInset prop: adapt the viewport top from actual WebView
  // scroll events, without modifying third-party DOM or remounting WebView.
  const addressReserve = geometry.top + browserChromeMetrics.addressBar.height + 12;
  const [androidScrollY, setAndroidScrollY] = useState(0);
  const androidInset = browserViewportTop(addressReserve, androidScrollY);
  const iosContentInset = useMemo(() => ({ top: addressReserve, left: 0, bottom: 0, right: 0 }), [addressReserve]);
  // Explicit structural event type: WebView's installed declaration may expose an untyped onScroll.
  const onWebScroll = useCallback(({ nativeEvent }: { nativeEvent: { contentOffset: { y: number } } }) => {
    if (Platform.OS === 'ios') return;
    const y = nativeEvent.contentOffset.y;
    if (!Number.isFinite(y)) return;
    // Once fully underneath the toolbar, further scrolling does not re-render.
    setAndroidScrollY(Math.min(addressReserve, Math.max(0, Math.round(y))));
  }, [addressReserve]);
  const lastStartedUrl = useRef<string | null>(null);
  // 🗂️ 菜单 / 🎬 嗅探弹窗的 UI 状态与动画
  const [menuVisible, setMenuVisible] = useState(false);
  const [pickerVisible, setPickerVisible] = useState(false);

  const openMenu = useCallback(() => {
    haptic.light();
    setMenuVisible((prev) => {
      if (!prev) setPickerVisible(false);
      return !prev;
    });
  }, []);

  const closeMenu = useCallback(() => {
    setMenuVisible(false);
  }, []);

  // 🕘 历史记录 + 🏷️ 书签收藏（阶段 2）
  //    🆔 B1-C：传入当前 userId，实现按账号隔离
  const {
    historyList, addHistory,
    bookmarksList, toggleBookmark, isBookmarked,
  } = useBrowserHistory(user?.id ?? null, authEpoch);

  // 🎬 视频嗅探核心（阶段 3）
  //    🔇 静默嗅探：未命中时零反馈；命中时由 onMediaFound 自动弹出选择播放源窗口
  //    ⚠️ openPicker 定义在下方，此处用 ref 转发，避免 Hook 调用顺序 / 依赖问题
  //
  //    🐞 真机故障 B 修复（点击观看历史只停在网页）：
  //       旧实现 handleMediaFound 无条件只调用 openPickerRef.current?.()，
  //       于是「历史 → 播放页 → 嗅探命中」后仅弹出选源窗口，用户还得手动点，
  //       且点完才进影院 —— 用户感知就是「只跳转了原始网页」。
  //       现在：存在待续播任务时，先走 matchResumeCandidates 做身份匹配：
  //         · 唯一可靠匹配 → 自动 loadUrl + goCinema（无需用户操作）
  //         · 多候选       → 打开 Picker，用户选择后由 handleLaunchCinema 完成跳转
  //         · 无命中       → 明确提示 + 保留任务（不静默停在网页）
  //       无待续播任务时保持原有正常浏览行为（仅弹 Picker）。
  const openPickerRef = useRef<(() => void) | null>(null);
  // 🎯 续播交接状态：'idle' | 'sniffing' | 'matched' | 'ambiguous' | 'failed'
  //    用于给用户明确反馈（避免「只看到网页、不知道程序在做什么」）
  const [resumeHandoff, setResumeHandoff] = useState<HandoffState>('idle');
  // 🎯 已自动交接过的 taskId：同一任务只自动跳转一次，杜绝重复进入 Cinema
  const autoHandoffTaskIdRef = useRef<string | null>(null);
  const committedHandoffRef = useRef<string | null>(null);
  const browserAliveRef = useRef(true);
  // 🎯 已自动嗅探过的 taskId：同一任务只自动触发一次嗅探，杜绝重定向循环
  const autoSniffTaskIdRef = useRef<string | null>(null);
  // 🎯 自动嗅探失败兜底定时器：2.5s 内无匹配 → 明确提示，绝不无限等待
  const resumeHandoffTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 🎯 待续播任务镜像：供嗅探回调（闭包可能过期）同步读取
  const pendingResumeRef = useRef<PendingResumeTask | null>(null);
  useEffect(() => {
    pendingResumeRef.current = pendingResume;
  }, [pendingResume]);

  // 🎯 已主动发起过「页面加载 / 刷新」的 taskId：
  //    一个任务只允许触发一次导航或一次 reload，杜绝重定向 / 多次 onLoadEnd 造成无限刷新。
  const resumeNavTaskIdRef = useRef<string | null>(null);
  // 🎯 同 URL 强制刷新后，等待 onLoadEnd 期间的重入保护（防止 effect 重跑重复 reload）
  const resumeReloadPendingRef = useRef<string | null>(null);

  // 🛡️ §3.5 账号切换终止：authEpoch 变化（切号 / 登出）时，
  //    旧账号的续播任务与所有去重标记必须立即失效，
  //    绝不允许旧任务在新账号下继续导航 / 刷新 / 进入影院。
  //    ⚠️ 只清理 ref 与定时器（外部系统），状态复位交给「新任务到达」分支，
  //       避免在 effect 内同步 setState 造成级联渲染。
  useEffect(() => {
    resumeNavTaskIdRef.current = null;
    resumeReloadPendingRef.current = null;
    autoSniffTaskIdRef.current = null;
    autoHandoffTaskIdRef.current = null;
    committedHandoffRef.current = null;
    if (resumeHandoffTimerRef.current) {
      clearTimeout(resumeHandoffTimerRef.current);
      resumeHandoffTimerRef.current = null;
    }
  }, [authEpoch]);

  // Leaving without a committed route transition cancels the browser-owned task.
  // A committed Cinema handoff owns the task until the player confirms the seek.
  useEffect(() => {
    browserAliveRef.current = true;
    return () => {
      browserAliveRef.current = false;
      if (resumeHandoffTimerRef.current) {
        clearTimeout(resumeHandoffTimerRef.current);
        resumeHandoffTimerRef.current = null;
      }
      const task = pendingResumeRef.current;
      if (task?.taskId && committedHandoffRef.current !== task.taskId) {
        updatePendingResumeStatus(task.taskId, RESUME_TASK_STATUS.ABORTED);
      }
    };
  }, [updatePendingResumeStatus]);

  // Stop a navigation that never completes; this is a deadline, not a retry.
  const resumeTaskId = pendingResume?.taskId;
  const resumeCreatedAt = pendingResume?.createdAt;
  useEffect(() => {
    if (!resumeTaskId) return;
    const remaining = Math.max(0, Number(resumeCreatedAt) + 45000 - Date.now());
    const deadline = setTimeout(() => {
      if (!browserAliveRef.current || committedHandoffRef.current === resumeTaskId) return;
      updatePendingResumeStatus(resumeTaskId, RESUME_TASK_STATUS.ABORTED);
      setResumeHandoff('failed');
    }, Number.isFinite(remaining) ? remaining : 0);
    return () => clearTimeout(deadline);
  }, [resumeTaskId, resumeCreatedAt, updatePendingResumeStatus]);

  // 🛡️ 广告拦截域（阶段 5）
  const {
    isAdBlockEnabled, bumpBlockedAdCount,
    handleShouldStartLoad, runAdCleanup, toggleAdBlock,
  } = useAdBlocker(webViewRef);

  // 🧭 导航域（阶段 5）
  const {
    currentUrl, inputUrl, setInputUrl, canGoBack, canGoForward,
    isDesktopMode, actualLoadedUrl, actualLoadedTitle, recordLoadedPage,
    handleSubmitUrl, handleGoBack, handleGoForward, handleClose,
    toggleDesktopMode, handleNavigationStateChange, updateNavigationAvailability, injectUrl, resetToStartPage, goCinema,
  } = useBrowserNavigation({
    startUrl,
    webViewRef,
    loadUrl,
    emitCommand,
    addHistory,
    closeMenu,
    onUrlVisited: rememberUrl,
  });

  /**
   * 🎬 续播交接核心：把「嗅探到的候选列表」交给匹配器并执行对应动作。
   *    ⚠️ 必须定义在 useBrowserNavigation 之后（依赖 goCinema）。
   * @param {Array<{url: string}>|string[]} mediaList 候选片源
   * @param {string} pageUrl 当前播放页 URL
   * @returns {'matched'|'ambiguous'|'none'} 处理结果
   */
  const runResumeHandoff = useCallback(
    (mediaList: readonly SniffedMedia[], pageUrl: string) => {
      const task = pendingResumeRef.current;
      if (!browserAliveRef.current || !task || !task.taskId) return 'none';
      if (resumeNavTaskIdRef.current !== task.taskId || autoSniffTaskIdRef.current !== task.taskId) return 'none';
      if (!confirmTargetPageLoaded({ taskPageUrl: task.pageUrl, loadedUrl: pageUrl })) return 'none';
      // 🆔 同一任务只自动交接一次，杜绝重复进入 Cinema
      if (autoHandoffTaskIdRef.current === task.taskId) return 'matched';
      // ⏱️ 任务已超时 → 作废并提示，绝不无限等待
      if (isResumeTaskExpired(task)) {
        updatePendingResumeStatus(task.taskId, RESUME_TASK_STATUS.ABORTED);
        setResumeHandoff('failed');
        return 'none';
      }
      const result = matchResumeCandidates(task, mediaList, pageUrl);
      if (result.status === 'MATCHED') {
        // ✅ 唯一可靠匹配 → 自动进入影院，任务保留给影院页 seek 后消费
        autoHandoffTaskIdRef.current = task.taskId;
        setResumeHandoff('matched');
        haptic.heavy();
        goCinema(() => {
          const active = pendingResumeRef.current;
          if (!browserAliveRef.current || active?.taskId !== task.taskId ||
              resumeNavTaskIdRef.current !== task.taskId || isResumeTaskExpired(active)) return false;
          committedHandoffRef.current = task.taskId;
          updatePendingResumeStatus(task.taskId, RESUME_TASK_STATUS.MATCHED);
          const seekSec = Number(active?.seekSeconds);
          loadUrl(result.url, result.pageUrl || null, Number.isFinite(seekSec) && seekSec > 0 ? { initialSeek: seekSec } : undefined);
          return true;
        });
        return 'matched';
      }
      if (result.status === 'AMBIGUOUS') {
        // ⚠️ 多候选 → 绝不无依据地选第一条，也绝不弹 Picker（用户明确要求无弹窗）。
        //    优先用「上次成功播放的媒体身份」在候选中做精确匹配（matchResumeCandidates
        //    已按 recordKey / mediaKey / 脱敏 URL 三层身份过滤，命中多条说明确实无法区分）。
        //    此时给出非弹窗式状态提示，保留任务与历史，让用户可手动点嗅探按钮重试。
        setResumeHandoff('ambiguous');
        return 'ambiguous';
      }
      // ❌ 无命中 → 明确状态 + 保留任务（用户可手动点嗅探按钮重试）
      setResumeHandoff('failed');
      return 'none';
    },
    [loadUrl, goCinema, updatePendingResumeStatus]
  );

  // 🎬 嗅探命中回调（故障 B2）：必须定义在 useBrowserNavigation 之后，
  //    因为它读取 actualLoadedUrl（导航域返回值）。
  //
  //    🐞 P0 修复（历史续播模式必须完全无弹窗）：
  //       旧实现「无命中」时仍会 openPickerRef.current?.()，用户点历史后仍会看到
  //       媒体选择弹窗 —— 与「一键直达、无弹窗」要求冲突。
  //       现在：存在待续播任务时，无论 matched / ambiguous / none 都**绝不打开 Picker**，
  //       只通过状态条给出非弹窗式反馈；无待续播任务（普通浏览 / 手动嗅探）保持原行为。
  const handleMediaFound = useCallback(
    (nextList: readonly SniffedMedia[]) => {
      if (!browserAliveRef.current) return;
      const task = pendingResumeRef.current;
      if (task && task.taskId) {
        const pageUrl = actualLoadedUrl.current || '';
        // 续播模式：只做匹配与状态提示，绝不弹 Picker
        runResumeHandoff(nextList, pageUrl);
        return;
      }
      // 普通浏览模式：保持原有「嗅探到片源 → 弹选择窗口」行为
      openPickerRef.current?.();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- actualLoadedUrl 为 ref，引用恒定
    [runResumeHandoff, currentUrl]
  );

  // 🎬 视频嗅探核心（阶段 3）
  //    🔇 静默嗅探：未命中时零反馈；命中时由 onMediaFound 自动弹出选择播放源窗口
  const {
    sniffedMediaList, filterFormat, setFilterFormat, isSniffing,
    filteredMediaList, formatCounts, handleWebMessage,
    removeMediaItem, clearSniffedMedia, triggerManualSniff,
  } = useBrowserSniffer({ onMediaFound: handleMediaFound });

  // 切号/重登时彻底复位浏览器页面状态（清空旧账号嗅探片源、关闭浮窗并真正回到起始页）
  const prevBrowserEpochRef = useRef(authEpoch);
  useEffect(() => {
    if (prevBrowserEpochRef.current === authEpoch) return;
    prevBrowserEpochRef.current = authEpoch;
    clearSniffedMedia();
    resetToStartPage();
    queueMicrotask(() => {
      setMenuVisible(false);
      setPickerVisible(false);
      setResumeHandoff('idle');
    });
  }, [authEpoch, clearSniffedMedia, resetToStartPage]);

  // 🔗 消费历史 / 书签页交接过来的 URL（同一实例内切换，不新建浏览器）
  //    🎬 视频观看历史（V1）：若同时存在待续播任务，则按 decideResume 分流：
  //       - Case A（直链可用）→ 直接进入影院，由影院页在播放器就绪后 seek
  //       - Case B（仅播放页）→ 注入播放页，保留 pendingResume 供嗅探命中后匹配续播
  //    🛡️ P0-1 修复：浏览器页**只负责发起交接**，绝不在此处 consumePendingResume。
  //       旧实现 goCinema() 后立即 consumePendingResume()，导致影院页 seek effect
  //       读到的 pendingResume 已是 null，续播永远不执行（真实逻辑阻断）。
  //       现在任务保留在 Context 中，由影院页在「媒体身份确认 + 播放器就绪 +
  //       seek 成功」后消费；失败 / 超时 / 切号由影院页或 Context 清理。
  useEffect(() => {
    if (!pendingUrl) return;
    const resumeTask = pendingResume;
    if (resumeTask) {
      // 🎯 历史导航流程（网页优先，强制）：
      //   点击历史后**必须先打开「那一集」的播放页**，由浏览器页确认页面真正
      //   加载完成后，才允许后续嗅探 / 续播。绝不允许「直链直达影院」绕过网页确认。
      //
      //   🛡️ 修复根因：旧实现用 pendingUrl 作为直链候选调用 decideResume，
      //      命中 PLAY_AND_SEEK / PLAY_FROM_START 时直接 loadUrl(直链) + goCinema()，
      //      导致浏览器尚未打开正确播放页就开始媒体检测、目标导航不完成。
      //      现在删除该分支：无论记录是否带直链，一律走「注入目标播放页 → 等 onLoadEnd」。
      //
      //   ⚠️ 不在此处 consumePendingResume：任务必须留给影院页在嗅探命中后消费。
      //   🧠 决策由纯函数 decideHistoryNavigation 统一给出（测试直接覆盖该函数）。
      const loadedUrl = actualLoadedUrl.current || '';
      const nav = decideHistoryNavigation({
        pendingUrl,
        pendingResume: resumeTask,
        loadedUrl,
        navTaskId: resumeNavTaskIdRef.current,
      }) as Exclude<HistoryNavigation, { action: 'NOT_HISTORY' }>;

      if (nav.action === 'CONSUME_ONLY') {
        // 本任务已发起过加载 / 刷新 → 只消费 URL，绝不重复触发
        consumePendingUrl();
        return;
      }

      if (nav.action === 'STOP_ABORT') {
        // 无法确认目标页（任务无可用播放页）→ 安全停止：作废任务、不嗅探、不进影院
        updatePendingResumeStatus(nav.taskId, RESUME_TASK_STATUS.ABORTED);
        setResumeHandoff('failed');
        consumePendingUrl();
        return;
      }

      // BrowserSessionProvider creates a nonempty taskId. Only NAVIGATE remains here.
      resumeNavTaskIdRef.current = nav.taskId;
      // 🧹 §3.4：重置旧页面的嗅探结果与交接状态，避免旧页资源参与匹配
      autoSniffTaskIdRef.current = null;
      autoHandoffTaskIdRef.current = null;
      committedHandoffRef.current = null;
      // A history request supersedes any late initial lastUrl hydration.
      startUrlAppliedRef.current = true;
      clearSniffedMedia();
      setResumeHandoff('idle');
      if (resumeHandoffTimerRef.current) {
        clearTimeout(resumeHandoffTimerRef.current);
        resumeHandoffTimerRef.current = null;
      }

      resumeReloadPendingRef.current = nav.reload ? nav.taskId : null;
      injectUrl(nav.url, { forceReload: nav.reload });
      consumePendingUrl();
      return;
    }
    startUrlAppliedRef.current = true;
    injectUrl(pendingUrl);
    consumePendingUrl();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- consumePendingUrl / clearSniffedMedia 为稳定引用
  }, [pendingUrl, pendingSeq, pendingResume, injectUrl]);

  // 🕘 冷启动补注入上次网址：
  //    lastUrl 异步水合完成后（首帧为 null），若本次进入没有显式 targetUrl、
  //    且尚未应用过起始网址，则把上次网址注入 WebView。
  //    ⚠️ 只在「首次」补一次，避免用户已手动导航后被强行拉回。
  useEffect(() => {
    if (startUrlAppliedRef.current || !restoreLastUrl) return;
    if (!lastUrl) return;
    if (params.targetUrl) return;
    // 🛡️ 历史导航优先：存在待加载的历史目标页时，绝不用 lastUrl 覆盖它。
    //    否则冷启动 lastUrl 异步水合晚于历史点击时，会把用户刚点的目标页拉回上次网址。
    if (pendingUrl || pendingResume) return;
    startUrlAppliedRef.current = true;
    injectUrl(lastUrl);
  }, [lastUrl, params.targetUrl, pendingUrl, pendingResume, injectUrl, restoreLastUrl]);

  // 📊 加载进度条（阶段 5）：加载完成后注入广告清理 + 写入历史
  //    ⚠️ 回调内读取 actualLoadedUrl.current，故不放入依赖数组（ref 引用恒定）
  //
  //    🎬 故障 B1 修复：存在待续播任务时，页面加载完成后自动触发一次「有界」媒体检测，
  //       不再要求用户手动点嗅探按钮。复用现有 triggerManualSniff（注入 MANUAL_SNIFF_SCRIPT
  //       + 2s 兜底复位），不重新开发嗅探引擎。
  //       ⏱️ 有界：只触发一次（autoSniffTaskIdRef 去重），且 2s 内无结果即由
  //          resumeHandoffTimerRef 判定失败并给出明确提示，绝不无限等待。
  const handleLoadFinish = useCallback<NonNullable<BrowserWebViewProps['onLoad']>>(
    ({ nativeEvent }) => {
      runAdCleanup();
      // Only a successful native onLoad event is proof of page completion.
      const loadedUrl = nativeEvent?.url;
      if (loadedUrl) {
        recordLoadedPage(loadedUrl, nativeEvent?.title);
        if (nativeEvent?.title) rememberWebTitle(loadedUrl, nativeEvent.title);
      }

      // 🎬 自动续播嗅探（仅当存在有效待续播任务）
      const task = pendingResumeRef.current;
      if (!browserAliveRef.current || !task || !task.taskId) return;
      if (resumeNavTaskIdRef.current !== task.taskId) return;
      // 同一任务只自动嗅探一次，避免重定向 / 多次 onLoadEnd 造成循环嗅探
      if (autoSniffTaskIdRef.current === task.taskId) return;
      if (isResumeTaskExpired(task)) {
        updatePendingResumeStatus(task.taskId, RESUME_TASK_STATUS.ABORTED);
        setResumeHandoff('failed');
        return;
      }
      // 🛡️ §3.4 页面归属校验（严格）：本次加载完成的页面必须**确认**属于当前任务。
      //    修复根因：旧实现 `if (targetPage && loadedPage && !isSameEpisodePage(...))`
      //    在 targetPage 或 loadedPage 缺失时会「放行」，导致地址缺失 / 旧页迟到事件
      //    仍被当作目标页加载完成而启动嗅探。现在改为严格确认（纯函数
      //    confirmTargetPageLoaded，测试直接覆盖）：
      //      · 目标页缺失（任务无 pageUrl）→ 无法确认 → 不嗅探
      //      · 实际加载页缺失 → 无法确认 → 不嗅探
      //      · 两者不是同一集播放页 → 旧页 / 无关页事件 → 不嗅探
      //    只有「目标页存在 且 加载页存在 且 同一集播放页」才允许启动嗅探。
      if (!confirmTargetPageLoaded({ taskPageUrl: task.pageUrl, loadedUrl })) {
        // 目标页尚未确认到达 → 不嗅探、不判失败，等真正的目标页 onLoadEnd
        return;
      }
      // ✅ 已到达目标页（含同 URL 强制刷新场景）→ 清除 reload 等待标记
      if (resumeReloadPendingRef.current === task.taskId) {
        resumeReloadPendingRef.current = null;
      }
      autoSniffTaskIdRef.current = task.taskId;
      setResumeHandoff('sniffing');
      // 有界检测：注入一次手动嗅探脚本（内部 2s 兜底复位 isSniffing）
      triggerManualSniff(webViewRef);
      // ⏱️ 失败兜底：2.5s 内仍未匹配到目标 → 明确提示，保留任务供用户手动重试
      if (resumeHandoffTimerRef.current) clearTimeout(resumeHandoffTimerRef.current);
      resumeHandoffTimerRef.current = setTimeout(() => {
        resumeHandoffTimerRef.current = null;
        const cur = pendingResumeRef.current;
        if (!cur || cur.taskId !== task.taskId) return;
        // 已 matched / ambiguous 时不再覆盖状态
        setResumeHandoff((prev) => (prev === 'sniffing' ? 'failed' : prev));
      }, 2500);
    },
    [runAdCleanup, recordLoadedPage, triggerManualSniff, updatePendingResumeStatus]
  );

  const { progressOpacity, progressWidth, handleLoadStart, handleLoadProgress, handleLoadEnd } =
    useBrowserProgress();

  // Stable source identity: typing, scroll, native back/forward and glass UI
  // state must not cause another load of the last explicitly submitted URI.
  useEffect(() => {
    queueMicrotask(() => setRecoveredUri(null));
  }, [currentUrl]);

  const pendingWebViewRecoverRef = useRef(false);
  const executeWebViewRecovery = useCallback(() => {
    const now = Date.now();
    if (now - lastWebViewRecoverAtRef.current < 1500) return;
    lastWebViewRecoverAtRef.current = now;
    const latestUrl = actualLoadedUrl.current;
    const safeLatest = latestUrl && /^https?:\/\//i.test(latestUrl) ? latestUrl : null;
    if (Platform.OS === 'ios') {
      try {
        webViewRef.current?.reload();
      } catch {
        if (safeLatest && safeLatest !== currentUrl) setRecoveredUri(safeLatest);
        setWebViewRenderKey((k) => k + 1);
      }
    } else {
      // Android 渲染进程被系统回收后重建 WebView 时恢复用户当前真实停留页，绝不回退到旧搜索页
      if (safeLatest && safeLatest !== currentUrl) setRecoveredUri(safeLatest);
      setWebViewRenderKey((k) => k + 1);
    }
  }, [actualLoadedUrl, currentUrl]);

  const handleWebViewProcessTerminated = useCallback(() => {
    // 后台被系统回收渲染进程时不立刻重建（避免后台白耗资源或二次被杀），等回到前台瞬间无感恢复
    if (AppState.currentState !== 'active') {
      pendingWebViewRecoverRef.current = true;
      return;
    }
    executeWebViewRecovery();
  }, [executeWebViewRecovery]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active' && pendingWebViewRecoverRef.current) {
        pendingWebViewRecoverRef.current = false;
        executeWebViewRecovery();
      }
    });
    return () => sub.remove();
  }, [executeWebViewRecovery]);

  const webSource = useMemo(
    () => ({ uri: recoveredUri || currentUrl }),
    [recoveredUri, currentUrl],
  );
  const onNativeLoadStart = useCallback<NonNullable<BrowserWebViewProps['onLoadStart']>>((event) => {
    const native = event.nativeEvent;
    updateNavigationAvailability(native);
    if (native.url !== lastStartedUrl.current) {
      const prevUrl = lastStartedUrl.current;
      lastStartedUrl.current = native.url;
      setAndroidScrollY(0);
      // 跨页切换（origin + pathname 实际变更）且非续播中时清空旧页媒体列表，避免旧片源跨页串扰
      try {
        const nextParsed = new URL(native.url);
        const prevParsed = prevUrl ? new URL(prevUrl) : null;
        if (
          !pendingResumeRef.current &&
          (!prevParsed || `${prevParsed.origin}${prevParsed.pathname}` !== `${nextParsed.origin}${nextParsed.pathname}`)
        ) {
          clearSniffedMedia();
        }
      } catch {}
    }
    handleLoadStart();
  }, [handleLoadStart, updateNavigationAvailability, clearSniffedMedia]);
  const onNativeLoadProgress = useCallback<NonNullable<BrowserWebViewProps['onLoadProgress']>>((event) => {
    updateNavigationAvailability(event.nativeEvent);
    handleLoadProgress(event);
  }, [handleLoadProgress, updateNavigationAvailability]);
  const onNativeLoadEnd = useCallback<NonNullable<BrowserWebViewProps['onLoadEnd']>>((event) => {
    updateNavigationAvailability(event.nativeEvent);
    handleLoadEnd(event);
    try {
      webViewRef.current?.injectJavaScript(PAGE_POSTER_EXTRACT_SCRIPT);
    } catch {}
  }, [handleLoadEnd, updateNavigationAvailability]);
  const hasNavigated = isSafeUrl(currentUrl);
  const addingBookmark = !hasNavigated && bookmarkEntryEpoch === authEpoch;
  const saveBookmark = useCallback(async (url: string | null, title?: string) => {
    if (!url || !isSafeUrl(url)) {
      Alert.alert('无法收藏', '仅支持收藏 HTTPS 安全链接。');
      return;
    }
    if (isBookmarked(url)) {
      Alert.alert('提示', '该网址已在收藏夹中');
      return;
    }
    const result = await toggleBookmark(url, title);
    if (!result.ok) {
      Alert.alert('无法收藏', '请确认已登录并输入有效的 HTTPS 地址。');
      return;
    }
    haptic.success();
    Alert.alert('收藏成功', '已添加到书签列表');
  }, [isBookmarked, toggleBookmark]);

  const handleStartPageOpenUrl = useCallback((url: string) => {
    haptic.light();
    setBookmarkEntryEpoch(null);
    startUrlAppliedRef.current = true;
    injectUrl(url);
  }, [injectUrl]);
  const handleStartPageAddBookmark = useCallback(() => {
    haptic.light();
    setBookmarkEntryEpoch(authEpoch);
    addressInputRef.current?.focus();
  }, [authEpoch]);
  const cancelBookmarkEntry = useCallback(() => {
    setBookmarkEntryEpoch(null);
    setInputUrl('');
    Keyboard.dismiss();
  }, [setInputUrl]);
  const submitAddress = useCallback(() => {
    const address = inputUrl.trim();
    if (addingBookmark) {
      if (isSafeUrl(address)) cancelBookmarkEntry();
      void saveBookmark(address);
      return;
    }
    if (address) startUrlAppliedRef.current = true;
    handleSubmitUrl();
  }, [addingBookmark, inputUrl, saveBookmark, cancelBookmarkEntry, handleSubmitUrl]);

  // 🧩 注入脚本装配：同步响应桌面模式与广告过滤开关
  const runBeforeLoad = useMemo(
    () => buildBeforeLoadScript({ isDesktopMode, isAdBlockEnabled }),
    [isDesktopMode, isAdBlockEnabled],
  );

  // 📨 WebView 消息分流：AD_BLOCKED 留在编排层，其余交由 useBrowserSniffer
  //    §4：不再注入滚动监听脚本（固定工具栏无需感知滚动偏移）。
  const onMessage = useCallback<NonNullable<BrowserWebViewProps['onMessage']>>(
    (event) => {
      try {
        const data = JSON.parse(event.nativeEvent.data);
        if (data.type === 'AD_BLOCKED') {
          const n = typeof data.count === 'number' && data.count > 0 ? data.count : 1;
          bumpBlockedAdCount(n);
          return;
        }
        if (data.type === 'PAGE_POSTER') {
          rememberWebMediaMeta(
            typeof data.pageUrl === 'string' && data.pageUrl ? data.pageUrl : actualLoadedUrl.current,
            {
              posterUrl: typeof data.url === 'string' ? data.url : undefined,
              title: typeof data.title === 'string' ? data.title : undefined,
            },
          );
          return;
        }
      } catch {
        return;
      }
      handleWebMessage(event);
    },
    [bumpBlockedAdCount, handleWebMessage, actualLoadedUrl]
  );

  // 🎬 打开 / 关闭多资源选择弹窗（默认半屏）
  //    ⚠️ 仅在真正嗅探到片源时由 onMediaFound 触发，空列表不再打开
  const openPicker = useCallback(() => {
    haptic.light();
    setPickerVisible(true);
  }, []);

  // 🔗 将 openPicker 挂到 ref，供嗅探 Hook 的 onMediaFound 回调调用
  useEffect(() => {
    openPickerRef.current = openPicker;
  }, [openPicker]);

  const closePicker = useCallback(() => {
    setPickerVisible(false);
  }, []);

  // 🔍 嗅探按钮：弹窗已开时再点即关闭；未开时有源直接开菜单，无源则静默深度扫描
  const handleSniffPress = useCallback(() => {
    if (pickerVisible) {
      haptic.light();
      closePicker();
      return;
    }
    setMenuVisible(false);
    if (sniffedMediaList.length > 0) {
      openPicker();
      return;
    }
    if (webViewRef.current) triggerManualSniff(webViewRef);
  }, [pickerVisible, closePicker, sniffedMediaList.length, triggerManualSniff, openPicker]);

  const handleDetectAgain = useCallback(() => {
    if (webViewRef.current) triggerManualSniff(webViewRef);
  }, [triggerManualSniff]);

  // ▶ 启动影院：支持传入指定片源 URL（默认取列表首项）
  //    📺 同时把当前网页 URL 一起传给影院（用户无感）：
  //       若当前页是 /play/ 剧集播放页，影院可据此抓取整部剧的选集列表
  //    🛡️ P0-3：若存在待续播任务，用户手动选择片源时必须核验身份：
  //       - 选中的片源与任务目标一致 → 保留任务，影院页 seek 续播
  //       - 不一致（用户主动换了别的视频）→ 作废任务，正常播放，绝不套用旧进度
  const handleLaunchCinema = useCallback(
    (url?: string) => {
      const target = typeof url === 'string' && url ? url : sniffedMediaList[0]?.url;
      if (!target) return;
      haptic.heavy();
      Keyboard.dismiss();
      closePicker();
      const pageUrl = actualLoadedUrl.current || currentUrl || null;
      // 🎬 故障 B3：多候选场景下用户从 Picker 选定片源 → 直接完成 Cinema 跳转，
      //    影院页在播放器就绪后自动 seek 到历史进度（任务身份由下方核验保留）。
      //    这里把交接状态标记为 matched，让用户看到「已选定、正在进入影院」。
      if (pendingResume && pendingResume.taskId) {
        setResumeHandoff('matched');
      }
      // 🛡️ 身份核验：仅在任务目标与所选片源一致时保留续播任务
      //    🐞 最终收口（媒体身份语义统一）：
      //       旧实现只构造 mediaKey（ep: 三元组），若页面 URL 不含 /play/x-y-z.html
      //       则退化为 m:<直链>，与历史记录的 ep: 身份永不相等 → 用户手动选源后
      //       任务被误判为「换了别的视频」而作废，续播彻底失效。
      //       现在同时提供 recordKey（与 CDN 无关的「哪一集」）与 mediaKey，
      //       由 isPendingResumeMatch 按三层模型判定。
      let manualResumeTask: PendingResumeTask | null = null;
      if (pendingResume && pendingResume.taskId) {
        const triple = parseEpisodeTriple(pageUrl || '');
        const found = {
          mediaUrl: target,
          pageUrl: pageUrl || '',
          recordKey: buildRecordKey({ mediaUrl: target, pageUrl: pageUrl || '' }),
          mediaKey: buildMediaKey({
            mediaUrl: target,
            pageUrl: pageUrl || '',
            episode: triple || undefined,
          }),
        };
        if (!confirmTargetPageLoaded({ taskPageUrl: pendingResume.pageUrl, loadedUrl: pageUrl }) ||
            !isPendingResumeMatch(pendingResume, found)) {
          updatePendingResumeStatus(pendingResume.taskId, RESUME_TASK_STATUS.ABORTED);
        } else {
          manualResumeTask = pendingResume;
        }
      }
      const launchTitle =
        getCachedWebTitle(pageUrl) ||
        cleanWebMediaTitle(actualLoadedTitle.current) ||
        (pendingResume?.title && !isPlaceholderMediaTitle(pendingResume.title) ? pendingResume.title.trim() : '') ||
        '';
      if (launchTitle && pageUrl) rememberWebTitle(pageUrl, launchTitle);
      if (manualResumeTask) {
        goCinema(() => {
          const active = pendingResumeRef.current;
          if (!browserAliveRef.current || active?.taskId !== manualResumeTask.taskId || isResumeTaskExpired(active)) return false;
          committedHandoffRef.current = active.taskId;
          updatePendingResumeStatus(active.taskId, RESUME_TASK_STATUS.MATCHED);
          const seekSec = Number(active?.seekSeconds);
          loadUrl(target, pageUrl, Number.isFinite(seekSec) && seekSec > 0 ? { initialSeek: seekSec } : undefined);
          return true;
        });
      } else {
        loadUrl(target, pageUrl);
        goCinema();
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- actualLoadedUrl 为 ref，引用恒定
    [sniffedMediaList, closePicker, loadUrl, goCinema, currentUrl, pendingResume, updatePendingResumeStatus]
  );

  // 📋 复制片源链接
  const handleCopyMediaUrl = useCallback(async (url: string) => {
    if (!url) return;
    try {
      await Clipboard.setStringAsync(url);
      haptic.success();
    } catch {
      haptic.error();
    }
  }, []);

  // ⬇️ 下载嗅探到的片源到本地并转为 MP4（支持 M3U8 / MP4）
  const handleDownloadMediaUrl = useCallback((url: string) => {
    if (!url) return;
    if (!user?.id) {
      Alert.alert('无法下载', '请先登录后再离线下载视频');
      return;
    }
    haptic.medium();
    closePicker();
    const pageUrl = actualLoadedUrl.current || currentUrl || null;
    const rawTitle =
      getCachedWebTitle(pageUrl) ||
      cleanWebMediaTitle(actualLoadedTitle.current) ||
      actualLoadedTitle.current?.trim() ||
      null;
    void startOfflineDownload({
      ownerId: user.id,
      url,
      pageUrl,
      title: rawTitle,
    })
      .then(() => {
        Alert.alert(
          '已加入离线下载',
          'M3U8 视频源将自动下载并无损转换为标准 MP4 保存到本地，可前往「离线与本地视频」查看进度。',
          [
            { text: '继续浏览', style: 'cancel' },
            { text: '查看下载', onPress: () => router.push('/cinema-downloads') },
          ],
        );
      })
      .catch((err) => {
        Alert.alert('下载启动失败', err instanceof Error ? err.message : '请稍后重试');
      });
  }, [user, closePicker, actualLoadedUrl, actualLoadedTitle, currentUrl]);

  // 🧹 清空嗅探列表（数据操作在 Hook 内，这里只负责关闭弹窗）
  const handleClearSniffedMedia = useCallback(() => {
    clearSniffedMedia();
    closePicker();
  }, [clearSniffedMedia, closePicker]);

  // 🕘 历史 / 🏷️ 书签：跳转独立页（阶段 5 拆分）
  const handleOpenHistory = useCallback(() => {
    haptic.light();
    closeMenu();
    router.push('/browser/history');
  }, [closeMenu]);

  const handleOpenBookmarks = useCallback(() => {
    haptic.light();
    closeMenu();
    router.push('/browser/bookmarks');
  }, [closeMenu]);

  // 🎬 视频观看历史入口（V1）
  const handleOpenWatchHistory = useCallback(() => {
    haptic.light();
    closeMenu();
    router.push('/browser/watch-history');
  }, [closeMenu]);

  // ⚙️ 浏览器设置入口（设计源 117:1103 / 144:785 / 169:935 / 172:1071 / 173:1207 / 174:1343）
  //    R4 / R3-10 缺陷修复：旧实现直接 openMenu() 把主菜单当设置页。
  //    现改为跳转真实独立设置路由 /browser/settings（见 src/app/browser/settings.tsx）。
  const handleOpenSettings = useCallback(() => {
    haptic.light();
    closeMenu();
    router.push('/browser/settings');
  }, [closeMenu]);

  // ⚙️ 消费设置页交接的期望状态（R4 / R3-10）
  //    ⚠️ toggleAdBlock / toggleDesktopMode 都是「翻转」语义（非幂等），
  //       因此必须仅在期望值与当前真实值不同时才调用，避免重复翻转导致状态漂移。
  useEffect(() => {
    if (!pendingSettings) return;
    const next = consumePendingSettings();
    if (!next) return;
    if (typeof next.adBlockEnabled === 'boolean' && next.adBlockEnabled !== isAdBlockEnabled) {
      toggleAdBlock();
    }
    if (typeof next.desktopMode === 'boolean' && next.desktopMode !== isDesktopMode) {
      toggleDesktopMode();
    }
  }, [pendingSettings, pendingSettingsSeq, consumePendingSettings, isAdBlockEnabled, isDesktopMode, toggleAdBlock, toggleDesktopMode]);

  // ⚙️ 回写当前真实设置到上下文镜像（供设置页渲染开关初值）
  useEffect(() => {
    reportBrowserSettings({ adBlockEnabled: isAdBlockEnabled, desktopMode: isDesktopMode });
  }, [isAdBlockEnabled, isDesktopMode, reportBrowserSettings]);

  const handleSaveBookmark = useCallback(() => {
    closeMenu();
    if (!hasNavigated) {
      handleStartPageAddBookmark();
      return;
    }
    haptic.light();
    void saveBookmark(actualLoadedUrl.current, actualLoadedTitle.current);
  }, [closeMenu, hasNavigated, handleStartPageAddBookmark, saveBookmark, actualLoadedUrl, actualLoadedTitle]);

  const handleReload = useCallback(() => {
    webViewRef.current?.reload();
  }, []);

  // 🚀 性能优化：GlassSurface 不再采样 blurTarget，移除包裹 WebView 的多余原生 BlurTargetView 合成层。
  return (
    <View style={[styles.container, { backgroundColor: palette.canvas }]}>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      <View style={styles.container}>
        {hasNavigated ? (
          <View style={styles.webContainer}>
            <Animated.View
              pointerEvents="none"
              style={[styles.progressBarTrack, { top: geometry.top + 48, opacity: progressOpacity, backgroundColor: palette.divider }]}
            >
              <Animated.View style={[styles.progressBarFill, { width: progressWidth, backgroundColor: palette.accent }]} />
            </Animated.View>

            {/* 🎬 续播交接状态条（故障 B4）：让用户明确知道程序正在做什么，
                避免「只看到网页、不知道在自动嗅探 / 匹配 / 失败」。
                ⚠️ 非弹窗式：pointerEvents="none"，不拦截触摸、不遮挡操作。 */}
            {resumeHandoff !== 'idle' && (
              <View
                pointerEvents="none"
                style={[
                  styles.resumeBanner,
                  {
                    top: geometry.top + 52,
                    backgroundColor:
                      resumeHandoff === 'failed'
                        ? 'rgba(255,59,48,0.92)'
                        : resumeHandoff === 'ambiguous'
                          ? 'rgba(255,149,0,0.92)'
                          : 'rgba(0,122,255,0.92)',
                  },
                ]}
              >
                <SemanticIcon name={resumeHandoff === 'sniffing' ? 'sync' : 'circlePlay'} size={14} color="#FFFFFF" />
                <Text style={styles.resumeBannerText} numberOfLines={2}>
                  {resumeHandoff === 'sniffing'
                    ? '正在自动检测视频源…'
                    : resumeHandoff === 'matched'
                      ? '已匹配到上次观看的视频，正在进入影院…'
                      : resumeHandoff === 'ambiguous'
                        ? '检测到多个片源，无法确定上次观看的那一个，可点嗅探按钮重试'
                        : '未自动找到上次的视频，可点嗅探按钮重试'}
                </Text>
              </View>
            )}
            <WebView<unknown>
              key={webViewRenderKey}
              ref={webViewRef}
              source={webSource}
              onContentProcessDidTerminate={handleWebViewProcessTerminated}
              onRenderProcessGone={handleWebViewProcessTerminated}
              style={[styles.webview, Platform.OS !== 'ios' && { marginTop: androidInset }]}
              contentInset={Platform.OS === 'ios' ? iosContentInset : undefined}
              automaticallyAdjustContentInsets={false}
              contentInsetAdjustmentBehavior="never"
              onScroll={Platform.OS !== 'ios' ? onWebScroll : undefined}
              originWhitelist={['https://*', 'about:*']}
              javaScriptEnabled={true}
              // 🔒 M-4：禁止 WebView 读取本地文件系统，阻断 file:// 越权读取沙箱数据
              allowFileAccess={false}
              // 🔒 M-4：禁止 file:// 页面发起跨域请求（Android 上该开关默认可能为 true）
              allowUniversalAccessFromFileURLs={false}
              // 🔒 M-4：禁止 file:// 页面读取其他 file:// 资源
              allowFileAccessFromFileURLs={false}
              setSupportMultipleWindows={false}
              contentMode={isDesktopMode ? 'desktop' : 'mobile'}
              allowsBackForwardNavigationGestures={true}
              injectedJavaScriptBeforeContentLoaded={runBeforeLoad}
              injectedJavaScript={isAdBlockEnabled ? AD_DOM_WATCHER_SCRIPT : undefined}
              onMessage={onMessage}
              onShouldStartLoadWithRequest={handleShouldStartLoad}
              // 🔄 原生下拉刷新 + iOS 弹性滑动
              pullToRefreshEnabled={true}
              bounces={true}
              onNavigationStateChange={handleNavigationStateChange}
              onLoadStart={onNativeLoadStart}
              onLoadProgress={onNativeLoadProgress}
              onLoad={handleLoadFinish}
              onLoadEnd={onNativeLoadEnd}
              allowsInlineMediaPlayback={true}
              mediaPlaybackRequiresUserAction={false}
              scalesPageToFit={isDesktopMode}
              setBuiltInZoomControls={isDesktopMode}
              userAgent={isDesktopMode ? DESKTOP_USER_AGENT : MOBILE_USER_AGENT}
            />
          </View>
        ) : (
          <BrowserStartPage
            dark={isDark}
            bookmarks={bookmarksList}
            history={historyList}
            onOpenUrl={handleStartPageOpenUrl}
            onOpenBookmarks={handleOpenBookmarks}
            onOpenHistory={handleOpenHistory}
            onAddBookmark={handleStartPageAddBookmark}
          />
        )}
      </View>

      {/* 🌐 悬浮玻璃控制层（设计源 117:402 / 114:405 / 164:662）：
          全屏 WebView 之上叠加顶栏（关闭 / 地址 / 设置）与底栏导航工具栏。
          所有状态与业务回调由本页注入，组件本身只负责展示。 */}
      <BrowserGlassChrome
        dark={isDark}
        blurTarget={blurTargetRef}
        addressValue={inputUrl}
        addressInputRef={addressInputRef}
        addingBookmark={addingBookmark}
        onCancelBookmark={cancelBookmarkEntry}
        onAddressChange={setInputUrl}
        onAddressSubmit={submitAddress}
        onReload={handleReload}
        onClose={handleClose}
        onOpenSettings={handleOpenSettings}
        onGoBack={handleGoBack}
        canGoBack={canGoBack}
        onGoForward={handleGoForward}
        canGoForward={canGoForward}
        onSniff={handleSniffPress}
        isSniffing={isSniffing}
        sniffCount={sniffedMediaList.length}
        onOpenMenu={openMenu}
      />

      {/* 🗂️ 浏览器主菜单（历史/书签已拆为独立页，菜单仅保留入口） */}
      {/* 🗂️ 更多菜单悬浮玻璃弹层（设计源 117:508 256×192 r20）：
          仅保留设计源中的 4 项（添加书签 / 浏览历史 / 书签 / 观看历史）。
          电脑版 / 广告拦截位于独立设置页，刷新位于地址栏。 */}
      <BrowserMenuModal
        visible={menuVisible}
        onRequestClose={closeMenu}
        isDark={isDark}
        blurTarget={blurTargetRef}
        onSaveBookmark={handleSaveBookmark}
        onOpenBookmarks={handleOpenBookmarks}
        onOpenHistory={handleOpenHistory}
        onOpenWatchHistory={handleOpenWatchHistory}
      />

      {/* 🎬 视频嗅探悬浮玻璃弹层（设计源 164:662 338×252 r20） */}
      <SniffedMediaModal
        visible={pickerVisible}
        onRequestClose={closePicker}
        isDark={isDark}
        blurTarget={blurTargetRef}
        sniffedMediaList={sniffedMediaList}
        filteredMediaList={filteredMediaList}
        filterFormat={filterFormat}
        onFilterChange={setFilterFormat}
        formatCounts={formatCounts}
        onDetectAgain={handleDetectAgain}
        isSniffing={isSniffing}
        onClear={handleClearSniffedMedia}
        onPlay={handleLaunchCinema}
        onDownload={handleDownloadMediaUrl}
        onCopy={handleCopyMediaUrl}
        onRemove={removeMediaItem}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  webContainer: { flex: 1, position: 'relative', overflow: 'hidden' },
  webview: { flex: 1, backgroundColor: 'transparent' },
  progressBarTrack: { position: 'absolute', top: 0, left: 0, right: 0, height: 2, zIndex: 20, overflow: 'hidden' },
  progressBarFill: { height: 2 },
  // 🎬 续播交接状态条（故障 B4）：悬浮在网页顶部，不拦截触摸
  resumeBanner: {
    position: 'absolute',
    left: 12,
    right: 12,
    zIndex: 30,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
  },
  resumeBannerText: { flex: 1, fontSize: 12, fontWeight: '600', color: '#FFFFFF' },
});
// --- END OF FILE src/app/browser/index.tsx ---
