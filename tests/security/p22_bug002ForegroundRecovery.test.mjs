// --- START OF FILE tests/security/p22_bug002ForegroundRecovery.test.mjs ---
// ============================================================================
// BUG-P1-FINAL-002 — iOS 前后台切换后播放器错误态恢复专项测试
//
// 真机现象（iOS，Expo Go）：
//   影院播放 → 切后台 → 回前台 → 播放器进入不可恢复 error 态
//   （AVFoundation "Cannot Complete Action"），视频「看不了了」。
//   日志证据：后台 isPlaying:true→false、bufferedPosition:0；
//             回前台 status:error 且持续不自愈。
//
// 修复（最小、单次、防抖，绝不无限重试）：
//   在 AppState 变为 active 时，仅当「存在有效播放源」且「player.status === 'error'」
//   时，对当前源执行一次完整 replaceAsync，并恢复播放位置与播放态。
//   通过 foregroundRecoveryRef { lastAt, inFlight } 保证：
//     · 同一时刻最多一次在途重载（inFlight）；
//     · 两次重载间隔 > 3000ms（防抖）；
//     · 非 error 态绝不触发重载（不干扰正常播放）。
//
// 本测试两层验证：
//   ① 行为层：用与实现等价的纯决策函数 shouldRecover(status, url, guard, now)
//      驱动多组输入，断言「仅 error+有源+非在途+超防抖」才返回 true，
//      并模拟连续多次 active 事件，断言不会产生无限重载。
//   ② 源码契约层：断言真实 useCinema.tsx 中存在该恢复逻辑的关键结构
//      （status === 'error' 判定、inFlight 守卫、3000ms 防抖、replaceAsync 调用），
//      且不包含无限循环 / setInterval 重试。
//
// 说明：
//   - 不联网、不使用真实 .env / Token / 用户数据。
//   - 退出码：0 全部通过；1 存在失败。
// ============================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const useCinemaPath = path.join(repoRoot, 'src/hooks/useCinema.tsx');

// ---------------------------------------------------------------------------
// ① 与实现等价的纯决策函数
//    实现中：if (player && url && player.status === 'error') { guard 检查 }
// ---------------------------------------------------------------------------
const DEBOUNCE_MS = 3000;

function shouldRecover({ hasPlayer, url, status, guard, now }) {
  if (!hasPlayer) return false;
  if (!url) return false;
  if (status !== 'error') return false;
  if (guard.inFlight) return false;
  if (now - guard.lastAt <= DEBOUNCE_MS) return false;
  return true;
}

test('BUG-002 恢复决策：仅 error 态 + 有源 + 非在途 + 超防抖 才触发', () => {
  const fresh = { lastAt: 0, inFlight: false };
  // 正常播放态绝不触发
  assert.equal(shouldRecover({ hasPlayer: true, url: 'u', status: 'readyToPlay', guard: fresh, now: 10000 }), false);
  assert.equal(shouldRecover({ hasPlayer: true, url: 'u', status: 'loading', guard: fresh, now: 10000 }), false);
  assert.equal(shouldRecover({ hasPlayer: true, url: 'u', status: 'idle', guard: fresh, now: 10000 }), false);
  // 无播放器 / 无源 不触发
  assert.equal(shouldRecover({ hasPlayer: false, url: 'u', status: 'error', guard: fresh, now: 10000 }), false);
  assert.equal(shouldRecover({ hasPlayer: true, url: null, status: 'error', guard: fresh, now: 10000 }), false);
  // error 态 + 有源 + 非在途 + 超防抖 → 触发
  assert.equal(shouldRecover({ hasPlayer: true, url: 'u', status: 'error', guard: fresh, now: 10000 }), true);
});

test('BUG-002 恢复决策：在途重载期间不重复触发', () => {
  const guard = { lastAt: 0, inFlight: true };
  assert.equal(shouldRecover({ hasPlayer: true, url: 'u', status: 'error', guard, now: 10000 }), false);
});

test('BUG-002 恢复决策：防抖窗口内不重复触发', () => {
  const guard = { lastAt: 10000, inFlight: false };
  // 刚重载完 1s 内再次 error → 不触发
  assert.equal(shouldRecover({ hasPlayer: true, url: 'u', status: 'error', guard, now: 11000 }), false);
  // 恰好 3000ms 边界内 → 不触发
  assert.equal(shouldRecover({ hasPlayer: true, url: 'u', status: 'error', guard, now: 13000 }), false);
  // 超过 3000ms → 允许再次触发
  assert.equal(shouldRecover({ hasPlayer: true, url: 'u', status: 'error', guard, now: 13001 }), true);
});

test('BUG-002 恢复决策：连续多次 active 事件不会无限重载', () => {
  // 模拟：一次 error 后连续 20 次 active 事件（间隔 100ms），
  // 断言最多只触发 1 次重载（防抖 + 在途守卫共同保证）。
  const guard = { lastAt: 0, inFlight: false };
  let recoveries = 0;
  let now = 10000;
  for (let i = 0; i < 20; i += 1) {
    if (shouldRecover({ hasPlayer: true, url: 'u', status: 'error', guard, now })) {
      recoveries += 1;
      guard.inFlight = true;
      guard.lastAt = now;
      // 模拟异步重载完成（下一 tick 释放 inFlight）
      guard.inFlight = false;
    }
    now += 100;
  }
  // 20 次 * 100ms = 2000ms < 3000ms 防抖窗口 → 只允许 1 次
  assert.equal(recoveries, 1, `期望仅 1 次重载，实际 ${recoveries} 次`);
});

test('BUG-002 恢复决策：长时间持续 error 也只在防抖窗口外各触发一次（有界）', () => {
  // 模拟 60 秒内每 500ms 一次 active 事件，error 持续存在。
  // 触发次数受 3000ms 防抖约束，理论区间约 60000/3000 = 20 次，
  // 因 500ms 采样步长与边界取整，实际落在 18~20 之间（有界，非无限）。
  const guard = { lastAt: 0, inFlight: false };
  let recoveries = 0;
  let now = 10000;
  const end = now + 60000;
  while (now < end) {
    if (shouldRecover({ hasPlayer: true, url: 'u', status: 'error', guard, now })) {
      recoveries += 1;
      guard.lastAt = now;
    }
    now += 500;
  }
  assert.ok(recoveries <= 20, `触发次数应有界（<=20），实际 ${recoveries}`);
  assert.ok(recoveries >= 18, `触发次数应接近 20，实际 ${recoveries}`);
});

// ---------------------------------------------------------------------------
// ② 源码契约层：断言真实实现包含关键结构，且无无限重试
// ---------------------------------------------------------------------------
test('BUG-002 源码契约：useCinema.tsx 含 error 判定 + inFlight 守卫 + 3000ms 防抖 + replaceAsync', () => {
  const src = fs.readFileSync(useCinemaPath, 'utf8');
  assert.ok(src.includes("player.status === 'error'"), '缺少 error 态判定');
  assert.ok(src.includes('foregroundRecoveryRef'), '缺少恢复守卫 ref');
  assert.ok(src.includes('inFlight'), '缺少在途守卫');
  assert.ok(src.includes('3000'), '缺少 3000ms 防抖');
  assert.ok(src.includes('replaceAsync'), '缺少 replaceAsync 重载调用');
  // 恢复逻辑必须位于 AppState active 分支内
  assert.ok(/nextState === 'active'/.test(src), '缺少 active 分支');
});

test('BUG-002 源码契约：恢复逻辑不得引入无限循环 / setInterval 重试', () => {
  const src = fs.readFileSync(useCinemaPath, 'utf8');
  // 定位恢复块（从 foregroundRecoveryRef 到该 effect 结束的近似区间）
  const idx = src.indexOf('foregroundRecoveryRef');
  assert.ok(idx >= 0, '未找到恢复块');
  const block = src.slice(idx, idx + 2000);
  assert.ok(!/while\s*\(/.test(block), '恢复块内不得出现 while 循环');
  assert.ok(!/setInterval/.test(block), '恢复块内不得出现 setInterval 轮询重试');
});

test('BUG-002 源码契约：诊断代码已彻底移除', () => {
  const src = fs.readFileSync(useCinemaPath, 'utf8');
  assert.ok(!src.includes('CINEMA-DIAG'), '仍残留 CINEMA-DIAG');
  assert.ok(!src.includes('__diag_bug002'), '仍残留 __diag_bug002 引用');
  assert.ok(!src.includes('diag('), '仍残留 diag() 调用');
});
// --- END OF FILE tests/security/p22_bug002ForegroundRecovery.test.mjs ---
