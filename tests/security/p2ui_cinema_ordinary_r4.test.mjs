import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

import { getOrdinaryLayoutGeometry } from '../../src/components/cinema/cinemaOrdinaryDesign.ts';
import { getDeviceLayout } from '../../src/components/ui/adaptiveLayout.ts';

const frames = [
  { id: '37:404', viewport: [402, 874], video: [20, 132, 362, 204], toolbar: [20, 790, 362, 64], drawer: [20, 488, 362, 366], columns: 6 },
  { id: '58:739', viewport: [834, 1194], video: [40, 130, 754, 424], toolbar: [236, 1030, 362, 64], drawer: [40, 848, 754, 320], columns: 8 },
  { id: '58:799', viewport: [1194, 834], video: [40, 130, 704, 396], toolbar: [416, 650, 362, 64], drawer: [752, 230, 402, 410], columns: 5 },
];

for (const { id, viewport: [width, height], video, toolbar, drawer, columns } of frames) {
  test(`ordinary ${id}: responsive geometry profiles preserve video, toolbar and all-episode sheet slots`, () => {
    const geometry = getOrdinaryLayoutGeometry(getDeviceLayout(width, height));
    const contentWidth = width - 2 * geometry.inset;
    const videoWidth = geometry.split ? contentWidth - geometry.rightColumnWidth - geometry.splitGap - geometry.splitEndInset : contentWidth;
    const toolbarWidth = geometry.toolbarWidth ?? contentWidth;
    const sheetWidth = geometry.sheet.width ?? contentWidth;

    assert.deepEqual([
      geometry.inset,
      geometry.headerTop + 50 + geometry.gap.headerToVideo,
      videoWidth,
      videoWidth / geometry.videoAspect,
    ], video);
    assert.deepEqual([
      (width - toolbarWidth) / 2,
      height - geometry.toolbarBottom - geometry.toolbarHeight,
      toolbarWidth,
      geometry.toolbarHeight,
    ], toolbar);
    assert.deepEqual([
      width - geometry.inset - sheetWidth,
      height - geometry.sheet.bottom - geometry.sheet.height,
      sheetWidth,
      geometry.sheet.height,
    ], drawer);
    assert.equal(geometry.sheet.columns, columns);
  });
}

function speedControlProps(handlers) {
  const localRequire = createRequire(import.meta.url);
  const componentSource = readFileSync(
    new URL('../../src/components/cinema/PlaybackSpeedButton.tsx', import.meta.url),
    'utf8',
  );
  const { outputText } = ts.transpileModule(componentSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  });
  const sandbox = {
    exports: {},
    require: (id) => id === 'react-native' ? { Platform: { OS: 'web' }, View: 'View' } : localRequire(id),
  };
  runInNewContext(outputText, sandbox);
  return sandbox.exports.default(handlers).props;
}

test('speed control terminates a canceled gesture without dispatching the release action', () => {
  const events = [];
  const props = speedControlProps({
    onSpeedPressIn: () => events.push('begin'),
    onSpeedPressOut: () => events.push('release'),
    onSpeedPressCancel: () => events.push('cancel'),
  });

  assert.ok(props.onStartShouldSetResponder());
  props.onResponderGrant();
  props.onResponderTerminate();
  props.onResponderGrant();
  props.onResponderRelease();

  assert.deepEqual(events, ['begin', 'cancel', 'begin', 'release']);
});

test('speed control uses the activation callback for accessibility and ignores keyboard repeats', () => {
  const events = [];
  const props = speedControlProps({
    onSpeedPressIn: () => events.push('begin'),
    onSpeedPressOut: () => events.push('release'),
    onSpeedPressCancel: () => events.push('cancel'),
    onActivate: () => events.push('activate'),
  });

  const keyboard = (key, repeat) => ({
    nativeEvent: { key, repeat }, preventDefault: () => events.push('prevent'),
  });
  props.onKeyDown(keyboard('Enter', false));
  props.onKeyDown(keyboard(' ', true));
  props.onKeyDown(keyboard('ArrowRight', false));
  props.onAccessibilityAction({ nativeEvent: { actionName: 'activate' } });

  assert.deepEqual(events, ['prevent', 'activate', 'prevent', 'activate']);
});
