import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  profileColors,
  getProfileLayoutGeometry,
  getInitialChar,
} from '../../src/components/profile/profileDesign.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

test('p2ui profile: Figma Page 08 light & dark tokens match design specs', () => {
  assert.equal(profileColors.light.pageBg, '#f2f2f7');
  assert.equal(profileColors.light.settingsBg, '#f6f6f8');
  assert.equal(profileColors.light.cardBg, '#ffffff');
  assert.equal(profileColors.light.accent, '#007aff');
  assert.equal(profileColors.dark.pageBg, '#202124');
  assert.equal(profileColors.dark.cardBg, '#292a2e');
  assert.equal(profileColors.dark.accent, '#409cff');
  assert.equal(profileColors.light.coverGradient.length, 3);
  assert.equal(profileColors.dark.coverGradient.length, 3);
});

test('p2ui profile: getProfileLayoutGeometry adapts across Phone, iPad Portrait, and iPad Landscape', () => {
  const phone = getProfileLayoutGeometry('compact', 402);
  assert.equal(phone.tablet, false);
  assert.equal(phone.twoColumn, false);
  assert.equal(phone.coverHeight, 136);
  assert.equal(phone.inset, 20);

  const tabletPortrait = getProfileLayoutGeometry('tablet-portrait', 834);
  assert.equal(tabletPortrait.tablet, true);
  assert.equal(tabletPortrait.twoColumn, false);
  assert.equal(tabletPortrait.topPadding, 84);
  assert.ok(tabletPortrait.maxWidth <= 600);

  const tabletLandscape = getProfileLayoutGeometry('tablet-landscape', 1194);
  assert.equal(tabletLandscape.tablet, true);
  assert.equal(tabletLandscape.twoColumn, true);
  assert.ok(tabletLandscape.leftColumnWidth > 350);
  assert.equal(tabletLandscape.columnGap, 28);
});

test('p2ui profile: getInitialChar extracts safe uppercase initial across ASCII, CJK, and empty strings', () => {
  assert.equal(getInitialChar('sync_1024'), 'S');
  assert.equal(getInitialChar('林同学'), '林');
  assert.equal(getInitialChar('   '), 'S');
  assert.equal(getInitialChar(null, '?'), '?');
});

test('p2ui profile: Liquid Glass Dock is enabled across all four primary tabs including profile', () => {
  const src = read('src/components/CustomTabBar.tsx');
  assert.match(src, /currentRouteName === 'index'/);
  assert.match(src, /currentRouteName === 'chat'/);
  assert.match(src, /currentRouteName === 'profile'/);
});

test('p2ui profile: Profile main screen wires live profile, health, friends, watch history, and favorites', () => {
  const src = read('src/app/(tabs)/profile.tsx');
  assert.match(src, /useProfileCache/);
  assert.match(src, /useHealthData/);
  assert.match(src, /from\('friends'\)/);
  assert.match(src, /useChatFavorites/);
  assert.match(src, /useWatchHistory/);
  assert.match(src, /useOwnerKey/);
});

test('p2ui profile: Tablet Settings renders selected detail screen inline in right pane', () => {
  const settings = read('src/app/settings.tsx');
  assert.match(settings, /SettingsSplitContext\.Provider/);
  assert.match(settings, /DETAIL_SCREEN_MAP/);
  assert.match(settings, /setSelectedRoute\(item\.route\)/);
});

test('p2ui profile: Account Info, Bind Partner, and Settings preserve all security & validation guards', () => {
  const accountInfo = read('src/app/account_info.tsx');
  assert.match(accountInfo, /validateNickname/);
  assert.match(accountInfo, /validateSyncId/);
  assert.match(accountInfo, /get_server_time/);
  assert.match(accountInfo, /get_active_partner_id/);

  const settings = read('src/app/settings.tsx');
  assert.match(settings, /signOut/);
  assert.match(settings, /退出登录失败/);

  const security = read('src/app/settings/security.tsx');
  assert.match(security, /delete_my_account/);
  assert.match(security, /clearCurrentUserLocalState/);
  assert.match(security, /isCurrentUserV2Key/);
});

test('p2ui profile: all rebuilt Profile & Settings files pass cross-platform hygiene rules', () => {
  const files = [
    'src/components/profile/profileDesign.ts',
    'src/components/profile/ProfileMainView.tsx',
    'src/components/settings/SettingsPage.tsx',
    'src/components/settings/SwitchRow.tsx',
    'src/app/(tabs)/profile.tsx',
    'src/app/account_info.tsx',
    'src/app/bind_partner.tsx',
    'src/app/settings.tsx',
    'src/app/settings/accounts.tsx',
    'src/app/settings/appearance.tsx',
    'src/app/settings/chat.tsx',
    'src/app/settings/download.tsx',
    'src/app/settings/health.tsx',
    'src/app/settings/more.tsx',
    'src/app/settings/notifications.tsx',
    'src/app/settings/privacy-policy.tsx',
    'src/app/settings/privacy.tsx',
    'src/app/settings/security.tsx',
    'src/app/settings/storage.tsx',
    'src/app/moments/index.tsx',
  ];
  for (const rel of files) {
    const src = read(rel);
    assert.doesNotMatch(src, /figma\.com\/api\/mcp\/asset/, `${rel} must not contain temporary Figma asset URLs`);
    assert.doesNotMatch(src, /BlurView/, `${rel} must not mount raw BlurView (use GlassSurface)`);
    assert.doesNotMatch(src, /StyleSheet\.absoluteFillObject/, `${rel} must not use removed absoluteFillObject`);
    assert.doesNotMatch(src, /Dimensions\.get\(['"]window['"]\)/, `${rel} must not use static Dimensions.get('window')`);
  }
});
