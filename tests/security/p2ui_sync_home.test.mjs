import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { getSyncHomeGeometry, syncHomeColors } from '../../src/components/home/syncHomeDesign.ts';
import { getDeviceLayout } from '../../src/components/ui/adaptiveLayout.ts';

test('Sync Home responsive geometry matches Phone, iPad Portrait, and iPad Landscape Figma specs', () => {
  const phone = getSyncHomeGeometry(getDeviceLayout(402, 874), 402);
  assert.equal(phone.tablet, false);
  assert.equal(phone.landscape, false);
  assert.equal(phone.inset, 24);
  assert.equal(phone.entryHeight, 136);

  const portrait = getSyncHomeGeometry(getDeviceLayout(834, 1194), 834);
  assert.equal(portrait.tablet, true);
  assert.equal(portrait.landscape, false);
  assert.equal(portrait.inset, 40);
  assert.equal(portrait.entryHeight, 144);

  const landscape = getSyncHomeGeometry(getDeviceLayout(1194, 834), 1194);
  assert.equal(landscape.tablet, true);
  assert.equal(landscape.landscape, true);
  assert.equal(landscape.rightColumnWidth, 410);
});

test('Sync Home light and dark color tokens match Figma Page 06', () => {
  assert.equal(syncHomeColors.light.pageBg, '#f2f2f7');
  assert.equal(syncHomeColors.light.cardBg, '#ffffff');
  assert.equal(syncHomeColors.light.accentCinema, '#007aff');
  assert.equal(syncHomeColors.light.accentChat, '#34a853');
  assert.equal(syncHomeColors.light.accentHealth, '#d66c8b');

  assert.equal(syncHomeColors.dark.pageBg, '#202124');
  assert.equal(syncHomeColors.dark.cardBg, '#28292d');
  assert.equal(syncHomeColors.dark.accentCinema, '#409cff');
  assert.equal(syncHomeColors.dark.accentChat, '#68c39c');
  assert.equal(syncHomeColors.dark.accentHealth, '#d992a8');
});

test('HomeScreen wires live health, partner profile (owner-isolated), and watch history', () => {
  const source = readFileSync(new URL('../../src/app/(tabs)/index.tsx', import.meta.url), 'utf8');
  assert.match(source, /useHealthData\(\)/);
  assert.match(source, /useWatchHistory\(user\?\.id \?\? null, authEpoch\)/);
  assert.match(source, /isOwnerKeyCurrent\(ownerSnapshot\)/);
  assert.match(source, /router\.navigate\('\/cinema-home'\)/);
  assert.match(source, /router\.navigate\('\/chat'\)/);
  assert.match(source, /router\.push\('\/health'\)/);
  assert.match(source, /router\.push\('\/browser'\)/);
});
