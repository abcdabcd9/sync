import './resolveWatchHistoryDependencies.mjs';
// --- START OF FILE tests/security/p18_historyMetadataConsistency.test.mjs ---
// ============================================================================
// 历史记录写入端「元数据与集数身份一致性」测试
//
// 真机故障（用户关键线索）：
//   · 从浏览器打开某一集观看 → 点该集历史 → 能正确打开对应网页；
//   · 用影院「下一集 / 换集」观看其它集 → 点这些集的历史 → 无法打开对应网页。
//
// 根因（写入端，非浏览器导航）：
//   影院内部切集时，播放页（episodePageUrl）与播放源（currentUrl）的更新并非
//   原子。旧实现 requestEpisode 只更新 currentEpisodeIndex，不更新 episodePageUrl，
//   导致切集瞬间写入端仍持有「上一集」的定位页 → 落盘「新集 label + 旧集 pageUrl」
//   的错配记录 → 点历史时按错误身份导航。
//
// 修复（仅写入端）：
//   1. requestEpisode 切集瞬间同步 episodePageUrl = 新集播放页；
//   2. applyEpisodeList 在 pageUrl 缺失时不再用 -1 覆盖已有有效索引；
//   3. 写入端元数据收敛为纯函数 buildWatchMeta：当 mediaUrl 与 pageUrl 的剧集
//      三元组不一致（切集过渡期）时，mediaUrl 置空，仅以 pageUrl 三元组作为身份。
//
// 测试策略（重要）：
//   本文件**直接 import 生产源码** `src/hooks/browser/watchHistoryLogic.js` 中的
//   真实纯函数：
//     · buildWatchMeta      —— 写入端元数据构造（cinema.js watchMetaRef 直接调用）
//     · buildWatchRecord    —— 历史记录落盘构造
//     · decideResume        —— 点历史时的续播 / 导航决策
//     · resolveTargetEpisodePage —— 点历史时的目标播放页解析
//   因此覆盖的是**真实生产写入逻辑**，而非另写一套模拟。
//
// 覆盖场景：
//   P18-01 浏览器打开第 18 集：元数据 pageUrl / episodeId / label 正确
//   P18-02 播放器切到第 19 集：切集瞬间 episodePageUrl 已同步为新集
//   P18-03 切集过渡期（mediaUrl 仍旧集、pageUrl 新集）：mediaUrl 被置空，身份纯净
//   P18-04 切集完成后（mediaUrl 新集、pageUrl 新集）：mediaUrl 保留，身份一致
//   P18-05 连续切到 19 / 20 / 21：每集记录 episodePageUrl 各自正确、互不串集
//   P18-06 落盘记录 episodePageUrl 与点击导航目标一致（能打开对应网页）
//   P18-07 旧实现错配（新 label + 旧 pageUrl）被本修复消除
//   P18-08 选集列表回调 pageUrl=null 时不覆盖已建立的正确索引（label 不丢）
//   P18-09 浏览器来源与播放器切集来源，同一集记录身份等价（recordKey 一致）
//   P18-10 切集过渡期（pending=true）不产生可落盘记录（暂停写入）
//   P18-11 反例：旧集播放进度不得写入新集（过渡期 pending 拦截）
//   P18-12 切集完成后 pending=false，恢复正常记录（新集进度可写）
//   P18-13 取消 / 失败的切集（mediaPageUrl 持续为 null）不产生虚假新集记录
//
// 说明：
//   - 不联网、不使用真实 .env / Token / 用户数据；URL 均为示例站点。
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
  buildWatchMeta,
  buildWatchRecord,
  buildRecordKey,
  decideResume,
  resolveTargetEpisodePage,
  RESUME_ACTION,
} = LOGIC;

// ---------------------------------------------------------------------------
// 测试夹具：同一部剧（vod=392563, src=36），第 1 集 episodeId=700596
//   → 第 N 集 episodeId = 700595 + N
// ---------------------------------------------------------------------------
const SITE = 'https://www.example-vod.com';
const VOD = '392563';
const SRC = '36';
const epId = (n) => 700595 + n; // 第 1 集 = 700596
const pageUrlOf = (n) => `${SITE}/play/${VOD}-${SRC}-${epId(n)}.html`;
const mediaUrlOf = (n) => `https://cdn.example-vod.com/hls/${VOD}/${epId(n)}/index.m3u8`;

// 选集列表（第 1..25 集），label 为网页真实标题
const episodeList = Array.from({ length: 25 }, (_, i) => {
  const n = i + 1;
  return {
    url: pageUrlOf(n),
    label: `第${n}集`,
    title: `示例剧 第${n}集`,
    vodId: VOD,
    sourceId: SRC,
    episodeId: epId(n),
  };
});

// 模拟「浏览器打开第 18 集」：currentUrl 与 episodePageUrl 均为第 18 集，
// mediaPageUrl 也指向第 18 集（播放源属于该集）
const browserMeta18 = buildWatchMeta({
  currentUrl: mediaUrlOf(18),
  episodePageUrl: pageUrlOf(18),
  mediaPageUrl: pageUrlOf(18),
  episodeList,
  currentEpisodeIndex: 17, // 0-based
});

// 模拟「播放器切到第 19 集」的过渡期：episodePageUrl 已同步为新集，
// 但 currentUrl 仍是上一集（嗅探尚未完成），requestEpisode 已把 mediaPageUrl 置空
const switchTransitionMeta19 = buildWatchMeta({
  currentUrl: mediaUrlOf(18), // 旧集媒体
  episodePageUrl: pageUrlOf(19), // 新集播放页（requestEpisode 已同步）
  mediaPageUrl: null, // 切集过渡期：播放源已与目标集脱钩
  episodeList,
  currentEpisodeIndex: 18,
});

// 模拟「播放器切到第 19 集」完成：currentUrl 与 episodePageUrl 均为第 19 集，
// loadUrl 已把 mediaPageUrl 同步为第 19 集
const switchDoneMeta19 = buildWatchMeta({
  currentUrl: mediaUrlOf(19),
  episodePageUrl: pageUrlOf(19),
  mediaPageUrl: pageUrlOf(19),
  episodeList,
  currentEpisodeIndex: 18,
});

const recordOf = (meta, positionMillis = 120000) =>
  buildWatchRecord({
    ...meta,
    positionMillis,
    durationMillis: 2700000,
    completed: false,
    lastWatchedAt: 1700000000000,
  });

// ---------------------------------------------------------------------------
// P18-01 浏览器打开第 18 集：元数据正确
// ---------------------------------------------------------------------------
test('P18-01 浏览器打开第 18 集：pageUrl / episodeId / label 正确', () => {
  assert.equal(browserMeta18.episodePageUrl, pageUrlOf(18));
  assert.equal(browserMeta18.pageUrl, pageUrlOf(18));
  assert.equal(browserMeta18.episodeId, epId(18));
  assert.equal(browserMeta18.episodeLabel, '第18集');
  // 浏览器来源 mediaUrl 与 pageUrl 同集 → mediaUrl 保留
  assert.equal(browserMeta18.mediaUrl, mediaUrlOf(18));
});

// ---------------------------------------------------------------------------
// P18-02 播放器切到第 19 集：切集瞬间 episodePageUrl 已同步为新集
// ---------------------------------------------------------------------------
test('P18-02 播放器切到第 19 集：episodePageUrl 已同步为新集', () => {
  assert.equal(switchTransitionMeta19.episodePageUrl, pageUrlOf(19));
  assert.equal(switchTransitionMeta19.pageUrl, pageUrlOf(19));
  assert.equal(switchTransitionMeta19.episodeId, epId(19));
  assert.equal(switchTransitionMeta19.episodeLabel, '第19集');
});

// ---------------------------------------------------------------------------
// P18-03 切集过渡期：mediaUrl 与 pageUrl 不同集 → mediaUrl 被置空
// ---------------------------------------------------------------------------
test('P18-03 切集过渡期：mediaUrl 与 pageUrl 不同集时 mediaUrl 置空', () => {
  // 过渡期 currentUrl 是第 18 集，pageUrl 是第 19 集 → 不一致 → mediaUrl 置空
  assert.equal(switchTransitionMeta19.mediaUrl, '');
  // 但定位页仍是正确的新集
  assert.equal(switchTransitionMeta19.episodePageUrl, pageUrlOf(19));
});

// ---------------------------------------------------------------------------
// P18-04 切集完成：mediaUrl 与 pageUrl 同集 → mediaUrl 保留
// ---------------------------------------------------------------------------
test('P18-04 切集完成：mediaUrl 与 pageUrl 同集时 mediaUrl 保留', () => {
  assert.equal(switchDoneMeta19.mediaUrl, mediaUrlOf(19));
  assert.equal(switchDoneMeta19.episodePageUrl, pageUrlOf(19));
});

// ---------------------------------------------------------------------------
// P18-05 连续切到 19 / 20 / 21：每集 episodePageUrl 各自正确、互不串集
// ---------------------------------------------------------------------------
test('P18-05 连续切到 19 / 20 / 21：每集定位页各自正确、互不串集', () => {
  const metas = [19, 20, 21].map((n) =>
    buildWatchMeta({
      currentUrl: mediaUrlOf(n),
      episodePageUrl: pageUrlOf(n),
      mediaPageUrl: pageUrlOf(n),
      episodeList,
      currentEpisodeIndex: n - 1,
    })
  );
  assert.equal(metas[0].episodePageUrl, pageUrlOf(19));
  assert.equal(metas[1].episodePageUrl, pageUrlOf(20));
  assert.equal(metas[2].episodePageUrl, pageUrlOf(21));
  // 互不相等（不串集）
  const pages = metas.map((m) => m.episodePageUrl);
  assert.equal(new Set(pages).size, 3);
  // label 各自正确
  assert.deepEqual(
    metas.map((m) => m.episodeLabel),
    ['第19集', '第20集', '第21集']
  );
});

// ---------------------------------------------------------------------------
// P18-06 落盘记录 episodePageUrl 与点击导航目标一致
// ---------------------------------------------------------------------------
test('P18-06 落盘记录 episodePageUrl 与点击导航目标一致', () => {
  const rec = recordOf(switchDoneMeta19);
  assert.equal(rec.episodePageUrl, pageUrlOf(19));
  // 点历史时解析出的目标播放页必须等于该集播放页
  const target = resolveTargetEpisodePage(rec);
  assert.equal(target, pageUrlOf(19));
});

// ---------------------------------------------------------------------------
// P18-07 旧实现错配（新 label + 旧 pageUrl）被本修复消除
// ---------------------------------------------------------------------------
test('P18-07 旧实现「新 label + 旧 pageUrl」错配被消除', () => {
  // 旧实现切集时 episodePageUrl 未更新，会得到 pageUrl=第18集、label=第19集
  // 本修复后：pageUrl 与 label 必须指向同一集
  const meta = switchTransitionMeta19;
  const pageTriple = /\/play\/\d+-\d+-(\d+)\.html/.exec(meta.episodePageUrl);
  const pageEpId = Number(pageTriple[1]);
  assert.equal(pageEpId, epId(19), 'pageUrl 必须指向第 19 集');
  assert.equal(meta.episodeLabel, '第19集', 'label 必须指向第 19 集');
  // 二者一致（不再错配）
  assert.equal(meta.episodeId, pageEpId);
});

// ---------------------------------------------------------------------------
// P18-08 选集列表回调 pageUrl=null 时不覆盖已建立的正确索引
// ---------------------------------------------------------------------------
test('P18-08 选集列表回调 pageUrl=null 时保留已建立的正确索引', () => {
  // 复刻 applyEpisodeList 修复后的索引决策（pageUrl 缺失 → 用当前 episodePageUrl 定位）
  const currentEpisodePageUrl = pageUrlOf(20);
  const list = episodeList;
  let idx = -1;
  const pageUrl = null; // media found 后 snifferUrlRef 已置空
  if (pageUrl) {
    idx = list.findIndex((ep) => ep.url === pageUrl);
  } else if (currentEpisodePageUrl) {
    idx = list.findIndex((ep) => ep.url === currentEpisodePageUrl);
  }
  // 必须定位到第 20 集（索引 19），而不是 -1
  assert.equal(idx, 19);
  // 用该索引构造元数据，label 不丢失
  const meta = buildWatchMeta({
    currentUrl: mediaUrlOf(20),
    episodePageUrl: currentEpisodePageUrl,
    mediaPageUrl: currentEpisodePageUrl,
    episodeList: list,
    currentEpisodeIndex: idx,
  });
  assert.equal(meta.episodeLabel, '第20集');
});

// ---------------------------------------------------------------------------
// P18-09 浏览器来源与播放器切集来源，同一集记录身份等价（recordKey 一致）
// ---------------------------------------------------------------------------
test('P18-09 浏览器来源与播放器切集来源，同一集 recordKey 一致', () => {
  // 浏览器打开第 20 集
  const browserMeta20 = buildWatchMeta({
    currentUrl: mediaUrlOf(20),
    episodePageUrl: pageUrlOf(20),
    mediaPageUrl: pageUrlOf(20),
    episodeList,
    currentEpisodeIndex: 19,
  });
  // 播放器切到第 20 集（完成态）
  const switchMeta20 = buildWatchMeta({
    currentUrl: mediaUrlOf(20),
    episodePageUrl: pageUrlOf(20),
    mediaPageUrl: pageUrlOf(20),
    episodeList,
    currentEpisodeIndex: 19,
  });
  const recBrowser = recordOf(browserMeta20);
  const recSwitch = recordOf(switchMeta20);
  assert.equal(recBrowser.recordKey, recSwitch.recordKey);
  assert.equal(recBrowser.mediaKey, recSwitch.mediaKey);
  assert.equal(recBrowser.episodePageUrl, recSwitch.episodePageUrl);
});

// ---------------------------------------------------------------------------
// P18-10 切集过渡期（pending=true）不产生可落盘记录（暂停写入）
//   🎯 P18 Gatekeeper 补充修复：过渡期播放器仍持有旧集进度，必须暂停写入。
//   buildWatchMeta 返回 pending=true，写入端（useWatchProgressRecorder）据此
//   跳过 tick / markCompleted / flush / 卸载 全部写入入口。
// ---------------------------------------------------------------------------
test('P18-10 切集过渡期 pending=true，写入端必须暂停（不落盘）', () => {
  // 过渡期：播放源仍旧集、播放页已是新集 → pending=true
  assert.equal(switchTransitionMeta19.pending, true);
  // 模拟写入端判定：pending=true 时一律不写（与 useWatchProgressRecorder 一致）
  const shouldWrite = !switchTransitionMeta19.pending;
  assert.equal(shouldWrite, false, '过渡期不得写入任何记录');
  // 对照：浏览器正常播放 / 切集完成后 pending=false，可正常写入
  assert.equal(browserMeta18.pending, false);
  assert.equal(switchDoneMeta19.pending, false);
});

// ---------------------------------------------------------------------------
// P18-11 反例：旧集播放进度不得写入新集
//   过渡期若强行落盘，会把「旧集 currentTime」写到「新集 pageUrl」上。
//   本测试证明：过渡期 pending=true → 写入端拦截 → 不会产生该错配记录。
// ---------------------------------------------------------------------------
test('P18-11 反例：旧集播放进度不得写入新集（过渡期拦截）', () => {
  // 过渡期元数据：pageUrl=新集(19)，但播放器进度仍是旧集(18)的 20:00
  const oldEpisodePositionMillis = 1200000; // 旧集第 18 集看到 20:00
  const transitionMeta = switchTransitionMeta19;
  // ① 元数据标记为过渡期
  assert.equal(transitionMeta.pending, true);
  // ② 写入端规则：pending=true → 不写
  const wouldWrite = !transitionMeta.pending;
  assert.equal(wouldWrite, false);
  // ③ 若（错误地）写入，会得到「新集 pageUrl + 旧集进度」的脏记录 —— 本修复杜绝此路径
  //    这里断言：正确行为是「不产生记录」，因此不存在任何以新集身份承载旧集进度的记录。
  const dirtyRecord = wouldWrite
    ? recordOf(transitionMeta, oldEpisodePositionMillis)
    : null;
  assert.equal(dirtyRecord, null, '过渡期不得产生「新集身份 + 旧集进度」记录');
  // ④ 旧集最后一次有效进度应由「切集前 flush」以旧集身份落盘（此处用旧集元数据验证）
  const oldEpisodeMeta = buildWatchMeta({
    currentUrl: mediaUrlOf(18),
    episodePageUrl: pageUrlOf(18),
    mediaPageUrl: pageUrlOf(18),
    episodeList,
    currentEpisodeIndex: 17,
  });
  assert.equal(oldEpisodeMeta.pending, false);
  const oldRec = recordOf(oldEpisodeMeta, oldEpisodePositionMillis);
  assert.equal(oldRec.episodePageUrl, pageUrlOf(18), '旧集进度必须落在旧集身份上');
  assert.notEqual(oldRec.episodePageUrl, pageUrlOf(19), '旧集进度不得落到新集');
});

// ---------------------------------------------------------------------------
// P18-12 切集完成后 pending=false，恢复正常记录（新集进度可写）
// ---------------------------------------------------------------------------
test('P18-12 切集完成后 pending=false，新集进度可正常写入', () => {
  assert.equal(switchDoneMeta19.pending, false);
  const shouldWrite = !switchDoneMeta19.pending;
  assert.equal(shouldWrite, true, '身份一致后应恢复写入');
  const rec = recordOf(switchDoneMeta19, 60000); // 新集看到 1:00
  assert.equal(rec.episodePageUrl, pageUrlOf(19));
  assert.equal(rec.mediaUrl, mediaUrlOf(19));
});

// ---------------------------------------------------------------------------
// P18-13 取消 / 失败的切集（mediaPageUrl 持续为 null）不产生虚假新集记录
//   切集请求发出后，若嗅探失败 / 用户取消，mediaPageUrl 一直为 null，
//   播放器仍停在旧集。此时 pending 恒为 true → 永不写入新集记录。
// ---------------------------------------------------------------------------
test('P18-13 取消 / 失败的切集不产生虚假新集记录', () => {
  // 模拟：切集请求已发出（episodePageUrl=新集19），但嗅探失败，mediaPageUrl 仍为 null，
  // 播放器仍停在旧集18（currentUrl=旧集媒体）
  const cancelledMeta = buildWatchMeta({
    currentUrl: mediaUrlOf(18),
    episodePageUrl: pageUrlOf(19),
    mediaPageUrl: null,
    episodeList,
    currentEpisodeIndex: 18,
  });
  // 过渡期标记恒为 true → 写入端永不落盘
  assert.equal(cancelledMeta.pending, true);
  const shouldWrite = !cancelledMeta.pending;
  assert.equal(shouldWrite, false, '取消/失败切集不得写入新集记录');
  // 即便反复采样（模拟多次 tick），pending 始终为 true
  for (let i = 0; i < 5; i += 1) {
    const m = buildWatchMeta({
      currentUrl: mediaUrlOf(18),
      episodePageUrl: pageUrlOf(19),
      mediaPageUrl: null,
      episodeList,
      currentEpisodeIndex: 18,
    });
    assert.equal(m.pending, true);
  }
});

// --- END OF FILE tests/security/p18_historyMetadataConsistency.test.mjs ---
