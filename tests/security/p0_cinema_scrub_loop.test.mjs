import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);

// ─────────────────────────────────────────────────────────────────────────────
// P0：影院「Maximum update depth exceeded」回归测试
//
// 真实调用栈：cinema.tsx beginScrub ← CinemaFullscreenControls onResponderGrant
//            ← dispatchResponderEvent ← dispatchSetState
//
// 根因：进度条 View 的 onResponderGrant 在组件重渲染（onLayout 更新 trackWidth、
//       previewScrub setState）后被 RN responder 系统重复派发，每次 grant 都再次
//       调用 onScrubStart + onScrubPreview → setState → 重渲染 → 再次 grant，
//       形成无限循环更新。
//
// 修复：进度条 grant/release/terminate 全部幂等（scrubGrantedRef），
//       cinema.tsx 拖动生命周期幂等（scrubActiveRef）+ 预览去重。
// ─────────────────────────────────────────────────────────────────────────────

// ── 1. 行为测试：CinemaFullscreenControls 进度条 responder 幂等 ──────────────

function loadFullscreenControls() {
  const source = readFileSync(
    new URL('../../src/components/cinema/CinemaFullscreenControls.tsx', import.meta.url),
    'utf8',
  );
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  });

  // 极简 React 运行时：createElement 返回带 props 的普通对象，便于遍历。
  // 每个组件实例持有独立的 hook 槽位，setState 会真实更新槽位并触发重渲染，
  // 以便复现「onLayout 更新 trackWidth → 重渲染」的真实链路。
  // 注意：hook 槽位按「调用顺序」分配，useRef/useState 必须共享同一个 cursor。
  const instance = { hooks: [], cursor: 0, render: null };
  const slot = (init) => {
    const i = instance.cursor++;
    if (!(i in instance.hooks)) instance.hooks[i] = init;
    return i;
  };
  const React = {
    createElement: (type, props, ...children) => ({ type, props: { ...(props || {}), children } }),
    useRef: (init) => {
      const i = slot({ current: init });
      return instance.hooks[i];
    },
    useState: (init) => {
      const i = slot(typeof init === 'function' ? init() : init);
      const set = (next) => {
        const value = typeof next === 'function' ? next(instance.hooks[i]) : next;
        if (value === instance.hooks[i]) return;
        instance.hooks[i] = value;
        instance.render?.();
      };
      return [instance.hooks[i], set];
    },
  };

  const passthrough = (name) => (props) => ({ type: name, props: props || {} });
  const View = passthrough('View');
  const Text = passthrough('Text');
  const Pressable = passthrough('Pressable');
  const Animated = { View: passthrough('Animated.View') };

  const stubs = {
    react: React,
    'expo-linear-gradient': { LinearGradient: passthrough('LinearGradient') },
    'react-native': {
      Animated, Platform: { OS: 'ios' }, Pressable, StyleSheet: { create: (s) => s, absoluteFill: {} },
      Text, View, useWindowDimensions: () => ({ width: 874, height: 402 }),
    },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) },
    './PlaybackSpeedButton': { default: passthrough('PlaybackSpeedButton') },
    './SeekPreviewBubble': { default: passthrough('SeekPreviewBubble') },
    // 全屏控制栏现在复用 EpisodeDrawer 的纯数字编号格式化函数（仅展示用）。
    './EpisodeDrawer': { formatEpisodeChipLabel: (label, index) => label || String(index + 1) },
    '../ui/GlassSurface': { default: passthrough('GlassSurface') },
    '../ui/SemanticIcon': { default: passthrough('SemanticIcon') },
    '../ui/SpringGlassPressable': { default: passthrough('SpringGlassPressable') },
    '../ui/glassControls': {
      glassControlColors: { dark: {}, light: {} }, glassControlType: {}, typeStyle: () => ({}),
    },
    '../ui/sharedTypography': { useSharedTypography: () => () => ({}) },
    './cinemaFullscreenDesign': {
      fullscreenGeometry: () => ({
        tablet: false, headerTop: 0, actionsBottom: 0, trackBottom: 0, edge: 0, danmakuWidth: 0,
      }),
    },
  };

  const sandbox = { exports: {}, require: (id) => (id in stubs ? stubs[id] : require(id)) };
  runInNewContext(outputText, sandbox);
  const Controls = sandbox.exports.default;
  // 把渲染函数暴露给 React 运行时，使 setState 能触发真实重渲染。
  // 注意：hook 槽位必须在多次渲染之间保持，因此 cursor 只在每次渲染开始时复位。
  const render = (props) => {
    instance.cursor = 0;
    instance.render = () => render(props);
    return Controls(props);
  };
  return render;
}

function findTrack(node) {
  if (!node || typeof node !== 'object') return null;
  const props = node.props || {};
  if (props.accessibilityLabel === '播放进度' && typeof props.onResponderGrant === 'function') return node;
  const children = props.children;
  const list = Array.isArray(children) ? children : children ? [children] : [];
  for (const child of list) {
    const found = findTrack(child);
    if (found) return found;
  }
  return null;
}

function mountTrack(handlers) {
  const Controls = loadFullscreenControls();
  const props = {
    position: 0, duration: 100, buffered: 0, playing: true,
    mediaTitle: 't', episodeLabel: 'e', syncLabel: 's', connected: true, rate: 1,
    onBack() {}, onTogglePlay() {}, onResync() {}, onOpenDanmakuInput() {},
    onSpeedPressIn() {}, onSpeedPressOut() {}, onSpeedPressCancel() {},
    onOpenSpeed() {}, onOpenEpisodes() {}, onNextEpisode() {}, onOpenMore() {},
    onOpenInvite() {}, onChangeMedia() {}, onExitFullscreen() {},
    ...handlers,
  };
  // 每次渲染都重新取最新的 track props，模拟真实重渲染后 responder 重新协商。
  const state = { track: null };
  const render = () => {
    const tree = Controls(props);
    const track = findTrack(tree);
    assert.ok(track, 'fullscreen track responder must exist');
    state.track = track.props;
  };
  render();
  // 真实设备上 onLayout 先于触摸派发，trackWidth 已就绪；测试中显式模拟该布局。
  // onLayout 会触发 setTrackWidth → 重渲染，因此之后必须重新渲染并取最新 track props。
  state.track.onLayout({ nativeEvent: { layout: { width: 100 } } });
  render();
  // 返回一个代理：始终转发到最近一次渲染的 track props。
  return new Proxy({}, {
    get: (_t, key) => state.track[key],
    has: (_t, key) => key in state.track,
  });
}

// 真实触摸事件中 locationX 是相对进度条自身的坐标，pageX = trackPageX + locationX。
// 进度条在屏幕上的左边缘固定为 1000；trackPageX 在 grant 时被设为 pageX - locationX，
// 因此 pageX = 1000 + offset 时，seekTime 计算出的偏移正好等于 offset。
const TRACK_LEFT = 1000;
const evt = (offset) => ({ nativeEvent: { pageX: TRACK_LEFT + offset, locationX: offset } });

test('fullscreen track: repeated grant enters scrub lifecycle only once', () => {
  const events = [];
  const props = mountTrack({
    onScrubStart: () => events.push('start'),
    onScrubPreview: (t) => events.push(`preview:${t}`),
    onScrubEnd: (t) => events.push(`end:${t}`),
    onScrubCancel: () => events.push('cancel'),
  });

  // 模拟 RN responder 因重渲染重复派发 grant（同一触摸序列）。
  props.onResponderGrant(evt(10));
  props.onResponderGrant(evt(10));
  props.onResponderGrant(evt(10));

  // 只有一次 start，preview 也只来自首次 grant。
  assert.deepEqual(events, ['start', 'preview:10']);
});

test('fullscreen track: repeated release performs a single real seek', () => {
  const events = [];
  const props = mountTrack({
    onScrubStart: () => events.push('start'),
    onScrubPreview: (t) => events.push(`preview:${t}`),
    onScrubEnd: (t) => events.push(`end:${t}`),
    onScrubCancel: () => events.push('cancel'),
  });

  props.onResponderGrant(evt(10));
  props.onResponderRelease(evt(20));
  props.onResponderRelease(evt(20)); // 重复 release 必须被忽略
  props.onResponderRelease(evt(20));

  assert.deepEqual(events, ['start', 'preview:10', 'end:20']);
});

test('fullscreen track: terminate after release does not double-cancel', () => {
  const events = [];
  const props = mountTrack({
    onScrubStart: () => events.push('start'),
    onScrubPreview: (t) => events.push(`preview:${t}`),
    onScrubEnd: (t) => events.push(`end:${t}`),
    onScrubCancel: () => events.push('cancel'),
  });

  props.onResponderGrant(evt(10));
  props.onResponderRelease(evt(20));
  props.onResponderTerminate(); // release 已结束，terminate 必须幂等忽略

  assert.deepEqual(events, ['start', 'preview:10', 'end:20']);
});

test('fullscreen track: system cancel without release restores once', () => {
  const events = [];
  const props = mountTrack({
    onScrubStart: () => events.push('start'),
    onScrubPreview: (t) => events.push(`preview:${t}`),
    onScrubEnd: (t) => events.push(`end:${t}`),
    onScrubCancel: () => events.push('cancel'),
  });

  props.onResponderGrant(evt(10));
  props.onResponderTerminate();
  props.onResponderTerminate(); // 重复 terminate 幂等

  assert.deepEqual(events, ['start', 'preview:10', 'cancel']);
});

test('fullscreen track: a fresh touch sequence after release starts a new scrub', () => {
  const events = [];
  const props = mountTrack({
    onScrubStart: () => events.push('start'),
    onScrubPreview: (t) => events.push(`preview:${t}`),
    onScrubEnd: (t) => events.push(`end:${t}`),
    onScrubCancel: () => events.push('cancel'),
  });

  props.onResponderGrant(evt(10));
  props.onResponderRelease(evt(20));
  props.onResponderGrant(evt(30)); // 新手势必须能重新进入
  props.onResponderRelease(evt(40));

  assert.deepEqual(events, ['start', 'preview:10', 'end:20', 'start', 'preview:30', 'end:40']);
});

test('fullscreen track: move before grant is ignored (no stray preview)', () => {
  const events = [];
  const props = mountTrack({
    onScrubStart: () => events.push('start'),
    onScrubPreview: (t) => events.push(`preview:${t}`),
    onScrubEnd: (t) => events.push(`end:${t}`),
    onScrubCancel: () => events.push('cancel'),
  });

  props.onResponderMove(evt(50)); // 未 grant，忽略
  assert.deepEqual(events, []);
});

// ── 2. 源码级断言：cinema.tsx 拖动生命周期幂等与预览去重 ─────────────────────

const cinemaSource = readFileSync(new URL('../../src/app/cinema.tsx', import.meta.url), 'utf8');

test('cinema.tsx: beginScrub guards re-entry with scrubActiveRef', () => {
  const begin = cinemaSource.slice(cinemaSource.indexOf('const beginScrub = useCallback'));
  const body = begin.slice(0, begin.indexOf('}, [player, setScrubbing]);'));
  assert.match(body, /if \(scrubActiveRef\.current\) return;/, 'beginScrub must early-return when already scrubbing');
  assert.match(body, /scrubActiveRef\.current = true;/, 'beginScrub must claim the scrub lock');
});

test('cinema.tsx: commitSeek and cancelScrub are idempotent', () => {
  const commit = cinemaSource.slice(cinemaSource.indexOf('const commitSeek = useCallback'));
  const commitBody = commit.slice(0, commit.indexOf('}, [player, performSeek, setScrubbing]);'));
  assert.match(commitBody, /if \(!scrubActiveRef\.current\) return;/, 'commitSeek must ignore release without active scrub');
  assert.match(commitBody, /scrubActiveRef\.current = false;/, 'commitSeek must release the scrub lock');

  const cancel = cinemaSource.slice(cinemaSource.indexOf('const cancelScrub = useCallback'));
  const cancelBody = cancel.slice(0, cancel.indexOf('}, [player, setScrubbing]);'));
  assert.match(cancelBody, /if \(!scrubActiveRef\.current\) return;/, 'cancelScrub must ignore terminate without active scrub');
  assert.match(cancelBody, /scrubActiveRef\.current = false;/, 'cancelScrub must release the scrub lock');
});

test('cinema.tsx: previewScrub dedupes identical progress and time', () => {
  const preview = cinemaSource.slice(cinemaSource.indexOf('const previewScrub = useCallback'));
  const body = preview.slice(0, preview.indexOf('}, [clampSeekTime]);'));
  assert.match(body, /progressRef\.current = p;/, 'previewScrub must update progressRef without redundant progress React state');
  assert.doesNotMatch(body, /player\.currentTime\s*=/, 'previewScrub must never write player.currentTime during scrub');
  assert.match(body, /if \(currentTimeRef\.current !== t\)/, 'previewScrub must skip identical time');
});

test('cinema.tsx: direct seek path preserved for accessibility / tap (seekDirect)', () => {
  assert.match(cinemaSource, /const seekDirect = useCallback/, 'seekDirect must exist');
  // onSeek 必须接 seekDirect，onScrubEnd 必须接 commitSeek，二者不可混用。
  const onSeekMatches = cinemaSource.match(/onSeek=\{seekDirect\}/g) || [];
  assert.equal(onSeekMatches.length, 2, 'both players must wire onSeek to seekDirect');
  const onScrubEndMatches = cinemaSource.match(/onScrubEnd=\{commitSeek\}/g) || [];
  assert.equal(onScrubEndMatches.length, 2, 'both players must wire onScrubEnd to commitSeek');
});

// ── 3. 普通播放器进度条：与全屏一致的幂等生命周期 ───────────────────────────

const ordinarySource = readFileSync(
  new URL('../../src/components/cinema/CinemaOrdinaryPlayer.tsx', import.meta.url),
  'utf8',
);

test('CinemaOrdinaryPlayer: track responder is idempotent like fullscreen', () => {
  assert.match(ordinarySource, /const scrubGrantedRef = React\.useRef\(false\)/, 'ordinary player must hold a scrub grant lock');
  // 进度条 responder 位于 trackTouch View（accessibilityLabel="播放进度"），
  // 视频区另有长按倍速 responder，因此必须从进度条锚点开始切片。
  const anchor = ordinarySource.indexOf('style={styles.trackTouch}');
  assert.ok(anchor > 0, 'ordinary trackTouch responder must exist');
  const track = ordinarySource.slice(anchor);
  const grantBody = track.slice(track.indexOf('onResponderGrant'), track.indexOf('onResponderMove'));
  assert.match(grantBody, /if \(scrubGrantedRef\.current\) return;/, 'ordinary grant must be idempotent');
  assert.match(grantBody, /scrubGrantedRef\.current = true;/, 'ordinary grant must claim the lock');

  const releaseBody = track.slice(track.indexOf('onResponderRelease'), track.indexOf('onResponderTerminate'));
  assert.match(releaseBody, /if \(!scrubGrantedRef\.current\) return;/, 'ordinary release must ignore duplicate release');
  assert.match(releaseBody, /scrubGrantedRef\.current = false;/, 'ordinary release must clear the lock');

  const terminateBody = track.slice(track.indexOf('onResponderTerminate'), track.indexOf('onResponderTerminationRequest'));
  assert.match(terminateBody, /if \(!scrubGrantedRef\.current\) return;/, 'ordinary terminate must be idempotent');
  assert.match(terminateBody, /scrubGrantedRef\.current = false;/, 'ordinary terminate must clear the lock');
});

test('CinemaOrdinaryPlayer: accessibility seek still bypasses scrub lifecycle', () => {
  // 无障碍 increment/decrement 直接调用 onSeek（= seekDirect），不经过 beginScrub。
  assert.match(ordinarySource, /onAccessibilityAction=\{\(\{ nativeEvent: \{ actionName \} \}\) => \{/);
  assert.match(ordinarySource, /onSeek\(Math\.max\(0, Math\.min\(duration, position \+ \(actionName === 'increment' \? 10 : -10\)\)\)\)/);
});

// ── 4. 手势互斥：拖动期间横向快进/长按倍速不得抢占 ───────────────────────────

test('cinema.tsx: pan responder respects scrub lock for gesture ownership', () => {
  // 横向快进分支必须占用同一把 scrubActiveRef 锁，避免与进度条拖动互相抢占。
  const move = cinemaSource.slice(cinemaSource.indexOf('onPanResponderMove: (evt, gestureState) => {'));
  const moveBody = move.slice(0, move.indexOf('onPanResponderRelease'));
  assert.match(moveBody, /scrubActiveRef\.current = true;/, 'horizontal fast-forward must claim the scrub lock');
  // release / terminate 必须释放锁，保证系统取消与生命周期清理。
  const release = cinemaSource.slice(cinemaSource.indexOf('onPanResponderRelease: (evt, gestureState) => {'));
  const releaseBody = release.slice(0, release.indexOf('onPanResponderTerminate'));
  assert.match(releaseBody, /scrubActiveRef\.current = false;/, 'pan release must clear the scrub lock');
  const terminate = cinemaSource.slice(cinemaSource.indexOf('onPanResponderTerminate: () => {'));
  const terminateBody = terminate.slice(0, terminate.indexOf('useLayoutEffect'));
  assert.match(terminateBody, /scrubActiveRef\.current = false;/, 'pan terminate must clear the scrub lock');
});

test('cinema.tsx: polling effect keeps currentTimeRef in sync (no stale dedupe)', () => {
  const start = cinemaSource.indexOf('const syncPlayerTimeToState = useCallback(() => {');
  assert.ok(start > 0, 'syncPlayerTimeToState must exist');
  const effect = cinemaSource.slice(start);
  const body = effect.slice(0, effect.indexOf('clearInterval(interval);'));
  const occurrences = body.match(/currentTimeRef\.current = cur;/g) || [];
  assert.ok(occurrences.length >= 2, 'both syncPlayerTimeToState and interval must update currentTimeRef');
});
