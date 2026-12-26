import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { createCinemaOrientationOwner } from '../../src/components/cinema/cinemaOrientationOwner.ts';

function orientationFixture() {
  const calls = [];
  let applied = 'portrait';
  const claim = createCinemaOrientationOwner((mode) => new Promise((resolve, reject) => {
    calls.push({
      mode,
      complete() { applied = mode; resolve(); },
      refuse() { reject(new Error('OS rejected lock')); },
    });
  }));
  return { calls, claim, get applied() { return applied; } };
}

test('older tablet request settles before the focused fullscreen player dispatches its native lock', async () => {
  const f = orientationFixture();
  const leaveHome = f.claim('adaptive');
  await setImmediate();
  assert.equal(f.calls[0].mode, 'adaptive');
  const leaveNormal = f.claim('portrait');
  leaveHome();
  leaveNormal();
  const leaveFullscreen = f.claim('landscape');
  await setImmediate();
  assert.equal(f.calls.length, 1);
  f.calls[0].complete();
  await setImmediate();
  assert.equal(f.calls[1].mode, 'landscape');
  f.calls[1].complete();
  assert.equal(f.applied, 'landscape');
  leaveFullscreen();
  await setImmediate();
  assert.equal(f.calls[2].mode, 'portrait');
  f.calls[2].complete();
});

test('quick fullscreen exit and Tab refocus converge to the latest owner, including stale cleanup', async () => {
  const f = orientationFixture();
  const leaveFullscreen = f.claim('landscape');
  await setImmediate();
  const leaveNormal = f.claim('portrait');
  const leaveHome = f.claim('adaptive');
  leaveFullscreen();
  leaveNormal();
  leaveFullscreen();
  f.calls[0].complete();
  await setImmediate();
  assert.deepEqual(f.calls.map(({ mode }) => mode), ['landscape', 'adaptive']);
  f.calls[1].complete();
  leaveHome();
  await setImmediate();
  assert.equal(f.calls[2].mode, 'portrait');
  f.calls[2].complete();
});

test('a refused lock does not loop and does not block the next focused route', async () => {
  const f = orientationFixture();
  const leaveHome = f.claim('adaptive');
  await setImmediate();
  f.calls[0].refuse();
  await setImmediate();
  assert.equal(f.calls.length, 1);
  leaveHome();
  const leaveFullscreen = f.claim('landscape');
  await setImmediate();
  assert.equal(f.calls[1].mode, 'landscape');
  f.calls[1].complete();
  leaveFullscreen();
  await setImmediate();
  f.calls[2].complete();
});

test('fullscreen screen lock pins current orientation and restores landscape on unlock without portrait flash', async () => {
  const f = orientationFixture();
  const leaveRoot = f.claim('adaptive');
  await setImmediate();
  f.calls[0].complete();

  let leaveFullscreen = f.claim('landscape');
  await setImmediate();
  assert.equal(f.calls[1].mode, 'landscape');
  f.calls[1].complete();

  // Lock screen inside fullscreen: release landscape + claim locked in the same turn
  leaveFullscreen();
  leaveFullscreen = f.claim('locked');
  await setImmediate();
  assert.equal(f.calls[2].mode, 'locked');
  f.calls[2].complete();

  // Unlock screen inside fullscreen: coalesce straight back to landscape
  leaveFullscreen();
  leaveFullscreen = f.claim('landscape');
  await setImmediate();
  assert.equal(f.calls[3].mode, 'landscape');
  f.calls[3].complete();

  // Re-lock and unmount: automatically restores root adaptive lease
  leaveFullscreen();
  leaveFullscreen = f.claim('locked');
  await setImmediate();
  assert.equal(f.calls[4].mode, 'locked');
  f.calls[4].complete();

  leaveFullscreen();
  await setImmediate();
  assert.equal(f.calls[5].mode, 'adaptive');
  f.calls[5].complete();
  leaveRoot();
  await setImmediate();
  f.calls[6].complete();
});

const glassCode = ts.transpileModule(readFileSync('src/components/ui/GlassSurface.tsx','utf8'), {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const flatten = (styles) => Array.isArray(styles) ? Object.assign({}, ...styles.map(flatten)) : styles;
const element = (type, props) => ({ type, props });

// 🧊 Android 玻璃材质模块 stub：与 src/components/ui/androidBlur.ts 的真实导出保持一致。
//    所有者已取消 Android 真实模糊恢复计划，Android 一律使用重构前「半透明纯色材质」，
//    因此这里不再提供模糊开关 / 白名单，只保留原版材质常量。
const androidBlurStub = {
  GLASS_BLUR_INTENSITY: 34,
  GLASS_TINT_LIGHT: 'rgba(255,255,255,0.09)',
  GLASS_TINT_DARK: 'rgba(0,0,0,0.17)',
  ANDROID_GLASS_MATERIAL_DARK: 'rgba(28,28,30,0.95)',
  ANDROID_GLASS_MATERIAL_LIGHT: 'rgba(250,250,250,0.95)',
  isAndroidBlurAllowed: () => false,
};

function materials({ os, version, capabilities = null, transparent = true, contrast = false }) {
  const module = { exports: {} };
  const require = (name) => {
    switch (name) {
      case 'react': return { useEffect() {}, useState: initial => [os === 'ios' ? !transparent : contrast || initial] };
      case 'react/jsx-runtime': return { jsx: element, jsxs: element, Fragment: 'Fragment' };
      case 'react-native': return { Platform: { OS: os, Version: version }, StyleSheet: {
        flatten, create: (rules) => rules, absoluteFill: { position: 'absolute' }, hairlineWidth: 0.5,
      }, View: 'View' };
      case 'expo': return {
        requireOptionalNativeModule: () => capabilities,
        requireNativeView(moduleName, viewName) {
          assert.deepEqual([moduleName, viewName], ['ExpoGlassEffect', 'GlassView']);
          assert.ok(capabilities?.isLiquidGlassAvailable && capabilities.isGlassEffectAPIAvailable);
          return 'NativeGlassView';
        },
      };
      case 'expo-blur': return { BlurView: 'BlurView' };
      case 'expo-linear-gradient': return { LinearGradient: 'LinearGradient' };
      case './androidBlur': return androidBlurStub;
      default: throw new Error(`Unexpected dependency ${name}`);
    }
  };
  runInNewContext(glassCode, { require, exports: module.exports });
  return module.exports.default;
}

function descendants(node) {
  if (Array.isArray(node)) return node.flatMap(descendants);
  return node?.props ? [node, ...descendants(node.props.children)] : [];
}

// 🧊 Android 玻璃材质：所有者已取消真实模糊恢复计划，Android 一律使用重构前
//    「半透明纯色材质」（95% 不透明纯色），永不挂载 BlurView / LinearGradient。
//    以下断言冻结该策略，防止后续改动无意中重新引入 BlurView + blurTarget 采样链
//    （该采样链曾导致 Android 原生崩溃）。
for (const [label, dark, expectedTint] of [
  ['multicolor', false, 'rgba(250,250,250,0.95)'],
  ['image sample', true, 'rgba(28,28,30,0.95)'],
  ['light', false, 'rgba(250,250,250,0.95)'],
  ['dark', true, 'rgba(28,28,30,0.95)'],
]) {
  test(`Android ${label}: surface renders a single semi-transparent material`, () => {
    const target = { current: {} };
    const Surface = materials({ os: 'android', version: 34 });
    const output = Surface({ dark, blurTarget: target, radius: 24, style: { borderBottomRightRadius: 8 } });
    const layers = descendants(output);
    assert.ok(!layers.some(layer => layer.type === 'BlurView'), 'Android must never mount BlurView');
    assert.ok(!layers.some(layer => layer.type === 'LinearGradient'), 'Android must not use LinearGradient glass');
    const clip = layers.find(layer => layer.props.pointerEvents === 'none');
    assert.equal(flatten(clip.props.style).borderRadius, 24);
    assert.equal(flatten(clip.props.style).borderBottomRightRadius, 8);
    const fills = layers.map(({ props }) => flatten(props.style)).filter(style => style?.backgroundColor);
    assert.equal(fills.length, 1);
    assert.equal(fills[0].backgroundColor, expectedTint);
    assert.ok(!layers.some(({ props }) => flatten(props.style)?.borderColor));
  });
}

test('Android surface ignores androidBlur whitelist and never mounts BlurView', () => {
  const target = { current: {} };
  const Surface = materials({ os: 'android', version: 34 });
  const output = Surface({ dark: false, blurTarget: target, androidBlur: 'tabDock', radius: 32 });
  const layers = descendants(output);
  assert.ok(!layers.some(layer => layer.type === 'BlurView'), 'Android must never mount BlurView');
  const fills = layers.map(({ props }) => flatten(props.style)).filter(style => style?.backgroundColor);
  assert.equal(fills.length, 1);
  assert.equal(fills[0].backgroundColor, 'rgba(250,250,250,0.95)');
});

test('Android surface without blurTarget still renders the same semi-transparent material', () => {
  const Surface = materials({ os: 'android', version: 34 });
  const layers = descendants(Surface({ dark: true, androidBlur: 'tabDock', radius: 32 }));
  assert.ok(!layers.some(layer => layer.type === 'BlurView'), 'no BlurView');
  const fills = layers.map(({ props }) => flatten(props.style)).filter(style => style?.backgroundColor);
  assert.equal(fills.length, 1);
  assert.equal(fills[0].backgroundColor, 'rgba(28,28,30,0.95)');
});

test('Android accessibility high-contrast uses an opaque fallback without native blur', () => {
  const Surface = materials({ os: 'android', version: 34, contrast: true });
  const layers = descendants(Surface({ dark: true, blurTarget: { current: {} }, style: { borderRadius: 18 } }));
  assert.ok(!layers.some(layer => layer.type === 'BlurView' || layer.type === 'LinearGradient'));
  assert.ok(layers.some(({ props }) => flatten(props.style)?.backgroundColor === '#343537'));
  assert.equal(flatten(layers.find(layer => layer.props.pointerEvents === 'none').props.style).borderRadius, 18);
});

test('iOS selects native interactive glass only with both native capabilities and transparency enabled', () => {
  const capabilities = { isLiquidGlassAvailable: true, isGlassEffectAPIAvailable: true };
  for (const [flags, transparent, expected] of [
    [capabilities, true, 'NativeGlassView'],
    [capabilities, false, 'View'],
    [{ ...capabilities, isGlassEffectAPIAvailable: false }, true, 'View'],
    [{ ...capabilities, isLiquidGlassAvailable: false }, true, 'View'],
    [null, true, 'View'],
  ]) {
    const Surface = materials({ os: 'ios', version: 27, capabilities: flags, transparent });
    const output = Surface({ dark: false, radius: 12 });
    assert.equal(output.type, expected);
    if (expected === 'NativeGlassView') {
      assert.equal(output.props.isInteractive, true);
      assert.equal(flatten(output.props.style).borderRadius, 12);
    }
  }
});
