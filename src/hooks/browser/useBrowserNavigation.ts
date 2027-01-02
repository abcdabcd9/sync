// --- START OF FILE src/hooks/browser/useBrowserNavigation.ts ---
import { useState, useRef, useEffect, useCallback } from 'react';
import type { MutableRefObject } from 'react';
import { Platform, Keyboard, LayoutAnimation, BackHandler } from 'react-native';
import { useFocusEffect, useRouter, useNavigation } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { isSafeUrl } from '../../constants/browser';
// 🧭 TASK-P1.3 R0：URL 决策纯函数（行为与内联实现逐字节等价）
import {
  resolveSubmitTarget,
  rewriteDesktopHost,
  shouldSyncInputUrl,
} from './navigationUrlLogic';

/**
 * 🧭 浏览器导航域 Hook（阶段 5 抽离）
 *
 * 职责：
 *  1. 维护 currentUrl / inputUrl / canGoBack / canGoForward / isDesktopMode
 *  2. handleSubmitUrl：http→https 升级、直链视频跳影院、非 URL 走 Bing 搜索
 *  3. handleGoBack / handleGoForward / handleClose
 *  4. Android 硬件返回键拦截（网页内可回退时消费事件）
 *  5. iOS 原生 Stack 右滑手势与 WKWebView 内部手势解耦
 *  6. toggleDesktopMode：m./wap. ⇄ www. 主机名改写 + 重载
 *  7. onNavigationStateChange：同步导航状态 + 兜底写历史
 *
 * ⚠️ 行为与原 browser.js 内联实现 100% 一致。
 *
 * 🧩 TASK-P1.4 R0：JS → 严格 TypeScript 迁移。
 *    - 仅补充静态类型，不改变任何运行时行为。
 *    - WebView 引用采用「结构最小接口」，只声明本 Hook 实际调用的方法，
 *      避免与 react-native-webview 具体类型耦合，同时保持 ref 语义不变。
 */

/** WebView 引用：仅声明本 Hook 实际使用的方法（结构类型，兼容真实 WebView ref）。 */
export interface BrowserWebViewHandle {
  goBack: () => void;
  goForward: () => void;
  reload: () => void;
  injectJavaScript: (script: string) => void;
}

/** WebView 导航状态（onNavigationStateChange 回调入参）。 */
export interface BrowserNavigationState {
  url: string;
  title?: string;
  loading?: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
}

/** 影院投屏命令（来自 useSyncRoom.emitCommand）。 */
export type EmitCommand = (type: 'PLAY', time?: number, url?: string | null) => void;

/** 影院加载片源（来自 useCinema.loadUrl）。 */
export type LoadUrl = (url: string, pageUrl?: string | null) => void;

/** 写浏览历史（来自 useBrowserHistory.addHistory）。 */
export type AddHistory = (url: string, title?: string | null) => void;

export interface UseBrowserNavigationParams {
  startUrl: string;
  webViewRef: MutableRefObject<BrowserWebViewHandle | null>;
  loadUrl: LoadUrl;
  emitCommand: EmitCommand;
  addHistory: AddHistory;
  closeMenu: () => void;
  onUrlVisited?: (url: string) => void;
}

export interface UseBrowserNavigationResult {
  // 状态
  currentUrl: string;
  inputUrl: string;
  setInputUrl: (url: string) => void;
  canGoBack: boolean;
  canGoForward: boolean;
  isDesktopMode: boolean;
  actualLoadedUrl: MutableRefObject<string | null>;
  actualLoadedTitle: MutableRefObject<string>;
  // 定时器（供影院跳转复用）
  launchTimerRef: MutableRefObject<ReturnType<typeof setTimeout> | null>;
  // 动作
  handleSubmitUrl: () => void;
  handleGoBack: () => void;
  handleGoForward: () => void;
  handleClose: () => void;
  toggleDesktopMode: () => void;
  handleNavigationStateChange: (navState: BrowserNavigationState) => void;
  updateNavigationAvailability: (state: { canGoBack?: boolean; canGoForward?: boolean }) => void;
  loadUrlInWebView: (url: string) => void;
  injectUrl: (url: string, options?: { forceReload?: boolean }) => void;
  resetToStartPage: () => void;
  recordLoadedPage: AddHistory;
  goCinema: (beforeNavigate?: () => boolean | void) => void;
}

export function useBrowserNavigation({
  startUrl,
  webViewRef,
  loadUrl,
  emitCommand,
  addHistory,
  closeMenu,
  onUrlVisited,
}: UseBrowserNavigationParams): UseBrowserNavigationResult {
  const router = useRouter();
  const navigation = useNavigation();

  const [currentUrl, setCurrentUrl] = useState<string>(startUrl);
  const [inputUrl, setInputUrl] = useState<string>(startUrl);
  const [canGoBack, setCanGoBack] = useState<boolean>(false);
  const [canGoForward, setCanGoForward] = useState<boolean>(false);
  const [isDesktopMode, setIsDesktopMode] = useState<boolean>(false);

  // 真实已加载 URL（WebView 回调中读取，避免闭包过期）
  const actualLoadedUrl = useRef<string | null>(null);
  const requestedUrlRef = useRef(startUrl);
  // 🏷️ 当前网页自带标题（WebView navState.title），收藏书签时直接复用，不做任何自定义命名
  const actualLoadedTitle = useRef<string>('');
  // 🔙 Android 返回键回调读取的最新 canGoBack（避免 effect 频繁重订阅）
  const canGoBackRef = useRef<boolean>(canGoBack);
  const canGoForwardRef = useRef<boolean>(canGoForward);

  // Native load/progress events also carry history flags (especially Android).
  // Never invent a history entry or disable both arrows just because an address was submitted.
  const updateNavigationAvailability = useCallback((state: { canGoBack?: boolean; canGoForward?: boolean }) => {
    if (typeof state.canGoBack === 'boolean') {
      canGoBackRef.current = state.canGoBack;
      setCanGoBack(state.canGoBack);
    }
    if (typeof state.canGoForward === 'boolean') {
      canGoForwardRef.current = state.canGoForward;
      setCanGoForward(state.canGoForward);
    }
  }, []);

  // ⏱️ 定时器句柄（卸载时统一清理）
  const submitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const launchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);


  // 🧹 组件卸载：清理定时器
  useEffect(
    () => () => {
      if (submitTimerRef.current) {
        clearTimeout(submitTimerRef.current);
        submitTimerRef.current = null;
      }
      if (launchTimerRef.current) {
        clearTimeout(launchTimerRef.current);
        launchTimerRef.current = null;
      }
    },
    []
  );

  // Toolbar arrows navigate the native WebView only. Close/system back are separate.
  const handleGoBack = useCallback(() => {
    if (!canGoBackRef.current || !webViewRef.current) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    webViewRef.current.goBack();
  }, [webViewRef]);

  const handleGoForward = useCallback(() => {
    if (!canGoForwardRef.current || !webViewRef.current) return;
    webViewRef.current.goForward();
  }, [webViewRef]);

  const handleClose = useCallback(() => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    router.back();
  }, [router]);

  // 📱 安卓系统返回键 / 全面屏返回手势拦截：
  //    仅在浏览器页面处于栈顶聚焦态（useFocusEffect）时拦截，避免进入历史/书签/设置子页后吞噬返回键。
  useFocusEffect(
    useCallback(() => {
      if (Platform.OS !== 'android') return undefined;

      const onHardwareBackPress = (): boolean => {
        if (canGoBackRef.current && webViewRef.current) {
          webViewRef.current.goBack();
          return true;
        }
        return false;
      };

      const subscription = BackHandler.addEventListener('hardwareBackPress', onHardwareBackPress);
      return () => subscription.remove();
    }, [webViewRef]),
  );

  // 🍎 iOS 原生 Stack 右滑手势与 WKWebView 内部前进/后退手势解耦：
  //    网页内可回退时禁用原生 Stack 手势，避免抢占网页内部右滑；
  //    已到首页时恢复原生手势，允许右滑退出浏览器。
  useEffect(() => {
    if (Platform.OS !== 'ios') return;

    navigation.setOptions({ gestureEnabled: !canGoBack });
  }, [canGoBack, navigation]);

  // 🔗 跳转影院（iOS 延迟 150ms，规避原生转场与 WebView 卸载竞争）
  //    使用 push 保留底层 WebView 栈帧，从影院点「换片」返回浏览器时秒回原剧集页零重载
  const goCinema = useCallback((beforeNavigate?: () => boolean | void) => {
    const navigate = () => {
      if (typeof beforeNavigate === 'function' && beforeNavigate() === false) return;
      router.push('/cinema');
    };
    if (Platform.OS === 'ios') {
      if (submitTimerRef.current) clearTimeout(submitTimerRef.current);
      submitTimerRef.current = setTimeout(() => {
        submitTimerRef.current = null;
        navigate();
      }, 150);
    } else {
      navigate();
    }
  }, [router]);

  const resetToStartPage = useCallback(() => {
    actualLoadedUrl.current = null;
    actualLoadedTitle.current = '';
    requestedUrlRef.current = '';
    canGoBackRef.current = false;
    canGoForwardRef.current = false;
    setCurrentUrl('');
    setInputUrl('');
    setCanGoBack(false);
    setCanGoForward(false);
  }, []);

  // A requested URI is not an observed WebView URI. When a SPA changed the native
  // page but the React source URI did not change, assigning the same state is a no-op.
  const injectUrl = useCallback((url: string, { forceReload = false } = {}) => {
    if (!isSafeUrl(url)) return;
    const actual = actualLoadedUrl.current;
    const previous = requestedUrlRef.current;
    setInputUrl(url);
    // Same observed page: no new navigation, hence no new history event.
    // In particular, do not erase usable back/forward flags here.
    if (actual === url && webViewRef.current) {
      if (forceReload) webViewRef.current.reload();
      return;
    }
    requestedUrlRef.current = url;
    if (previous !== url) setCurrentUrl(url);
    else if (actual !== url) {
      // Ordinary top-level navigation only; no media extraction or access changes.
      webViewRef.current?.injectJavaScript(
        'window.location.assign(' + JSON.stringify(url) + '); true;'
      );
    }
  }, [webViewRef]);

  const handleSubmitUrl = useCallback(() => {
    Keyboard.dismiss();
    // 🧭 纯决策：trim / http→https 升级 / 直链视频 / Bing 搜索（见 navigationUrlLogic）
    const decision = resolveSubmitTarget(inputUrl);
    if (decision.kind === 'empty') return;

    if (decision.kind === 'video') {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
      loadUrl(decision.url);
      emitCommand('PLAY', 0, decision.url);
      goCinema();
      return;
    }

    injectUrl(decision.url);
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
  }, [inputUrl, loadUrl, emitCommand, goCinema, injectUrl]);

  // 🖥️ 电脑版 / 移动版切换：改写主机名 + 重载页面让新 UA 生效
  const toggleDesktopMode = useCallback(() => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    const nextMode = !isDesktopMode;
    setIsDesktopMode(nextMode);
    closeMenu();

    const targetUrl = actualLoadedUrl.current;
    if (!targetUrl) return;
    // 🧭 纯决策：仅改写主机名部分（避免误伤 path / query 中的 "://m." 片段）
    const deskUrl = rewriteDesktopHost(targetUrl, nextMode);

    if (deskUrl !== targetUrl) {
      setInputUrl(deskUrl);
      // Do not change source and inject a second navigation at the same time.
      if (webViewRef.current) {
        webViewRef.current.injectJavaScript(
          'window.location.replace(' + JSON.stringify(deskUrl) + '); true;'
        );
      } else {
        requestedUrlRef.current = deskUrl;
        setCurrentUrl(deskUrl);
      }
    } else {
      webViewRef.current?.reload();
    }
  }, [isDesktopMode, closeMenu, webViewRef]);

  const inputUrlRef = useRef(inputUrl);
  useEffect(() => {
    inputUrlRef.current = inputUrl;
  }, [inputUrl]);

  // 🔄 WebView 导航状态同步 + SPA 路由兜底写历史（使用 inputUrlRef 避免每次按键重建回调）
  const handleNavigationStateChange = useCallback(
    (navState: BrowserNavigationState) => {
      updateNavigationAvailability(navState);
      actualLoadedUrl.current = navState.url;
      // 🏷️ 同步网页标题（空标题时保留空串，书签页会退化为只显示网址）
      actualLoadedTitle.current = typeof navState.title === 'string' ? navState.title.trim() : '';
      if (shouldSyncInputUrl(navState.url, inputUrlRef.current)) {
        setInputUrl(navState.url);
      }
      // 🕘 单页应用（SPA）路由切换不会触发 onLoadEnd，这里兜底记录
      if (navState.url && !navState.loading) {
        addHistory(navState.url, navState.title);
        // 🕘 记录上次访问网址（供下次打开浏览器时恢复）
        onUrlVisited?.(navState.url);
      }
    },
    [addHistory, onUrlVisited, updateNavigationAvailability]
  );

  const recordLoadedPage = useCallback((url: string, title?: string | null) => {
    actualLoadedUrl.current = url;
    addHistory(url, title);
  }, [addHistory]);

  // History/bookmark URL injection is the same ordinary navigation operation.
  const loadUrlInWebView = injectUrl;

  return {
    // 状态
    currentUrl,
    inputUrl,
    setInputUrl,
    canGoBack,
    canGoForward,
    isDesktopMode,
    actualLoadedUrl,
    actualLoadedTitle,
    // 定时器（供影院跳转复用）
    launchTimerRef,
    // 动作
    handleSubmitUrl,
    handleGoBack,
    handleGoForward,
    handleClose,
    toggleDesktopMode,
    handleNavigationStateChange,
    updateNavigationAvailability,
    recordLoadedPage,
    loadUrlInWebView,
    injectUrl,
    resetToStartPage,
    goCinema,
  };
}

export default useBrowserNavigation;
// --- END OF FILE src/hooks/browser/useBrowserNavigation.ts ---
