// --- START OF FILE tests/security/p16_skipIntroOutroIntegration.test.mjs ---
// ============================================================================
// Sync Cinema V1.1 — 跳过片头 / 片尾 集成测试（真实调用链）
//
// 与 p16_skipIntroOutro.test.mjs（纯函数契约）互补：
//   本文件真实驱动 src/hooks/browser/useSkipIntroOutro.js 这个 Hook，
//   覆盖「设置持久化 → 磁盘 → 重新挂载 → 读回」的完整调用链，以及
//   账号切换（owner 变化）时的隔离与安全降级。
//
// 测试策略（与 p15_watchResumeIntegration.test.mjs 一致）：
//   本仓库未安装 React / react-test-renderer / jest。为了「真实驱动」Hook，
//   本文件内置一个极简 React 运行时（hooks 子集：useState / useEffect /
//   useCallback / useRef / useMemo），语义对齐 React 18/19：
//     - 渲染期 setState 触发重渲染
//     - useEffect 在提交后按依赖浅比较执行，cleanup 在依赖变化/卸载时执行
//     - useCallback / useMemo 依赖浅比较缓存
//     - 异步 setState 通过微任务调度重渲染
//   真实设备上的播放器 / WebView 行为仍需真机验证（见交付说明）。
//
// 覆盖项：
//   P16I-01 保存设置 → 写入磁盘（真实 AsyncStorage 调用链）
//   P16I-02 卸载后重新挂载 → 从磁盘读回设置（跨会话持久化）
//   P16I-03 账号隔离：A 账号写入后，B 账号读不到 A 的设置
//   P16I-04 无 owner（未登录）→ 不读不写，安全降级
//   P16I-05 同剧不同集共享设置（showKey 与集数无关）
//   P16I-06 多实例共享同一 store：一个实例保存，另一个实例同步可见
//   P16I-07 磁盘 JSON 损坏 → 安全降级为空表，不抛异常
//
// 说明：
//   - 不联网、不使用真实 .env / Token / 用户数据。
//   - 直接 import 真实源码（useSkipIntroOutro.js / skipIntroOutroLogic.js）。
//   - AsyncStorage 用内存实现替换（模拟异步）。
//   - 退出码：0 全部通过；1 存在失败。
// ============================================================================
import test from 'node:test';
import { createRequire } from 'node:module';
const ts = createRequire(import.meta.url)('typescript');
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');

// ---------------------------------------------------------------------------
// 沙箱：真实源码 + 内置 React 运行时 + 内存 AsyncStorage
// ---------------------------------------------------------------------------
const RUNTIME_FILE = '__runtime.mjs';
const STORAGE_FILE = '__storage.mjs';

const RUNTIME_SRC = String.raw`
// 极简 React 运行时（hooks 子集），语义对齐 React 18/19 的常用行为。
let current = null;
let pendingEffects = [];

const shallowEqual = (a, b) => {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
};

export function createRoot(renderFn) {
  const inst = {
    renderFn,
    hooks: [],
    idx: 0,
    dirty: false,
    unmounted: false,
    scheduled: false,
    rerender: null,
  };
  const schedule = () => {
    if (inst.scheduled || inst.unmounted) return;
    inst.scheduled = true;
    Promise.resolve().then(() => {
      inst.scheduled = false;
      if (!inst.unmounted) render(inst);
    });
  };
  inst.rerender = schedule;
  render(inst);
  return {
    get result() { return inst.result; },
    rerender() { schedule(); },
    unmount() {
      inst.unmounted = true;
      inst.hooks.forEach((h) => {
        if (h && h.cleanup) { try { h.cleanup(); } catch (_) {} h.cleanup = null; }
      });
    },
    flush() { return Promise.resolve(); },
  };
}

function render(inst) {
  current = inst;
  inst.idx = 0;
  pendingEffects = [];
  const out = inst.renderFn();
  inst.result = out;
  current = null;
  const effects = pendingEffects;
  pendingEffects = [];
  effects.forEach((e) => {
    if (e.hook.cleanup) { try { e.hook.cleanup(); } catch (_) {} e.hook.cleanup = null; }
    const ret = e.fn();
    if (typeof ret === 'function') e.hook.cleanup = ret;
  });
}

function hookSlot(init) {
  const inst = current;
  const i = inst.idx;
  inst.idx += 1;
  if (inst.hooks[i] === undefined) inst.hooks[i] = init();
  return inst.hooks[i];
}

export function useState(initial) {
  const inst = current;
  const i = inst.idx;
  inst.idx += 1;
  if (inst.hooks[i] === undefined) {
    inst.hooks[i] = { value: typeof initial === 'function' ? initial() : initial };
  }
  const slot = inst.hooks[i];
  const setState = (next) => {
    const v = typeof next === 'function' ? next(slot.value) : next;
    if (Object.is(v, slot.value)) return;
    slot.value = v;
    inst.rerender();
  };
  return [slot.value, setState];
}

export function useRef(initial) {
  return hookSlot(() => ({ current: initial }));
}

export function useMemo(fn, deps) {
  const slot = hookSlot(() => ({ deps: undefined, value: undefined, init: false }));
  if (!slot.init || !shallowEqual(slot.deps, deps)) {
    slot.value = fn();
    slot.deps = deps;
    slot.init = true;
  }
  return slot.value;
}

export function useCallback(fn, deps) {
  return useMemo(() => fn, deps);
}

export function useEffect(fn, deps) {
  const slot = hookSlot(() => ({ deps: undefined, cleanup: null, init: false }));
  const changed = !slot.init || !shallowEqual(slot.deps, deps);
  if (changed) {
    slot.deps = deps;
    slot.init = true;
    pendingEffects.push({ hook: slot, fn });
  }
}

export default { createRoot, useState, useRef, useMemo, useCallback, useEffect };
`;

const STORAGE_SRC = String.raw`
// 内存版 AsyncStorage：模拟异步，用于持久化调用链测试。
const mem = new Map();
let delayMs = 0;
export const __control = {
  setDelay(ms) { delayMs = ms; },
  reset() { mem.clear(); delayMs = 0; },
  dump() { return Object.fromEntries(mem.entries()); },
  seed(k, v) { mem.set(k, v); },
};
const wait = () => new Promise((r) => setTimeout(r, delayMs));
const AsyncStorage = {
  async getItem(k) { await wait(); return mem.has(k) ? mem.get(k) : null; },
  async setItem(k, v) { await wait(); mem.set(k, v); },
  async removeItem(k) { await wait(); mem.delete(k); },
};
export default AsyncStorage;
`;

function buildSandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p16-skip-'));
  const files = [
    'src/hooks/browser/skipIntroOutroLogic.js',
    'src/hooks/browser/useSkipIntroOutro.js',
  ];
  files.forEach((rel) => {
    const actual = rel.replace(/\.js$/, '.ts');
    const src = path.join(repoRoot, actual);
    const dst = path.join(dir, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    let code = ts.transpileModule(fs.readFileSync(src, 'utf8'), {
      fileName: actual,
      compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
    }).outputText;
    if (rel === 'src/hooks/browser/useSkipIntroOutro.js') {
      // 把 react / AsyncStorage 指向内置运行时（仅测试替身，不改生产源码语义）
      code = code
        .replace("from 'react'", `from '${'../'.repeat(3)}${RUNTIME_FILE}'`)
        .replace("from '@react-native-async-storage/async-storage'", `from '${'../'.repeat(3)}${STORAGE_FILE}'`)
        // Node ESM 要求显式扩展名：把无扩展名的同目录导入补全为 .js
        .replace("from './skipIntroOutroLogic'", "from './skipIntroOutroLogic.js'");
    }
    fs.writeFileSync(dst, code);
  });
  fs.writeFileSync(path.join(dir, RUNTIME_FILE), RUNTIME_SRC);
  fs.writeFileSync(path.join(dir, STORAGE_FILE), STORAGE_SRC);
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
  return dir;
}

const RESULT_TAG = '__P16I_RESULT__';

function runInSandbox(dir, body) {
  const entry = path.join(dir, 'entry.mjs');
  fs.writeFileSync(entry,
    `const _log=console.log.bind(console);console.log=(...a)=>console.error(...a);console.info=(...a)=>console.error(...a);await import('./case.mjs');`);
  fs.writeFileSync(path.join(dir, 'case.mjs'), body);
  const child = spawnSync(process.execPath, [entry], {
    cwd: dir,
    encoding: 'utf8',
    env: { PATH: process.env.PATH },
    timeout: 60000,
  });
  if (child.status !== 0) {
    throw new Error(`sandbox failed (status ${child.status}):\n${child.stderr}\n${child.stdout}`);
  }
  const raw = child.stderr || '';
  const idx = raw.indexOf(RESULT_TAG);
  if (idx < 0) {
    throw new Error(`sandbox produced no result marker:\nstdout=${child.stdout}\nstderr=${raw}`);
  }
  const jsonText = raw.slice(idx + RESULT_TAG.length).trim();
  return JSON.parse(jsonText);
}

const PRELUDE = `
import { createRoot } from './${RUNTIME_FILE}';
import { __control } from './${STORAGE_FILE}';
const LOGIC = await import('./src/hooks/browser/skipIntroOutroLogic.js');
const { useSkipIntroOutro } = await import('./src/hooks/browser/useSkipIntroOutro.js');
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const emit = (o) => console.log('${RESULT_TAG}' + JSON.stringify(o));
`;

// 沙箱只构建一次，各测试复用（每个 case 内部自行 reset 存储）
const SANDBOX = buildSandbox();

// ===========================================================================
// P16I-01 保存设置 → 写入磁盘（真实 AsyncStorage 调用链）
// ===========================================================================
test('P16I-01 保存设置后真实写入 AsyncStorage', () => {
  const out = runInSandbox(SANDBOX, `${PRELUDE}
__control.reset();
const SHOW = 'show:12345:1';
const root = createRoot(() => useSkipIntroOutro('user-A', 1));
await tick(5);
root.result.saveShowSettings(SHOW, {
  introEnabled: true, introSeconds: 95, outroEnabled: true, outroSeconds: 130,
});
await tick(5);
const dump = __control.dump();
const key = LOGIC.buildSkipSettingsKey('user-A');
const raw = dump[key];
emit({ key, raw: raw || null, hasKey: !!raw });
`);
  assert.equal(out.key, '@sync_cinema_skip_v1_user-A');
  assert.ok(out.hasKey, '应写入以 owner 隔离的存储 Key');
  const parsed = JSON.parse(out.raw);
  assert.equal(parsed['show:12345:1'].introSeconds, 95);
  assert.equal(parsed['show:12345:1'].outroSeconds, 130);
  assert.equal(parsed['show:12345:1'].introEnabled, true);
});

// ===========================================================================
// P16I-02 卸载后重新挂载 → 从磁盘读回设置（跨会话持久化）
// ===========================================================================
test('P16I-02 重新挂载后从磁盘读回设置', () => {
  const out = runInSandbox(SANDBOX, `${PRELUDE}
__control.reset();
const SHOW = 'show:888:2';
// 第一次挂载：写入
const r1 = createRoot(() => useSkipIntroOutro('user-A', 1));
await tick(5);
r1.result.saveShowSettings(SHOW, {
  introEnabled: true, introSeconds: 60, outroEnabled: false, outroSeconds: 0,
});
await tick(5);
r1.unmount();
// 模拟「App 重启」：清空模块级内存 store 不可行（同进程），
// 但可验证磁盘已持久化 + 新实例能读到一致数据。
const r2 = createRoot(() => useSkipIntroOutro('user-A', 1));
await tick(5);
const s = r2.result.getShowSettings(SHOW);
emit({ s, isLoaded: r2.result.isLoaded });
`);
  assert.equal(out.s.introEnabled, true);
  assert.equal(out.s.introSeconds, 60);
  assert.equal(out.s.outroEnabled, false);
  assert.equal(out.isLoaded, true);
});

// ===========================================================================
// P16I-03 账号隔离：A 账号写入后，B 账号读不到 A 的设置
// ===========================================================================
test('P16I-03 账号隔离：B 账号读不到 A 账号的设置', () => {
  const out = runInSandbox(SANDBOX, `${PRELUDE}
__control.reset();
const SHOW = 'show:777:3';
const rA = createRoot(() => useSkipIntroOutro('user-A', 1));
await tick(5);
rA.result.saveShowSettings(SHOW, {
  introEnabled: true, introSeconds: 90, outroEnabled: false, outroSeconds: 0,
});
await tick(5);
const rB = createRoot(() => useSkipIntroOutro('user-B', 2));
await tick(5);
const sB = rB.result.getShowSettings(SHOW);
const dump = __control.dump();
emit({
  sB,
  keyA: LOGIC.buildSkipSettingsKey('user-A'),
  keyB: LOGIC.buildSkipSettingsKey('user-B'),
  keys: Object.keys(dump).sort(),
});
`);
  // B 账号读不到 A 的设置 → 返回默认值（introEnabled=false）
  assert.equal(out.sB.introEnabled, false);
  assert.equal(out.sB.introSeconds, 0);
  assert.notEqual(out.keyA, out.keyB);
  assert.deepEqual(out.keys, ['@sync_cinema_skip_v1_user-A']);
});

// ===========================================================================
// P16I-04 无 owner（未登录）→ 不读不写，安全降级
// ===========================================================================
test('P16I-04 未登录（无 owner）不读不写，安全降级', () => {
  const out = runInSandbox(SANDBOX, `${PRELUDE}
__control.reset();
const SHOW = 'show:555:4';
const root = createRoot(() => useSkipIntroOutro(null, 0));
await tick(5);
// 尝试保存 → 应为 no-op
root.result.saveShowSettings(SHOW, {
  introEnabled: true, introSeconds: 30, outroEnabled: false, outroSeconds: 0,
});
await tick(5);
const s = root.result.getShowSettings(SHOW);
const dump = __control.dump();
emit({ s, dumpKeys: Object.keys(dump), isLoaded: root.result.isLoaded });
`);
  assert.equal(out.s.introEnabled, false);
  assert.equal(out.s.introSeconds, 0);
  assert.deepEqual(out.dumpKeys, [], '无 owner 时不应写入任何存储');
  assert.equal(out.isLoaded, true);
});

// ===========================================================================
// P16I-05 同剧不同集共享设置（showKey 与集数无关）
// ===========================================================================
test('P16I-05 同剧不同集共享同一份设置', () => {
  const out = runInSandbox(SANDBOX, `${PRELUDE}
__control.reset();
// 同一部剧（vodId=100, sourceId=1）的不同集页面
const ep1 = 'https://example.com/play/100-1-1.html';
const ep2 = 'https://example.com/play/100-1-2.html';
const key1 = LOGIC.buildShowKey(ep1);
const key2 = LOGIC.buildShowKey(ep2);
const root = createRoot(() => useSkipIntroOutro('user-A', 1));
await tick(5);
root.result.saveShowSettings(key1, {
  introEnabled: true, introSeconds: 75, outroEnabled: true, outroSeconds: 100,
});
await tick(5);
const sEp2 = root.result.getShowSettings(key2);
emit({ key1, key2, sameKey: key1 === key2, sEp2 });
`);
  assert.equal(out.key1, 'show:100:1');
  assert.equal(out.key2, 'show:100:1');
  assert.equal(out.sameKey, true);
  assert.equal(out.sEp2.introSeconds, 75);
  assert.equal(out.sEp2.outroSeconds, 100);
});

// ===========================================================================
// P16I-06 多实例共享同一 store：一个实例保存，另一个实例同步可见
// ===========================================================================
test('P16I-06 多实例共享 store：保存后另一实例同步可见', () => {
  const out = runInSandbox(SANDBOX, `${PRELUDE}
__control.reset();
const SHOW = 'show:321:9';
const r1 = createRoot(() => useSkipIntroOutro('user-A', 1));
const r2 = createRoot(() => useSkipIntroOutro('user-A', 1));
await tick(5);
r1.result.saveShowSettings(SHOW, {
  introEnabled: true, introSeconds: 45, outroEnabled: false, outroSeconds: 0,
});
await tick(10);
const s2 = r2.result.getShowSettings(SHOW);
emit({ s2 });
`);
  assert.equal(out.s2.introEnabled, true);
  assert.equal(out.s2.introSeconds, 45);
});

// ===========================================================================
// P16I-07 磁盘 JSON 损坏 → 安全降级为空表，不抛异常
// ===========================================================================
test('P16I-07 磁盘 JSON 损坏时安全降级为空表', () => {
  const out = runInSandbox(SANDBOX, `${PRELUDE}
__control.reset();
const key = LOGIC.buildSkipSettingsKey('user-A');
__control.seed(key, '{ this is not valid json ');
const root = createRoot(() => useSkipIntroOutro('user-A', 1));
await tick(10);
const s = root.result.getShowSettings('show:1:1');
emit({ s, isLoaded: root.result.isLoaded });
`);
  assert.equal(out.s.introEnabled, false);
  assert.equal(out.s.introSeconds, 0);
  assert.equal(out.isLoaded, true);
});
// --- END OF FILE tests/security/p16_skipIntroOutroIntegration.test.mjs ---
