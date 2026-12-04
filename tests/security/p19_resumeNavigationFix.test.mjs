import './resolveWatchHistoryDependencies.mjs';
// --- START OF FILE tests/security/p19_resumeNavigationFix.test.mjs ---
// ============================================================================
// Phase 5 — 历史导航与断点续播定向修复 · 生产逻辑测试
//
// 真机故障（已由用户更正）：
//   历史记录**不会消失**（保存 / 展示正常）。仅剩两个故障：
//     ① 点击历史记录未严格执行「先打开对应集网页」流程；
//     ② 成功进入影院后，未自动恢复上次保存的播放位置。
//
// 测试策略（重要）：
//   本文件**直接 import 生产源码** `src/hooks/browser/watchHistoryLogic.js`
//   中的真实纯函数，覆盖真实生产判定，而非另写一套模拟：
//     · resolveHistoryNavigationTarget —— 历史点击「应导航到哪个 URL」的唯一来源
//       （watch-history.js 的 handleResume 直接调用它）
//     · decideResumeSeekOutcome —— 影院页 seek「是否成功 / 是否重试 / 是否放弃」
//       的唯一来源（cinema.js 的 applySeek 直接调用它）
//     · resolveResumeSeconds / millisToSeconds —— 历史时间传递与 ms→s 换算
//     · isResumeTargetCurrent / isPendingResumeMatch —— 任务交接身份核验
//
// 覆盖场景：
//   P19-01 历史导航：有 episodePageUrl → 导航到该集播放页
//   P19-02 历史导航：仅有 pageUrl → 导航到 pageUrl
//   P19-03 历史导航：decisionUrl 优先（NAVIGATE_TO_PAGE 解析出的目标集）
//   P19-04 历史导航：仅有 mediaUrl 直链 → 返回空串（绝不直链直达）
//   P19-05 历史导航：空记录 / 非法记录 → 返回空串
//   P19-06 历史导航：非 http(s) 目标 → 跳过，回退到下一个合法播放页
//   P19-07 时间传递：positionMillis=1395000 → seekSeconds=1395（23:15）
//   P19-08 时间传递：positionMillis 缺失 / 非法 → 0（从头播）
//   P19-09 时间传递：接近片尾 / 已看完 → 0（不续播）
//   P19-10 seek 判定：位置到位（容差内）→ APPLIED
//   P19-11 seek 判定：位置被重置为 0 → RETRY（未耗尽）
//   P19-12 seek 判定：重试耗尽仍失败 → ABORTED
//   P19-13 seek 判定：赋值抛异常（seekOk=false）→ 不 APPLIED
//   P19-14 seek 判定：目标 <= 0 → APPLIED（无需 seek）
//   P19-15 任务交接：身份一致 → isResumeTargetCurrent=true（允许 seek）
//   P19-16 任务交接：仅 pageUrl 相同但 recordKey 不同 → false（拒绝）
//   P19-17 端到端：历史点击 → 导航目标 → 任务 → seek 恢复 1395s（真实函数串联）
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
  resolveHistoryNavigationTarget,
  decideResumeSeekOutcome,
  RESUME_SEEK_RESULT,
  resolveResumeSeconds,
  millisToSeconds,
  isResumeTargetCurrent,
  isPendingResumeMatch,
  buildRecordKey,
  buildMediaKey,
} = LOGIC;

// ---------------------------------------------------------------------------
// 测试夹具（全部为脱敏 / 示例地址，不含真实凭证）
// ---------------------------------------------------------------------------
const EP_PAGE = 'https://example.com/play/123-1-8.html';
const EP_PAGE_ALT = 'https://example.com/play/123-1-21.html';
const MEDIA_URL = 'https://cdn.example.com/hls/123-1-8/index.m3u8';

const makeRecord = (over = {}) => ({
  recordKey: 'ep:example.com:123:src:8',
  mediaKey: 'm:https://cdn.example.com/hls/123-1-8/index.m3u8',
  episodePageUrl: EP_PAGE,
  pageUrl: EP_PAGE,
  mediaUrl: MEDIA_URL,
  positionMillis: 1395000, // 23:15
  durationMillis: 2700000, // 45:00
  completed: false,
  ...over,
});

// ===========================================================================
// 一、历史导航目标解析（Fault ①）
// ===========================================================================
test('P19-01 历史导航：有 episodePageUrl → 导航到该集播放页', () => {
  const target = resolveHistoryNavigationTarget({ record: makeRecord() });
  assert.equal(target, EP_PAGE);
});

test('P19-02 历史导航：仅有 pageUrl → 导航到 pageUrl', () => {
  const target = resolveHistoryNavigationTarget({
    record: makeRecord({ episodePageUrl: '', pageUrl: EP_PAGE_ALT }),
  });
  assert.equal(target, EP_PAGE_ALT);
});

test('P19-03 历史导航：decisionUrl 优先（NAVIGATE_TO_PAGE 解析出的目标集）', () => {
  const target = resolveHistoryNavigationTarget({
    record: makeRecord(),
    decisionUrl: EP_PAGE_ALT,
  });
  assert.equal(target, EP_PAGE_ALT);
});

test('P19-04 历史导航：仅有 mediaUrl 直链 → 返回空串（绝不直链直达）', () => {
  const target = resolveHistoryNavigationTarget({
    record: makeRecord({ episodePageUrl: '', pageUrl: '' }),
  });
  assert.equal(target, '', '无播放页时绝不能把 mediaUrl 当作导航目标');
});

test('P19-05 历史导航：空记录 / 非法记录 → 返回空串', () => {
  assert.equal(resolveHistoryNavigationTarget({ record: null }), '');
  assert.equal(resolveHistoryNavigationTarget({ record: undefined }), '');
  assert.equal(resolveHistoryNavigationTarget({}), '');
  assert.equal(resolveHistoryNavigationTarget(), '');
});

test('P19-06 历史导航：非 http(s) 目标 → 跳过，回退到下一个合法播放页', () => {
  const target = resolveHistoryNavigationTarget({
    record: makeRecord({ episodePageUrl: 'javascript:alert(1)', pageUrl: EP_PAGE_ALT }),
  });
  assert.equal(target, EP_PAGE_ALT, '非法协议应被跳过，回退到合法播放页');
});

// ===========================================================================
// 二、历史时间传递与 ms→s 换算（Fault ② 前置条件）
// ===========================================================================
test('P19-07 时间传递：positionMillis=1395000 → seekSeconds=1395（23:15）', () => {
  const rec = makeRecord({ positionMillis: 1395000 });
  assert.equal(millisToSeconds(1395000), 1395);
  assert.equal(resolveResumeSeconds(rec), 1395);
});

test('P19-08 时间传递：positionMillis 缺失 / 非法 → 0（从头播）', () => {
  assert.equal(resolveResumeSeconds(makeRecord({ positionMillis: 0 })), 0);
  assert.equal(resolveResumeSeconds(makeRecord({ positionMillis: NaN })), 0);
  assert.equal(resolveResumeSeconds(makeRecord({ positionMillis: -100 })), 0);
  assert.equal(resolveResumeSeconds(makeRecord({ positionMillis: undefined })), 0);
});

test('P19-09 时间传递：接近片尾 / 已看完 → 0（不续播）', () => {
  // 距片尾 < 15s → 视为看完
  assert.equal(
    resolveResumeSeconds(makeRecord({ positionMillis: 2690000, durationMillis: 2700000 })),
    0
  );
  // completed=true → 不续播
  assert.equal(resolveResumeSeconds(makeRecord({ completed: true })), 0);
});

// ===========================================================================
// 三、seek 结果判定（Fault ② 核心：位置被重置为 0 的检测与重试）
// ===========================================================================
test('P19-10 seek 判定：位置到位（容差内）→ APPLIED', () => {
  const r = decideResumeSeekOutcome({
    seekSeconds: 1395,
    actualSeconds: 1395.4,
    seekOk: true,
    attempt: 1,
  });
  assert.equal(r, RESUME_SEEK_RESULT.APPLIED);
});

test('P19-11 seek 判定：位置被重置为 0 → RETRY（未耗尽）', () => {
  const r = decideResumeSeekOutcome({
    seekSeconds: 1395,
    actualSeconds: 0,
    seekOk: true,
    attempt: 1,
    maxAttempts: 6,
  });
  assert.equal(r, RESUME_SEEK_RESULT.RETRY, '赋值未抛异常但位置为 0，必须重试而非误判成功');
});

test('P19-12 seek 判定：重试耗尽仍失败 → ABORTED', () => {
  const r = decideResumeSeekOutcome({
    seekSeconds: 1395,
    actualSeconds: 0,
    seekOk: true,
    attempt: 6,
    maxAttempts: 6,
  });
  assert.equal(r, RESUME_SEEK_RESULT.ABORTED);
});

test('P19-13 seek 判定：赋值抛异常（seekOk=false）→ 不 APPLIED', () => {
  const r = decideResumeSeekOutcome({
    seekSeconds: 1395,
    actualSeconds: 1395,
    seekOk: false,
    attempt: 1,
    maxAttempts: 6,
  });
  assert.notEqual(r, RESUME_SEEK_RESULT.APPLIED, '赋值失败绝不能判定为成功');
  assert.equal(r, RESUME_SEEK_RESULT.RETRY);
});

test('P19-14 seek 判定：目标 <= 0 → APPLIED（无需 seek）', () => {
  assert.equal(
    decideResumeSeekOutcome({ seekSeconds: 0, actualSeconds: 0, seekOk: true, attempt: 1 }),
    RESUME_SEEK_RESULT.APPLIED
  );
  assert.equal(
    decideResumeSeekOutcome({ seekSeconds: -5, actualSeconds: 0, seekOk: true, attempt: 1 }),
    RESUME_SEEK_RESULT.APPLIED
  );
});

// ===========================================================================
// 四、任务交接身份核验（确保 seek 只在「同一集」执行）
// ===========================================================================
test('P19-15 任务交接：身份一致 → isResumeTargetCurrent=true（允许 seek）', () => {
  const task = {
    recordKey: 'ep:example.com:123:src:8',
    mediaKey: 'm:https://cdn.example.com/hls/123-1-8/index.m3u8',
    pageUrl: EP_PAGE,
  };
  const current = {
    recordKey: buildRecordKey({ mediaUrl: MEDIA_URL, pageUrl: EP_PAGE }),
    mediaKey: buildMediaKey({ mediaUrl: MEDIA_URL, pageUrl: EP_PAGE }),
    mediaUrl: MEDIA_URL,
    pageUrl: EP_PAGE,
  };
  assert.equal(isResumeTargetCurrent(task, current), true);
});

test('P19-16 任务交接：仅 pageUrl 相同但 recordKey 不同 → false（拒绝）', () => {
  const task = {
    recordKey: 'ep:example.com:123:src:8',
    mediaKey: 'm:https://cdn.example.com/hls/123-1-8/index.m3u8',
    pageUrl: EP_PAGE,
  };
  // 同一播放页，但实际加载的是另一集（不同 recordKey）
  const current = {
    recordKey: 'ep:example.com:123:src:9',
    mediaKey: 'm:https://cdn.example.com/hls/123-1-9/index.m3u8',
    mediaUrl: 'https://cdn.example.com/hls/123-1-9/index.m3u8',
    pageUrl: EP_PAGE,
  };
  assert.equal(isResumeTargetCurrent(task, current), false);
});

// ===========================================================================
// 五、端到端：历史点击 → 导航目标 → 任务 → seek 恢复（真实函数串联）
// ===========================================================================
test('P19-17 端到端：历史点击 → 导航目标 → 任务 → seek 恢复 1395s', () => {
  const record = makeRecord({ positionMillis: 1395000 });

  // ① 历史导航目标：必须是播放页（不是直链）
  const navTarget = resolveHistoryNavigationTarget({ record });
  assert.equal(navTarget, EP_PAGE);

  // ② 任务携带的 seekSeconds：1395000ms → 1395s
  const seekSeconds = resolveResumeSeconds(record);
  assert.equal(seekSeconds, 1395);

  // ③ 影院页身份核验：当前媒体与任务一致
  const task = {
    recordKey: record.recordKey,
    mediaKey: record.mediaKey,
    pageUrl: record.episodePageUrl,
  };
  const current = {
    recordKey: buildRecordKey({ mediaUrl: MEDIA_URL, pageUrl: EP_PAGE }),
    mediaKey: buildMediaKey({ mediaUrl: MEDIA_URL, pageUrl: EP_PAGE }),
    mediaUrl: MEDIA_URL,
    pageUrl: EP_PAGE,
  };
  assert.equal(isResumeTargetCurrent(task, current), true);

  // ④ 首次 seek 被 replaceAsync/play 重置为 0 → 必须 RETRY（不误判成功）
  const firstTry = decideResumeSeekOutcome({
    seekSeconds,
    actualSeconds: 0,
    seekOk: true,
    attempt: 1,
    maxAttempts: 6,
  });
  assert.equal(firstTry, RESUME_SEEK_RESULT.RETRY);

  // ⑤ 重试后位置真正到位 → APPLIED（任务消费，续播成功）
  const secondTry = decideResumeSeekOutcome({
    seekSeconds,
    actualSeconds: 1395.2,
    seekOk: true,
    attempt: 2,
    maxAttempts: 6,
  });
  assert.equal(secondTry, RESUME_SEEK_RESULT.APPLIED);

  // ⑥ 任务交接匹配（pendingResume ↔ 嗅探命中）也应成立
  const pending = { recordKey: record.recordKey, mediaKey: record.mediaKey, pageUrl: EP_PAGE };
  const found = {
    recordKey: buildRecordKey({ mediaUrl: MEDIA_URL, pageUrl: EP_PAGE }),
    mediaKey: buildMediaKey({ mediaUrl: MEDIA_URL, pageUrl: EP_PAGE }),
    mediaUrl: MEDIA_URL,
    pageUrl: EP_PAGE,
  };
  assert.equal(isPendingResumeMatch(pending, found), true);
});

// --- END OF FILE tests/security/p19_resumeNavigationFix.test.mjs ---
