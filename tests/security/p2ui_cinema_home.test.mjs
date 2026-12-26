import './resolveWatchHistoryDependencies.mjs';
import { registerHooks } from 'node:module';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { getCinemaHomeGeometry } from '../../src/components/cinema/cinemaHomeDesign.ts';
import { getDeviceLayout } from '../../src/components/ui/adaptiveLayout.ts';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '../../hooks/browser/watchHistoryLogic'
        && context.parentURL?.endsWith('/src/components/cinema/cinemaHomeHistory.ts')) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});
const { prepareCinemaHomeResume, selectCinemaHomeHistory } =
  await import('../../src/components/cinema/cinemaHomeHistory.ts');

const record = (id, patch = {}) => ({
  id, mediaKey: id, recordKey: id, title: '示例', domain: 'example.org',
  pageUrl: 'https://example.org/play/show-1-2.html',
  episodePageUrl: 'https://example.org/play/show-1-3.html',
  episodeId: 3, episodeTitle: '', mediaUrl: 'https://example.org/media/demo.mp4', episodeLabel: '第3集',
  positionMillis: 120000, durationMillis: 900000, completed: false, lastWatchedAt: 123,
  ...patch,
});

test('landing resumes the validated episode page using the existing saved progress contract', () => {
  const item = record('saved');
  const result = prepareCinemaHomeResume(item);
  assert.equal(result.ok, true);
  assert.equal(result.task.pageUrl, item.episodePageUrl);
  assert.equal(result.task.mediaKey, item.mediaKey);
  assert.equal(result.task.seekSeconds, 120);
});

test('missing playable page cannot create a browser handoff; completed items restart', () => {
  const invalid = record('invalid', { pageUrl: '', episodePageUrl: 'about:blank' });
  assert.equal(prepareCinemaHomeResume(invalid).ok, false);
  assert.equal(prepareCinemaHomeResume(record('done', { completed: true })).task.seekSeconds, 0);
});

test('landing features the first resumable item without duplicating it or inventing history', () => {
  const input = [
    record('done', { completed: true }), record('active'), record('other'),
    record('older'), record('outside'),
  ];
  const result = selectCinemaHomeHistory(input);
  assert.equal(result.featured.id, 'active');
  assert.deepEqual(result.recent.map((item) => item.id), ['done', 'other', 'older']);
  assert.deepEqual(selectCinemaHomeHistory([]), { featured: undefined, recent: [] });
});

test('responsive geometry matches both tablet orientations and the phone frame', () => {
  const specs = [
    [402, 874, 'compact', 362, 224, 110, 88],
    [834, 1194, 'tablet-portrait', 754, 424, 238, 192],
    [1194, 834, 'tablet-landscape', 680, 382, 238, 171],
  ];
  for (const [width, height, layout, heroWidth, heroHeight, historyWidth, playCenter] of specs) {
    assert.equal(getDeviceLayout(width, height), layout);
    const geometry = getCinemaHomeGeometry(layout, width);
    assert.deepEqual([geometry.heroWidth, geometry.heroHeight, geometry.historyWidth],
      [heroWidth, heroHeight, historyWidth]);
    assert.equal(Math.round(parseFloat(geometry.playCenter) * heroHeight / 100), playCenter);
  }
  assert.equal(getDeviceLayout(844, 390), 'compact');
});

test('landing reader follows owner epoch and writes a single validated task before launching browser', () => {
  const source = readFileSync('src/app/(tabs)/cinema-home.tsx', 'utf8');
  assert.match(source, /<CinemaHomeContent key=\{ownerKey\} userId=\{user\?\.id \?\? null\} authEpoch=\{authEpoch\}/);
  assert.match(source, /useWatchHistory\(userId, authEpoch, \{ reportLoadStatus: true \}\)/);
  assert.match(source, /if \(!userId\) return;/);
  assert.match(source, /setPendingResume\(handoff\.task\);\s*setPendingUrl\(handoff\.task\.pageUrl\);\s*router\.push\('\/browser'\)/);
});

test('home-origin history offers its own browser transition and preserves legacy back default', () => {
  const history = readFileSync('src/app/browser/watch-history.tsx', 'utf8');
  assert.match(history, /leaveHistory: \(\) => void = \(\) => router\.back\(\)/);
  assert.match(history, /origin === 'cinema-home' \? \(\) => router\.replace\('\/browser'\) : undefined/);
});
