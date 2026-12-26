import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  healthColors,
  getHealthLayoutGeometry,
  formatHealthDateLabel,
} from '../../src/components/health/healthDesign.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

test('p2ui health: Figma Page 05 light & dark semantic tokens match design specs', () => {
  assert.equal(healthColors.light.pageBg, '#f6f6f8');
  assert.equal(healthColors.light.cardBg, '#ffffff');
  assert.equal(healthColors.light.water, '#007aff');
  assert.equal(healthColors.light.diet, '#c8752b');
  assert.equal(healthColors.dark.pageBg, '#202124');
  assert.equal(healthColors.dark.cardBg, '#292a2e');
  assert.equal(healthColors.dark.water, '#409cff');
  assert.equal(healthColors.dark.diet, '#e9a15c');
});

test('p2ui health: getHealthLayoutGeometry scales columns across Phone, iPad Portrait, and iPad Landscape', () => {
  const phone = getHealthLayoutGeometry('compact', 402);
  assert.equal(phone.tablet, false);
  assert.equal(phone.columns, 1);

  const portrait = getHealthLayoutGeometry('tablet-portrait', 834);
  assert.equal(portrait.tablet, true);
  assert.equal(portrait.columns, 2);

  const landscape = getHealthLayoutGeometry('tablet-landscape', 1194);
  assert.equal(landscape.tablet, true);
  assert.equal(landscape.columns, 3);
});

test('p2ui health: formatHealthDateLabel formats month, day, and Chinese weekday', () => {
  const sample = new Date(2026, 11, 5); // 2026-12-05 Saturday
  assert.equal(formatHealthDateLabel(sample), '12月5日 星期六');
});

test('p2ui health: Health screen preserves FINAL-2 date anomaly notice, 3-segment Figma parity, and second-level detail routing', () => {
  const indexSrc = read('src/app/health/index.tsx');
  assert.match(indexSrc, /dateAnomalyNotice/);
  assert.match(indexSrc, /clearDateAnomalyNotice/);
  assert.match(indexSrc, /SevenDaySparkBars/);
  assert.match(indexSrc, /key: 'summary'/);
  assert.match(indexSrc, /key: 'sharing'/);
  assert.match(indexSrc, /key: 'browse'/);
  assert.match(indexSrc, /每日饮水目标/);
  assert.match(indexSrc, /健康分类/);
  assert.match(indexSrc, /\/health\/\[category\]/);

  const detailSrc = read('src/app/health/[category].tsx');
  assert.match(detailSrc, /sessionOwnerKey=\{currentSessionOwnerKey\}/);
  assert.match(detailSrc, /selectionId=\{selectedMealSelectionId\}/);
  assert.match(detailSrc, /WaterProgress/);
  assert.match(detailSrc, /MealDetailSheet/);
  assert.match(detailSrc, /FigmaDetailBarChart/);
});

test('p2ui polish: Auth screen preserves password strength check, error sanitization, and account memory', () => {
  const src = read('src/app/auth.tsx');
  assert.match(src, /mapAuthError/);
  assert.match(src, /validatePassword/);
  assert.match(src, /rememberAccount/);
  assert.match(src, /GlassSurface/);
});

test('p2ui health & polish: all files obey cross-platform hygiene rules', () => {
  const files = [
    'src/components/health/healthDesign.ts',
    'src/app/health/index.tsx',
    'src/app/health/[category].tsx',
    'src/components/MealListItem.tsx',
    'src/components/WaterProgress.tsx',
    'src/app/auth.tsx',
    'src/app/private/index.tsx',
    'src/app/(tabs)/space.tsx',
  ];
  for (const rel of files) {
    const src = read(rel);
    assert.doesNotMatch(src, /figma\.com\/api\/mcp\/asset/, `${rel} must not contain temporary Figma asset URLs`);
    assert.doesNotMatch(src, /BlurView/, `${rel} must not mount raw BlurView`);
    assert.doesNotMatch(src, /StyleSheet\.absoluteFillObject/, `${rel} must not use removed absoluteFillObject`);
    assert.doesNotMatch(src, /Dimensions\.get\(['"]window['"]\)/, `${rel} must not use static Dimensions.get('window')`);
  }
});
