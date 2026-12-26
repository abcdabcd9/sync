import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInThisContext } from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const { getDeviceLayout } = await import('../../src/components/ui/adaptiveLayout.ts');
const module = { exports: {} };
const source = readFileSync(new URL('../../src/components/cinema/cinemaFullscreenDesign.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
runInThisContext(`(function (exports, require) { ${outputText}\n})`)(module.exports, (name) =>
  name === '../ui/adaptiveLayout' ? { getDeviceLayout } : require(name));
const { fullscreenPanelRect } = module.exports;

const examples = [
  { width: 874, height: 402, panels: { speed: [558, 72, 184, 246], more: [535, 118, 240, 200], episodes: [502, 18, 324, 366], invite: [225, 18, 424, 366] } },
  { width: 1194, height: 834, panels: { speed: [886, 492, 184, 246], more: [863, 538, 240, 200], episodes: [814, 187, 340, 460], invite: [385, 197, 424, 440] } },
];

for (const { width, height, panels } of examples) {
  for (const [panel, expected] of Object.entries(panels)) {
    test(`fullscreen ${width}×${height}: ${panel} uses the frozen panel frame`, () => {
      const actual = fullscreenPanelRect(panel, width, height);
      assert.deepEqual([actual.left, actual.top, actual.width, actual.height], expected);
    });
  }
}

test('fullscreen panels remain reachable in a compact landscape viewport', () => {
  for (const panel of ['speed', 'more', 'episodes', 'invite']) {
    const rect = fullscreenPanelRect(panel, 540, 300);
    assert.ok(rect.left >= 12 && rect.top >= 12);
    assert.ok(rect.left + rect.width <= 528 && rect.top + rect.height <= 288);
  }
});
