// --- START OF FILE tests/security/p21_cinemaRoomIdLoop.test.mjs ---
// ============================================================================
// BUG-P1-FINAL-001 — 放映厅「Maximum update depth exceeded」无限渲染循环回归测试
//
// 真机现象（T27 双设备同步观看）：
//   src/app/cinema.tsx 第 372 行 useEffect 内 setActiveRoomId 触发
//   Maximum update depth exceeded
//   （useEffect$argument_0 → dispatchSetState → enqueueConcurrentHookUpdate
//     → getRootForUpdatedFiber）
//
// 根因（已由 .internal/.../repro-loop.mjs 经验证）：
//   expo-router 的 useLocalSearchParams() 每次渲染都重新构造返回对象；
//   当同一路由累积了重复的 roomId 参数时，params.roomId 变成 string[]，
//   且**每次渲染都是新的数组引用**（见 expo-router
//   build/hooks/useLocalSearchParams.js 的 Object.fromEntries + value.map）。
//   旧实现把 params.roomId 直接放进 effect 依赖数组，并在 effect 内
//   setActiveRoomId(params.roomId)：
//     数组引用每次渲染都变 → effect 每次渲染都重跑
//     → setState 写入新数组 → 再渲染 → 无限循环。
//
// 修复：
//   在组件顶部把 params.roomId 归一化为「单个稳定字符串」routeRoomId，
//   effect 依赖与所有使用点改用 routeRoomId（原始字符串，按值比较稳定）。
//
// 本测试两层验证：
//   ① 行为层：用最小 React hooks 模拟器驱动「修复前 / 修复后」两种 effect 写法，
//      断言修复前在 string[] 参数下必然循环、修复后在同样输入下收敛。
//   ② 源码契约层：断言真实 cinema.tsx 中 effect 依赖数组与 setActiveRoomId
//      调用不再直接使用 params.roomId，且存在 routeRoomId 归一化。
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
const cinemaPath = path.join(repoRoot, 'src/app/cinema.tsx');

// ---------------------------------------------------------------------------
// 最小 React hooks 模拟器
//   · useState：Object.is 相同则跳过重渲染（与 React bailout 语义一致）
//   · useEffect：依赖逐项 Object.is 比较，变化才重跑
//   · 每次 setState 触发一次微任务重渲染；渲染次数超阈值判定为循环
// ---------------------------------------------------------------------------
const MAX_RENDERS = 100;

function createRuntime(componentFn) {
  const hooks = [];
  let cursor = 0;
  let renderCount = 0;
  let loopError = null;
  let scheduled = false;

  const scheduleRender = () => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (loopError) return;
      try {
        render();
      } catch (err) {
        loopError = err;
      }
    });
  };

  const useState = (initial) => {
    const idx = cursor++;
    if (!(idx in hooks)) {
      hooks[idx] = { value: typeof initial === 'function' ? initial() : initial };
    }
    const slot = hooks[idx];
    const setState = (next) => {
      const resolved = typeof next === 'function' ? next(slot.value) : next;
      if (Object.is(resolved, slot.value)) return; // React bailout
      slot.value = resolved;
      scheduleRender();
    };
    return [slot.value, setState];
  };

  const useEffect = (fn, deps) => {
    const idx = cursor++;
    const prev = hooks[idx];
    const changed = !prev || !depsEqual(prev.deps, deps);
    if (changed) {
      hooks[idx] = { deps };
      fn();
    }
  };

  const useRef = (initial) => {
    const idx = cursor++;
    if (!(idx in hooks)) hooks[idx] = { current: initial };
    return hooks[idx];
  };

  const depsEqual = (a, b) => {
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!Object.is(a[i], b[i])) return false;
    }
    return true;
  };

  const render = () => {
    cursor = 0;
    renderCount += 1;
    if (renderCount > MAX_RENDERS) {
      throw new Error(`Maximum update depth exceeded (>${MAX_RENDERS} renders)`);
    }
    componentFn({ useState, useEffect, useRef });
  };

  return {
    start: () => {
      try {
        render();
      } catch (err) {
        loopError = err;
      }
    },
    flush: async () => {
      // 反复清空微任务队列，直到不再有新的渲染被调度
      for (let i = 0; i < MAX_RENDERS + 10; i += 1) {
        await Promise.resolve();
        if (!scheduled) break;
      }
      await Promise.resolve();
    },
    get renderCount() {
      return renderCount;
    },
    get loopError() {
      return loopError;
    },
  };
}

// ---------------------------------------------------------------------------
// 模拟 expo-router useLocalSearchParams：每次渲染返回新对象；
// 数组值每次渲染返回新数组引用（与真实实现一致）。
// ---------------------------------------------------------------------------
function makeParamsFactory(shape) {
  return () => {
    if (shape === 'array') {
      return { roomId: ['room-X', 'room-X'] }; // 每次新数组
    }
    if (shape === 'string') {
      return { roomId: 'room-X' };
    }
    return {}; // 无参数
  };
}

// ---------------------------------------------------------------------------
// 修复前写法（复刻旧 effect）：依赖 params.roomId，setActiveRoomId(params.roomId)
// ---------------------------------------------------------------------------
function legacyComponent(paramsFactory) {
  return ({ useState, useEffect, useRef }) => {
    const params = paramsFactory();
    const [activeRoomId, setActiveRoomId] = useState(null);
    const [cinemaRoomId, setCinemaRoomId] = useState(null);
    const roomBindingRef = useRef({ ownerKey: 'A::1', roomId: 'room-X' });
    const roomId = roomBindingRef.current.roomId;

    useEffect(() => {
      const targetRoom = params.roomId || roomId;
      if (targetRoom !== cinemaRoomId) setCinemaRoomId(targetRoom);
      setActiveRoomId(targetRoom);
    }, [params.roomId, roomId, cinemaRoomId, setCinemaRoomId]);

    // 读取以阻止未使用告警（模拟真实组件消费）
    void activeRoomId;
  };
}

// ---------------------------------------------------------------------------
// 修复后写法：先归一化 routeRoomId，再进依赖
// ---------------------------------------------------------------------------
function fixedComponent(paramsFactory) {
  return ({ useState, useEffect, useRef }) => {
    const params = paramsFactory();
    const routeRoomId = Array.isArray(params.roomId)
      ? params.roomId[0]
      : params.roomId;
    const [activeRoomId, setActiveRoomId] = useState(null);
    const [cinemaRoomId, setCinemaRoomId] = useState(null);
    const roomBindingRef = useRef({ ownerKey: 'A::1', roomId: 'room-X' });
    const roomId = roomBindingRef.current.roomId;

    useEffect(() => {
      const targetRoom = routeRoomId || roomId;
      if (targetRoom !== cinemaRoomId) setCinemaRoomId(targetRoom);
      setActiveRoomId(targetRoom);
    }, [routeRoomId, roomId, cinemaRoomId, setCinemaRoomId]);

    void activeRoomId;
  };
}

async function runScenario(componentFactory, shape) {
  const rt = createRuntime(componentFactory(makeParamsFactory(shape)));
  rt.start();
  await rt.flush();
  return rt;
}

// ---------------------------------------------------------------------------
// ① 行为层：修复前必然循环
// ---------------------------------------------------------------------------
test('L1 修复前：string[] 参数触发无限渲染循环', async () => {
  const rt = await runScenario(legacyComponent, 'array');
  assert.ok(rt.loopError, '旧写法在 string[] 参数下应触发 Maximum update depth exceeded');
  assert.match(String(rt.loopError.message), /Maximum update depth exceeded/);
});

test('L2 修复前：string 参数不循环（对照，证明循环由数组引用引起）', async () => {
  const rt = await runScenario(legacyComponent, 'string');
  assert.equal(rt.loopError, null, 'string 参数不应循环');
  assert.ok(rt.renderCount <= 3, `string 参数渲染次数应很少，实际 ${rt.renderCount}`);
});

// ---------------------------------------------------------------------------
// ② 行为层：修复后所有输入均收敛
// ---------------------------------------------------------------------------
test('L3 修复后：string[] 参数收敛，不再循环', async () => {
  const rt = await runScenario(fixedComponent, 'array');
  assert.equal(rt.loopError, null, `修复后不应循环，实际错误：${rt.loopError && rt.loopError.message}`);
  assert.ok(rt.renderCount <= 3, `修复后渲染次数应很少，实际 ${rt.renderCount}`);
});

test('L4 修复后：string 参数收敛', async () => {
  const rt = await runScenario(fixedComponent, 'string');
  assert.equal(rt.loopError, null);
  assert.ok(rt.renderCount <= 3, `实际 ${rt.renderCount}`);
});

test('L5 修复后：无参数收敛', async () => {
  const rt = await runScenario(fixedComponent, 'none');
  assert.equal(rt.loopError, null);
  assert.ok(rt.renderCount <= 3, `实际 ${rt.renderCount}`);
});

// ---------------------------------------------------------------------------
// ③ 源码契约层：真实 cinema.tsx 必须已归一化并移除不稳定依赖
// ---------------------------------------------------------------------------
test('S1 cinema.tsx 存在 routeRoomId 归一化（Array.isArray 分支）', () => {
  const src = fs.readFileSync(cinemaPath, 'utf8');
  assert.match(
    src,
    /const\s+routeRoomId\s*=\s*Array\.isArray\(\s*params\.roomId\s*\)\s*\?\s*params\.roomId\[0\]\s*:\s*params\.roomId/,
    '应存在 routeRoomId = Array.isArray(params.roomId) ? params.roomId[0] : params.roomId',
  );
});

test('S2 放映厅房间号 effect 依赖数组不得直接使用 params.roomId', () => {
  const src = fs.readFileSync(cinemaPath, 'utf8');
  // 定位包含 setActiveRoomId 的 effect 的依赖数组
  const depArrays = [...src.matchAll(/\},\s*\[([^\]]*)\]\s*\);/g)].map((m) => m[1]);
  const offending = depArrays.filter((d) => /\bparams\.roomId\b/.test(d));
  assert.equal(
    offending.length,
    0,
    `不应存在以 params.roomId 为依赖的 effect，发现：${JSON.stringify(offending)}`,
  );
});

test('S3 setActiveRoomId 不得直接写入 params.roomId（避免写入不稳定数组）', () => {
  const raw = fs.readFileSync(cinemaPath, 'utf8');
  // 剥离注释，避免注释中描述旧写法的文字造成误判
  const src = raw
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
  assert.doesNotMatch(
    src,
    /setActiveRoomId\(\s*params\.roomId\s*\)/,
    'setActiveRoomId 不应直接接收 params.roomId',
  );
});

test('S4 房间号 effect 依赖数组应包含 routeRoomId', () => {
  const src = fs.readFileSync(cinemaPath, 'utf8');
  assert.match(
    src,
    /\[\s*routeRoomId\s*,\s*roomId\s*,\s*cinemaRoomId\s*,\s*setCinemaRoomId\s*,\s*currentOwnerKey\s*\]/,
    '房间号 effect 依赖数组应使用 routeRoomId',
  );
});
// --- END OF FILE tests/security/p21_cinemaRoomIdLoop.test.mjs ---
