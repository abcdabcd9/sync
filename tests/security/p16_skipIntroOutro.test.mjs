// --- START OF FILE tests/security/p16_skipIntroOutro.test.mjs ---
// ============================================================================
// Sync Cinema V1.2 — 自定义跳过片头（手动）/ 片尾 契约测试
//
// 覆盖 src/hooks/browser/skipIntroOutroLogic.ts 的全部纯函数，
// 对应任务书要求的 16 项必要测试（纯逻辑层）：
//   P16-01 片头自由输入（分钟+秒）→ 正确换算为秒
//   P16-02 片尾自由输入（分钟+秒）→ 正确换算为秒
//   P16-03 非法输入被拦截（负数 / 非数字 / Infinity / 秒>=60 / 超上限）
//   P16-04 片头区间内展示「跳过片头」按钮（decideIntroButton → visible）
//   P16-05 越过片头区间后按钮隐藏（PAST_INTRO_WINDOW）
//   P16-06 片头未启用 / 秒数为 0 时不展示按钮（INTRO_DISABLED）
//   P16-07 时长未知时不展示按钮（DURATION_UNKNOWN）
//   P16-08 片尾按钮在正确时间出现（进入窗口 → visible）
//   P16-09 片尾按钮在窗口前不出现（BEFORE_OUTRO_WINDOW）
//   P16-10 设置持久化：writeShowSettings / readShowSettings 往返一致
//   P16-11 账号隔离：不同 owner 的存储 Key 不同；无 owner 返回 null
//   P16-12 切集后设置仍生效：同剧不同集共享 showKey
//   P16-13 无法识别剧集时安全降级（buildShowKey → null，不持久化）
//   P16-14 片头按钮在片头区间边界（含容差）内仍展示
//   P16-15 设置规范化：非法字段回退默认、开关与秒数一致性
//   P16-16 展示辅助：formatSkipDuration / splitDuration 正确
//
// 说明：
//   - 不联网、不使用真实 .env / Token / 用户数据。
//   - 直接 import 真实源码（纯函数、无原生依赖）。
//   - 退出码：0 全部通过；1 存在失败。
// ============================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const logicPath = path.join(repoRoot, 'src/hooks/browser/skipIntroOutroLogic.ts');

const L = await import(pathToFileURL(logicPath).href);

// 便捷构造：启用片头 / 片尾的设置
function introSettings(seconds) {
  return { introEnabled: true, introSeconds: seconds, outroEnabled: false, outroSeconds: 0 };
}
function outroSettings(seconds) {
  return { introEnabled: false, introSeconds: 0, outroEnabled: true, outroSeconds: seconds };
}

// ---------------------------------------------------------------------------
// P16-01 片头自由输入换算
// ---------------------------------------------------------------------------
test('P16-01 片头自由输入（分钟+秒）正确换算为秒', () => {
  assert.deepEqual(L.parseDurationInput('1', '35'), { ok: true, totalSeconds: 95 });
  assert.deepEqual(L.parseDurationInput(2, 10), { ok: true, totalSeconds: 130 });
  assert.deepEqual(L.parseDurationInput('0', '0'), { ok: true, totalSeconds: 0 });
  assert.deepEqual(L.parseDurationInput('', ''), { ok: true, totalSeconds: 0 });
  assert.deepEqual(L.parseDurationInput('3', ''), { ok: true, totalSeconds: 180 });
  assert.deepEqual(L.parseDurationInput('', '45'), { ok: true, totalSeconds: 45 });
});

// ---------------------------------------------------------------------------
// P16-02 片尾自由输入换算
// ---------------------------------------------------------------------------
test('P16-02 片尾自由输入（分钟+秒）正确换算为秒', () => {
  assert.deepEqual(L.parseDurationInput('2', '10'), { ok: true, totalSeconds: 130 });
  assert.deepEqual(L.parseDurationInput(0, 30), { ok: true, totalSeconds: 30 });
});

// ---------------------------------------------------------------------------
// P16-03 非法输入被拦截
// ---------------------------------------------------------------------------
test('P16-03 非法输入被拦截', () => {
  assert.equal(L.parseDurationInput(-1, 0).ok, false);
  assert.equal(L.parseDurationInput(0, -5).ok, false);
  assert.equal(L.parseDurationInput('abc', 0).ok, false);
  assert.equal(L.parseDurationInput(0, 'xyz').ok, false);
  assert.equal(L.parseDurationInput(Infinity, 0).ok, false);
  assert.equal(L.parseDurationInput(0, Infinity).ok, false);
  assert.equal(L.parseDurationInput(NaN, 0).ok, false);
  // 秒 >= 60 应进位，视为非法
  assert.equal(L.parseDurationInput(0, 60).ok, false);
  assert.equal(L.parseDurationInput(0, 90).ok, false);
  // 超过 24 小时上限
  assert.equal(L.parseDurationInput(L.SKIP_MAX_MINUTES + 1, 0).ok, false);
  // 错误原因可区分
  assert.equal(L.parseDurationInput(-1, 0).reason, 'NEGATIVE_MINUTES');
  assert.equal(L.parseDurationInput(0, 60).reason, 'SECONDS_OUT_OF_RANGE');
});

// ---------------------------------------------------------------------------
// P16-04 片头区间内展示「跳过片头」按钮（手动，不自动跳）
// ---------------------------------------------------------------------------
test('P16-04 片头区间内展示「跳过片头」按钮', () => {
  const r = L.decideIntroButton({
    settings: introSettings(95),
    currentTime: 0,
    duration: 1800,
  });
  assert.equal(r.visible, true);
  assert.equal(r.seekTo, 95);
  assert.equal(r.reason, 'IN_INTRO_WINDOW');
});

// ---------------------------------------------------------------------------
// P16-05 越过片头区间后按钮隐藏
// ---------------------------------------------------------------------------
test('P16-05 越过片头区间后按钮隐藏', () => {
  const r = L.decideIntroButton({
    settings: introSettings(95),
    currentTime: 300, // 已明显超过片头
    duration: 1800,
  });
  assert.equal(r.visible, false);
  assert.equal(r.reason, 'PAST_INTRO_WINDOW');
});

// ---------------------------------------------------------------------------
// P16-06 片头未启用 / 秒数为 0 时不展示按钮
// ---------------------------------------------------------------------------
test('P16-06 片头未启用或秒数为 0 时不展示按钮', () => {
  const disabled = L.decideIntroButton({
    settings: { introEnabled: false, introSeconds: 95, outroEnabled: false, outroSeconds: 0 },
    currentTime: 0,
    duration: 1800,
  });
  assert.equal(disabled.visible, false);
  assert.equal(disabled.reason, 'INTRO_DISABLED');

  const zero = L.decideIntroButton({
    settings: introSettings(0),
    currentTime: 0,
    duration: 1800,
  });
  assert.equal(zero.visible, false);
  assert.equal(zero.reason, 'INTRO_DISABLED');
});

// ---------------------------------------------------------------------------
// P16-07 时长未知时不展示按钮（无法判断是否已越过片头）
// ---------------------------------------------------------------------------
test('P16-07 时长未知时不展示按钮', () => {
  const r = L.decideIntroButton({
    settings: introSettings(95),
    currentTime: 0,
    duration: 0,
  });
  assert.equal(r.visible, false);
  assert.equal(r.reason, 'DURATION_UNKNOWN');
});

// ---------------------------------------------------------------------------
// P16-08 片尾按钮在正确时间出现
// ---------------------------------------------------------------------------
test('P16-08 片尾按钮在正确时间出现', () => {
  // 片尾 130 秒，总时长 1800 → 窗口起点 1670
  const before = L.decideOutroButton({
    settings: outroSettings(130),
    currentTime: 1600,
    duration: 1800,
  });
  assert.equal(before.visible, false);
  assert.equal(before.reason, 'BEFORE_OUTRO_WINDOW');

  const inside = L.decideOutroButton({
    settings: outroSettings(130),
    currentTime: 1700,
    duration: 1800,
  });
  assert.equal(inside.visible, true);
  assert.equal(inside.windowStart, 1670);
});

// ---------------------------------------------------------------------------
// P16-09 片尾按钮在窗口前不出现
// ---------------------------------------------------------------------------
test('P16-09 片尾按钮在窗口前不出现', () => {
  const r = L.decideOutroButton({
    settings: outroSettings(130),
    currentTime: 100,
    duration: 1800,
  });
  assert.equal(r.visible, false);
  // 时长未知 → 不展示
  const unknown = L.decideOutroButton({
    settings: outroSettings(130),
    currentTime: 100,
    duration: 0,
  });
  assert.equal(unknown.visible, false);
  assert.equal(unknown.reason, 'DURATION_UNKNOWN');
});

// ---------------------------------------------------------------------------
// P16-10 设置持久化往返一致
// ---------------------------------------------------------------------------
test('P16-10 设置持久化：writeShowSettings / readShowSettings 往返一致', () => {
  const showKey = 'show:123:1';
  let table = {};
  table = L.writeShowSettings(table, showKey, {
    introEnabled: true, introSeconds: 95, outroEnabled: true, outroSeconds: 130,
  });
  const read = L.readShowSettings(table, showKey);
  assert.deepEqual(read, {
    introEnabled: true, introSeconds: 95, outroEnabled: true, outroSeconds: 130,
  });
  // 未设置的剧集返回默认（全关闭）
  const other = L.readShowSettings(table, 'show:999:2');
  assert.deepEqual(other, L.createDefaultSkipSettings());
});

// ---------------------------------------------------------------------------
// P16-11 账号隔离
// ---------------------------------------------------------------------------
test('P16-11 账号隔离：不同 owner 的存储 Key 不同；无 owner 返回 null', () => {
  const keyA = L.buildSkipSettingsKey('user-a');
  const keyB = L.buildSkipSettingsKey('user-b');
  assert.notEqual(keyA, keyB);
  assert.ok(keyA.startsWith(L.SKIP_SETTINGS_KEY_PREFIX));
  assert.equal(L.buildSkipSettingsKey(null), null);
  assert.equal(L.buildSkipSettingsKey(''), null);
  assert.equal(L.buildSkipSettingsKey(undefined), null);
});

// ---------------------------------------------------------------------------
// P16-12 切集后设置仍生效（同剧不同集共享 showKey）
// ---------------------------------------------------------------------------
test('P16-12 切集后设置仍生效：同剧不同集共享 showKey', () => {
  const ep1 = 'https://site.com/play/123-1-700596.html';
  const ep2 = 'https://site.com/play/123-1-700597.html';
  const key1 = L.buildShowKey(ep1);
  const key2 = L.buildShowKey(ep2);
  assert.equal(key1, key2); // 同剧同源 → 同一 showKey
  assert.equal(key1, 'show:123:1');

  // 不同源 → 不同 showKey
  const epOtherSource = 'https://site.com/play/123-2-700596.html';
  assert.notEqual(L.buildShowKey(epOtherSource), key1);
});

// ---------------------------------------------------------------------------
// P16-13 无法识别剧集时安全降级
// ---------------------------------------------------------------------------
test('P16-13 无法识别剧集时安全降级', () => {
  assert.equal(L.buildShowKey('https://site.com/video/abc'), null);
  assert.equal(L.buildShowKey(''), null);
  assert.equal(L.buildShowKey(null), null);
  // writeShowSettings 在 showKey 为 null 时不写入
  const table = L.writeShowSettings({}, null, introSettings(95));
  assert.deepEqual(table, {});
});

// ---------------------------------------------------------------------------
// P16-14 片头按钮在片头区间边界（含容差）内仍展示
// ---------------------------------------------------------------------------
test('P16-14 片头按钮在片头区间边界（含容差）内仍展示', () => {
  // 恰好等于片头秒数 → 展示
  const atEdge = L.decideIntroButton({
    settings: introSettings(95),
    currentTime: 95,
    duration: 1800,
  });
  assert.equal(atEdge.visible, true);

  // 容差范围内（95 + 0.5）→ 仍展示
  const inTolerance = L.decideIntroButton({
    settings: introSettings(95),
    currentTime: 95.4,
    duration: 1800,
  });
  assert.equal(inTolerance.visible, true);

  // 超出容差 → 隐藏
  const past = L.decideIntroButton({
    settings: introSettings(95),
    currentTime: 96,
    duration: 1800,
  });
  assert.equal(past.visible, false);
});

// ---------------------------------------------------------------------------
// P16-15 设置规范化
// ---------------------------------------------------------------------------
test('P16-15 设置规范化：非法字段回退默认、开关与秒数一致性', () => {
  // 开关开着但秒数为 0 → 视为未启用
  const a = L.normalizeSkipSettings({ introEnabled: true, introSeconds: 0 });
  assert.equal(a.introEnabled, false);
  // 负数秒 → 归零
  const b = L.normalizeSkipSettings({ introEnabled: true, introSeconds: -50 });
  assert.equal(b.introSeconds, 0);
  assert.equal(b.introEnabled, false);
  // 非对象 → 默认
  assert.deepEqual(L.normalizeSkipSettings(null), L.createDefaultSkipSettings());
  assert.deepEqual(L.normalizeSkipSettings('bad'), L.createDefaultSkipSettings());
  // 超上限 → 夹到上限
  const c = L.normalizeSkipSettings({ outroEnabled: true, outroSeconds: 999999999 });
  assert.equal(c.outroSeconds, L.SKIP_MAX_SECONDS);
  // 整表规范化丢弃非法 key
  const table = L.normalizeSettingsTable({ 'show:1:1': introSettings(95), badkey: introSettings(10) });
  assert.ok(table['show:1:1']);
  assert.equal(table.badkey, undefined);
});

// ---------------------------------------------------------------------------
// P16-16 展示辅助
// ---------------------------------------------------------------------------
test('P16-16 展示辅助：formatSkipDuration / splitDuration 正确', () => {
  assert.deepEqual(L.splitDuration(95), { minutes: 1, seconds: 35 });
  assert.deepEqual(L.splitDuration(130), { minutes: 2, seconds: 10 });
  assert.deepEqual(L.splitDuration(0), { minutes: 0, seconds: 0 });
  assert.deepEqual(L.splitDuration(-5), { minutes: 0, seconds: 0 });
  assert.equal(L.formatSkipDuration(95), '1分35秒');
  assert.equal(L.formatSkipDuration(120), '2分');
  assert.equal(L.formatSkipDuration(45), '45秒');
  assert.equal(L.formatSkipDuration(0), '未设置');
});

// ---------------------------------------------------------------------------
// 附加：片头时长超过总时长时不展示按钮（防御性）
// ---------------------------------------------------------------------------
test('P16-附加 片头时长超过总时长时不展示按钮', () => {
  const r = L.decideIntroButton({
    settings: introSettings(2000),
    currentTime: 0,
    duration: 1800,
  });
  assert.equal(r.visible, false);
  assert.equal(r.reason, 'INTRO_EXCEEDS_DURATION');
});

// ---------------------------------------------------------------------------
// 附加：片尾窗口覆盖整集时不展示按钮
// ---------------------------------------------------------------------------
test('P16-附加 片尾窗口覆盖整集时不展示按钮', () => {
  const r = L.decideOutroButton({
    settings: outroSettings(2000),
    currentTime: 10,
    duration: 1800,
  });
  assert.equal(r.visible, false);
  assert.equal(r.reason, 'OUTRO_EXCEEDS_DURATION');
});
// --- END OF FILE tests/security/p16_skipIntroOutro.test.mjs ---
