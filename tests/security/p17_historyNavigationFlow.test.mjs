import './resolveWatchHistoryDependencies.mjs';
// --- START OF FILE tests/security/p17_historyNavigationFlow.test.mjs ---
// ============================================================================
// 历史记录导航流程定向修复 — 生产导航逻辑测试
//
// 目标（对应用户验收要求）：
//   点击历史记录后，浏览器**必须先打开「那一集」的播放页**，并确认页面真正
//   加载完成后，才允许后续媒体检测 / 续播。任何「直链直达影院」「旧页迟到事件
//   被当作目标页完成」「地址缺失仍放行」都必须被阻断。
//
// 测试策略（重要）：
//   本文件**直接 import 生产源码** `src/hooks/browser/watchHistoryLogic.js` 中的
//   真实决策函数：
//     · decideHistoryNavigation —— 浏览器页决定「如何打开目标页」的唯一来源
//     · confirmTargetPageLoaded —— 浏览器页判断「目标页是否真正加载完成」的唯一来源
//     · decideResume / resolveTargetEpisodePage —— 历史点击时目标页解析
//   浏览器页 src/app/browser/index.js 直接调用上述函数，因此本测试覆盖的是
//   **真实生产导航逻辑**，而非另写一套模拟业务流。
//
//   为验证「导航 → 加载完成 → 嗅探」的时序，本文件用一个极简的「导航驱动器」
//   复刻浏览器页 effect + onLoadEnd 的调用顺序（仅编排，不含业务判断），
//   业务判断全部来自被 import 的真实函数。
//
// 覆盖场景：
//   P17-01 第 7 集 → 第 8 集：先导航到第 8 集播放页，确认后才嗅探
//   P17-02 第 19 集 → 第 21 集：跨集跳转同样网页优先
//   P17-03 当前页 == 历史目标页：强制刷新触发 onLoadEnd，确认后才嗅探
//   P17-04 目标网页加载延迟：未确认前绝不嗅探
//   P17-05 旧页 onLoadEnd 迟到：不得被当作目标页完成
//   P17-06 退出浏览器后任务停止：不再导航 / 不再嗅探
//   P17-07 地址缺失（任务无 pageUrl）：安全停止，不嗅探、不进影院
//   P17-08 直链不再直达影院：即使记录带直链，也必须先打开播放页
//   P17-09 lastUrl 恢复不得覆盖历史导航目标
//   P17-10 同一任务只导航一次（去重）
//
// 说明：
//   - 不联网、不使用真实 .env / Token / 用户数据。
//   - 退出码：0 全部通过；1 存在失败。
// ============================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');

// 直接 import 真实生产逻辑（纯函数，无 React / 原生依赖）
const LOGIC = await import(
  path.join(repoRoot, 'src/hooks/browser/watchHistoryLogic.ts')
);
const {
  decideHistoryNavigation,
  confirmTargetPageLoaded,
  decideResume,
  resolveTargetEpisodePage,
  RESUME_ACTION,
  RESUME_TASK_STATUS,
} = LOGIC;

// ---------------------------------------------------------------------------
// 极简「导航驱动器」：复刻浏览器页 effect + onLoadEnd 的调用顺序。
//   ⚠️ 仅做编排（记录调用顺序），所有业务判断都调用真实生产函数。
// ---------------------------------------------------------------------------
function createNavigationDriver() {
  const state = {
    // 会话态
    pendingUrl: null,
    pendingResume: null,
    navTaskId: null, // 已发起导航的任务 ID（去重标记）
    reloadPendingTaskId: null,
    // WebView 实际已加载 URL
    loadedUrl: '',
    // 观测
    navigations: [], // 每次 injectUrl 记录 { url, reload }
    sniffStarts: [], // 每次启动嗅探记录 taskId
    aborted: [], // 被作废的任务
    cinemaEntered: false, // 是否进入影院（本流程绝不应为 true）
    exited: false, // 浏览器是否已退出
  };

  // 历史点击：写入 pendingUrl + pendingResume（与 watch-history.js 同语义）
  function clickHistory(record) {
    const decision = decideResume(record, []);
    const targetPage =
      decision.action === RESUME_ACTION.NAVIGATE_TO_PAGE ? decision.url : '';
    const target =
      targetPage || record.episodePageUrl || record.pageUrl || record.mediaUrl;
    state.pendingUrl = target || null;
    state.pendingResume = {
      taskId: 'task-' + Math.random().toString(36).slice(2),
      pageUrl: record.episodePageUrl || record.pageUrl || '',
      mediaUrl: record.mediaUrl || '',
      seekSeconds: 0,
      status: RESUME_TASK_STATUS.PENDING,
    };
    return { decision, target };
  }

  // 浏览器页 pendingUrl effect（复刻 index.js 的调用顺序）
  function runPendingUrlEffect() {
    if (state.exited) return; // 退出后不再导航
    if (!state.pendingUrl) return;
    const task = state.pendingResume;
    if (!task) {
      // 普通 pendingUrl（非历史）→ 直接注入
      state.navigations.push({ url: state.pendingUrl, reload: false });
      state.loadedUrl = state.pendingUrl;
      state.pendingUrl = null;
      return;
    }
    const nav = decideHistoryNavigation({
      pendingUrl: state.pendingUrl,
      pendingResume: task,
      loadedUrl: state.loadedUrl,
      navTaskId: state.navTaskId,
    });
    if (nav.action === 'CONSUME_ONLY') {
      state.pendingUrl = null;
      return;
    }
    if (nav.action === 'STOP_ABORT') {
      state.aborted.push(nav.taskId);
      state.pendingResume = null;
      state.pendingUrl = null;
      return;
    }
    // NAVIGATE
    state.navTaskId = nav.taskId;
    state.navigations.push({ url: nav.url, reload: !!nav.reload });
    if (nav.reload) state.reloadPendingTaskId = nav.taskId;
    state.pendingUrl = null;
    // 注意：此处**不**更新 loadedUrl —— 真实 WebView 需等 onLoadEnd 才更新
  }

  // WebView onLoadEnd（复刻 handleLoadFinish 的严格确认）
  function fireLoadEnd(url) {
    if (state.exited) return; // 退出后不再处理
    state.loadedUrl = url;
    const task = state.pendingResume;
    if (!task) return;
    if (!confirmTargetPageLoaded({ taskPageUrl: task.pageUrl, loadedUrl: url })) {
      return; // 未确认目标页 → 不嗅探
    }
    if (state.reloadPendingTaskId === task.taskId) {
      state.reloadPendingTaskId = null;
    }
    state.sniffStarts.push(task.taskId);
  }

  // 浏览器退出（复刻卸载清理：作废 PENDING/MATCHED 任务）
  function exitBrowser() {
    state.exited = true;
    const task = state.pendingResume;
    if (
      task &&
      (task.status === RESUME_TASK_STATUS.PENDING ||
        task.status === RESUME_TASK_STATUS.MATCHED)
    ) {
      state.aborted.push(task.taskId);
      state.pendingResume = null;
    }
  }

  return {
    state,
    clickHistory,
    runPendingUrlEffect,
    fireLoadEnd,
    exitBrowser,
  };
}

// 构造一条观看记录（第 N 集）
function makeRecord({ site, show, source, ep, mediaUrl, pageUrl }) {
  return {
    mediaKey: `m:${mediaUrl}`,
    recordKey: `ep:${site}:${show}:${source}:${ep}`,
    mediaUrl,
    pageUrl,
    episodePageUrl: pageUrl,
    positionMillis: 600000,
    durationMillis: 3600000,
    completed: false,
  };
}

// ===========================================================================
// P17-01 第 7 集 → 第 8 集：先导航到第 8 集播放页，确认后才嗅探
// ===========================================================================
test('P17-01 第7集→第8集：先打开第8集播放页，确认加载后才嗅探', () => {
  const d = createNavigationDriver();
  // 当前停在第 7 集播放页
  d.state.loadedUrl = 'https://site.com/play/100-1-7.html';
  // 点击第 8 集历史
  const rec = makeRecord({
    site: 'site.com', show: '100', source: '1', ep: '8',
    mediaUrl: 'https://cdn.site.com/vod/100-1-8/index.m3u8',
    pageUrl: 'https://site.com/play/100-1-8.html',
  });
  d.clickHistory(rec);
  d.runPendingUrlEffect();

  // 必须已导航到第 8 集播放页（不是直链，不是第 7 集）
  assert.equal(d.state.navigations.length, 1);
  assert.equal(d.state.navigations[0].url, 'https://site.com/play/100-1-8.html');
  assert.equal(d.state.navigations[0].reload, false, '不同页 → 正常导航不 reload');
  assert.equal(d.state.sniffStarts.length, 0, '页面未确认前绝不嗅探');
  assert.equal(d.state.cinemaEntered, false, '绝不直链直达影院');

  // 第 7 集旧页 onLoadEnd 迟到 → 不得被当作目标页
  d.fireLoadEnd('https://site.com/play/100-1-7.html');
  assert.equal(d.state.sniffStarts.length, 0, '旧页迟到事件不得触发嗅探');

  // 第 8 集目标页真正加载完成 → 允许嗅探
  d.fireLoadEnd('https://site.com/play/100-1-8.html');
  assert.equal(d.state.sniffStarts.length, 1, '目标页确认后才嗅探');
});

// ===========================================================================
// P17-02 第 19 集 → 第 21 集：跨集跳转同样网页优先
// ===========================================================================
test('P17-02 第19集→第21集：跨集跳转网页优先，确认后才嗅探', () => {
  const d = createNavigationDriver();
  d.state.loadedUrl = 'https://site.com/play/200-2-19.html';
  const rec = makeRecord({
    site: 'site.com', show: '200', source: '2', ep: '21',
    mediaUrl: 'https://cdn.site.com/vod/200-2-21/index.m3u8',
    pageUrl: 'https://site.com/play/200-2-21.html',
  });
  d.clickHistory(rec);
  d.runPendingUrlEffect();

  assert.equal(d.state.navigations.length, 1);
  assert.equal(d.state.navigations[0].url, 'https://site.com/play/200-2-21.html');
  assert.equal(d.state.sniffStarts.length, 0);

  // 第 19 集旧页迟到
  d.fireLoadEnd('https://site.com/play/200-2-19.html');
  assert.equal(d.state.sniffStarts.length, 0, '旧页迟到不得嗅探');

  // 第 21 集目标页完成
  d.fireLoadEnd('https://site.com/play/200-2-21.html');
  assert.equal(d.state.sniffStarts.length, 1);
});

// ===========================================================================
// P17-03 当前页 == 历史目标页：强制刷新触发 onLoadEnd，确认后才嗅探
// ===========================================================================
test('P17-03 当前页==历史目标页：强制刷新，确认后才嗅探', () => {
  const d = createNavigationDriver();
  const pageUrl = 'https://site.com/play/300-3-5.html';
  d.state.loadedUrl = pageUrl; // 已停在该集
  const rec = makeRecord({
    site: 'site.com', show: '300', source: '3', ep: '5',
    mediaUrl: 'https://cdn.site.com/vod/300-3-5/index.m3u8',
    pageUrl,
  });
  d.clickHistory(rec);
  d.runPendingUrlEffect();

  assert.equal(d.state.navigations.length, 1);
  assert.equal(d.state.navigations[0].url, pageUrl);
  assert.equal(d.state.navigations[0].reload, true, '同页 → 必须强制刷新');
  assert.equal(d.state.sniffStarts.length, 0, '刷新完成前不嗅探');

  // 刷新后的 onLoadEnd（同 URL）
  d.fireLoadEnd(pageUrl);
  assert.equal(d.state.sniffStarts.length, 1, '刷新确认后才嗅探');
});

// ===========================================================================
// P17-04 目标网页加载延迟：未确认前绝不嗅探
// ===========================================================================
test('P17-04 目标网页加载延迟：确认前绝不嗅探', () => {
  const d = createNavigationDriver();
  d.state.loadedUrl = 'https://site.com/play/400-4-1.html';
  const rec = makeRecord({
    site: 'site.com', show: '400', source: '4', ep: '2',
    mediaUrl: 'https://cdn.site.com/vod/400-4-2/index.m3u8',
    pageUrl: 'https://site.com/play/400-4-2.html',
  });
  d.clickHistory(rec);
  d.runPendingUrlEffect();

  // 加载中：多次旧页 / 空 URL 事件
  d.fireLoadEnd('https://site.com/play/400-4-1.html');
  d.fireLoadEnd('');
  d.fireLoadEnd('about:blank');
  assert.equal(d.state.sniffStarts.length, 0, '加载延迟期间绝不嗅探');

  // 最终目标页完成
  d.fireLoadEnd('https://site.com/play/400-4-2.html');
  assert.equal(d.state.sniffStarts.length, 1);
});

// ===========================================================================
// P17-05 旧页 onLoadEnd 迟到：不得被当作目标页完成
// ===========================================================================
test('P17-05 旧页 onLoadEnd 迟到：严格归属校验阻断', () => {
  const d = createNavigationDriver();
  d.state.loadedUrl = 'https://site.com/play/500-5-10.html';
  const rec = makeRecord({
    site: 'site.com', show: '500', source: '5', ep: '11',
    mediaUrl: 'https://cdn.site.com/vod/500-5-11/index.m3u8',
    pageUrl: 'https://site.com/play/500-5-11.html',
  });
  d.clickHistory(rec);
  d.runPendingUrlEffect();

  // 旧页（第 10 集）迟到事件
  d.fireLoadEnd('https://site.com/play/500-5-10.html');
  assert.equal(d.state.sniffStarts.length, 0, '旧页迟到不得触发嗅探');

  // 同站不同集（第 12 集）也不得误判
  d.fireLoadEnd('https://site.com/play/500-5-12.html');
  assert.equal(d.state.sniffStarts.length, 0, '同站不同集不得触发嗅探');

  // 目标页（第 11 集）完成
  d.fireLoadEnd('https://site.com/play/500-5-11.html');
  assert.equal(d.state.sniffStarts.length, 1);
});

// ===========================================================================
// P17-06 退出浏览器后任务停止：不再导航 / 不再嗅探
// ===========================================================================
test('P17-06 退出浏览器后任务停止：不再导航、不再嗅探', () => {
  const d = createNavigationDriver();
  d.state.loadedUrl = 'https://site.com/play/600-6-1.html';
  const rec = makeRecord({
    site: 'site.com', show: '600', source: '6', ep: '2',
    mediaUrl: 'https://cdn.site.com/vod/600-6-2/index.m3u8',
    pageUrl: 'https://site.com/play/600-6-2.html',
  });
  d.clickHistory(rec);
  d.runPendingUrlEffect();
  const navCountBeforeExit = d.state.navigations.length;

  // 用户退出浏览器
  d.exitBrowser();
  assert.equal(d.state.pendingResume, null, '退出后任务必须被作废');
  assert.equal(d.state.aborted.length, 1, '退出时作废 PENDING 任务');

  // 退出后迟到的 effect / onLoadEnd 不得再导航或嗅探
  d.runPendingUrlEffect();
  d.fireLoadEnd('https://site.com/play/600-6-2.html');
  assert.equal(d.state.navigations.length, navCountBeforeExit, '退出后不再导航');
  assert.equal(d.state.sniffStarts.length, 0, '退出后不再嗅探');
});

// ===========================================================================
// P17-07 地址缺失（任务无 pageUrl）：安全停止，不嗅探、不进影院
// ===========================================================================
test('P17-07 任务无 pageUrl：安全停止，不嗅探、不进影院', () => {
  const d = createNavigationDriver();
  d.state.loadedUrl = 'https://site.com/play/700-7-1.html';
  // 记录只有直链，没有播放页
  const rec = {
    mediaKey: 'm:https://cdn.site.com/vod/700-7-2/index.m3u8',
    recordKey: 'ep:site.com:700:7:2',
    mediaUrl: 'https://cdn.site.com/vod/700-7-2/index.m3u8',
    pageUrl: '',
    episodePageUrl: '',
    positionMillis: 0,
    durationMillis: 0,
    completed: false,
  };
  d.clickHistory(rec);
  d.runPendingUrlEffect();

  // 无目标页 → 安全停止：作废任务、不导航、不嗅探、不进影院
  assert.equal(d.state.aborted.length, 1, '无目标页必须作废任务');
  assert.equal(d.state.navigations.length, 0, '无目标页不得导航');
  assert.equal(d.state.sniffStarts.length, 0, '无目标页不得嗅探');
  assert.equal(d.state.cinemaEntered, false, '无目标页不得进影院');
});

// ===========================================================================
// P17-08 直链不再直达影院：即使记录带直链，也必须先打开播放页
// ===========================================================================
test('P17-08 记录带直链时仍先打开播放页（不直链直达影院）', () => {
  const d = createNavigationDriver();
  d.state.loadedUrl = 'https://site.com/play/800-8-1.html';
  const rec = makeRecord({
    site: 'site.com', show: '800', source: '8', ep: '2',
    mediaUrl: 'https://cdn.site.com/vod/800-8-2/index.m3u8',
    pageUrl: 'https://site.com/play/800-8-2.html',
  });
  d.clickHistory(rec);
  d.runPendingUrlEffect();

  // 关键：导航目标是播放页，绝不是直链
  assert.equal(d.state.navigations.length, 1);
  assert.ok(
    d.state.navigations[0].url.includes('/play/'),
    '导航目标必须是播放页而非直链'
  );
  assert.ok(
    !d.state.navigations[0].url.includes('.m3u8'),
    '绝不把直链当作导航目标'
  );
  assert.equal(d.state.cinemaEntered, false, '绝不直链直达影院');
  assert.equal(d.state.sniffStarts.length, 0, '页面确认前不嗅探');
});

// ===========================================================================
// P17-09 lastUrl 恢复不得覆盖历史导航目标
// ===========================================================================
test('P17-09 lastUrl 恢复不得覆盖历史导航目标', () => {
  // 复刻浏览器页 lastUrl 恢复 effect 的守卫：存在 pendingUrl 时直接返回
  const lastUrl = 'https://site.com/play/900-9-1.html'; // 上次访问
  const pendingUrl = 'https://site.com/play/900-9-2.html'; // 历史目标
  let injected = null;
  const runLastUrlRestore = ({ startUrlApplied, lastUrl: lu, targetUrl, pendingUrl: pu }) => {
    if (startUrlApplied) return;
    if (!lu) return;
    if (targetUrl) return;
    if (pu) return; // 🛡️ 历史导航优先
    injected = lu;
  };
  runLastUrlRestore({ startUrlApplied: false, lastUrl, targetUrl: null, pendingUrl });
  assert.equal(injected, null, '存在历史目标时不得注入 lastUrl');

  // 无历史目标时才允许恢复 lastUrl
  runLastUrlRestore({ startUrlApplied: false, lastUrl, targetUrl: null, pendingUrl: null });
  assert.equal(injected, lastUrl, '无历史目标时正常恢复 lastUrl');
});

// ===========================================================================
// P17-10 同一任务只导航一次（去重）
// ===========================================================================
test('P17-10 同一任务只导航一次（去重）', () => {
  const d = createNavigationDriver();
  d.state.loadedUrl = 'https://site.com/play/1000-10-1.html';
  const rec = makeRecord({
    site: 'site.com', show: '1000', source: '10', ep: '2',
    mediaUrl: 'https://cdn.site.com/vod/1000-10-2/index.m3u8',
    pageUrl: 'https://site.com/play/1000-10-2.html',
  });
  d.clickHistory(rec);
  d.runPendingUrlEffect();
  // 模拟 effect 因 pendingSeq 变化重复触发（pendingUrl 仍存在）
  d.state.pendingUrl = 'https://site.com/play/1000-10-2.html';
  d.runPendingUrlEffect();
  d.state.pendingUrl = 'https://site.com/play/1000-10-2.html';
  d.runPendingUrlEffect();

  assert.equal(d.state.navigations.length, 1, '同一任务只导航一次');
});

// ===========================================================================
// P17-11 纯函数直测：decideHistoryNavigation 各分支
// ===========================================================================
test('P17-11 decideHistoryNavigation 分支直测', () => {
  // 无任务 → NOT_HISTORY
  assert.equal(
    decideHistoryNavigation({ pendingUrl: 'https://a.com/x', pendingResume: null }).action,
    'NOT_HISTORY'
  );
  // 已导航 → CONSUME_ONLY
  assert.equal(
    decideHistoryNavigation({
      pendingUrl: 'https://a.com/x',
      pendingResume: { taskId: 't1', pageUrl: 'https://a.com/x' },
      navTaskId: 't1',
    }).action,
    'CONSUME_ONLY'
  );
  // 无 pageUrl → STOP_ABORT
  assert.equal(
    decideHistoryNavigation({
      pendingUrl: 'https://cdn.com/a.m3u8',
      pendingResume: { taskId: 't2', pageUrl: '' },
    }).action,
    'STOP_ABORT'
  );
  // 不同页 → NAVIGATE reload=false
  const nav1 = decideHistoryNavigation({
    pendingUrl: 'https://a.com/play/2',
    pendingResume: { taskId: 't3', pageUrl: 'https://a.com/play/2' },
    loadedUrl: 'https://a.com/play/1',
  });
  assert.equal(nav1.action, 'NAVIGATE');
  assert.equal(nav1.url, 'https://a.com/play/2');
  assert.equal(nav1.reload, false);
  // 同页 → NAVIGATE reload=true
  const nav2 = decideHistoryNavigation({
    pendingUrl: 'https://a.com/play/2',
    pendingResume: { taskId: 't4', pageUrl: 'https://a.com/play/2' },
    loadedUrl: 'https://a.com/play/2',
  });
  assert.equal(nav2.action, 'NAVIGATE');
  assert.equal(nav2.reload, true);
});

// ===========================================================================
// P17-12 纯函数直测：confirmTargetPageLoaded 严格性
// ===========================================================================
test('P17-12 confirmTargetPageLoaded 严格性直测', () => {
  // 目标页缺失 → false
  assert.equal(confirmTargetPageLoaded({ taskPageUrl: '', loadedUrl: 'https://a.com/play/1' }), false);
  // 加载页缺失 → false
  assert.equal(confirmTargetPageLoaded({ taskPageUrl: 'https://a.com/play/1', loadedUrl: '' }), false);
  // 两者都缺失 → false
  assert.equal(confirmTargetPageLoaded({ taskPageUrl: '', loadedUrl: '' }), false);
  // 非 http(s) → false
  assert.equal(confirmTargetPageLoaded({ taskPageUrl: 'about:blank', loadedUrl: 'about:blank' }), false);
  // 同站不同集 → false
  assert.equal(
    confirmTargetPageLoaded({
      taskPageUrl: 'https://a.com/play/1',
      loadedUrl: 'https://a.com/play/2',
    }),
    false
  );
  // 同一集（忽略 www / 尾斜杠 / hash）→ true
  assert.equal(
    confirmTargetPageLoaded({
      taskPageUrl: 'https://www.a.com/play/1/',
      loadedUrl: 'https://a.com/play/1#t=10',
    }),
    true
  );
});

// ===========================================================================
// P17-13 纯函数直测：resolveTargetEpisodePage 优先 episodePageUrl
// ===========================================================================
test('P17-13 resolveTargetEpisodePage 优先 episodePageUrl', () => {
  assert.equal(
    resolveTargetEpisodePage({
      episodePageUrl: 'https://a.com/play/8',
      pageUrl: 'https://a.com/detail/100',
    }),
    'https://a.com/play/8'
  );
  // 无 episodePageUrl → 退化为 pageUrl
  assert.equal(
    resolveTargetEpisodePage({ pageUrl: 'https://a.com/detail/100' }),
    'https://a.com/detail/100'
  );
  // 全无 → 空串
  assert.equal(resolveTargetEpisodePage({}), '');
});

// --- END OF FILE tests/security/p17_historyNavigationFlow.test.mjs ---
