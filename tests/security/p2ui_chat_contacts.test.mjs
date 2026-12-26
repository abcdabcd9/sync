import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  chatColors,
  pickAvatarSwatch,
  formatConversationTime,
  getChatLayoutGeometry,
} from '../../src/components/chat/chatDesign.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

test('p2ui chat: Figma design tokens cover light & dark palettes and 4 deterministic avatar swatches', () => {
  assert.equal(chatColors.light.pageBg, '#f2f2f7');
  assert.equal(chatColors.light.cardBg, '#ffffff');
  assert.equal(chatColors.light.accent, '#007aff');
  assert.equal(chatColors.dark.pageBg, '#202124');
  assert.equal(chatColors.dark.cardBg, '#28292d');
  assert.equal(chatColors.dark.bubbleInBg, '#36373c');
  assert.equal(chatColors.dark.accent, '#409cff');
  assert.equal(chatColors.light.swatches.length, 4);
  assert.equal(chatColors.dark.swatches.length, 4);

  const s1 = pickAvatarSwatch('user-alpha-001', false);
  const s2 = pickAvatarSwatch('user-alpha-001', false);
  assert.deepEqual(s1, s2, 'pickAvatarSwatch must be deterministic for the same seed');

  const darkSwatch = pickAvatarSwatch('user-alpha-001', true);
  assert.ok(darkSwatch.bg.startsWith('#') && darkSwatch.text.startsWith('#'));
});

test('p2ui chat: formatConversationTime formats today, yesterday, older dates, and invalid timestamps', () => {
  assert.equal(formatConversationTime(undefined), '');
  assert.equal(formatConversationTime(0), '');
  assert.equal(formatConversationTime(Number.NaN), '');

  const now = new Date();
  const todaySample = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 5).getTime();
  assert.equal(formatConversationTime(todaySample), '09:05');

  const yesterdaySample = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 14, 30).getTime();
  assert.equal(formatConversationTime(yesterdaySample), '昨天');

  const olderSample = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 5, 10, 0);
  assert.equal(
    formatConversationTime(olderSample.getTime()),
    `${olderSample.getMonth() + 1}/${olderSample.getDate()}`,
  );
});

test('p2ui chat: getChatLayoutGeometry adapts accurately across Phone, iPad Portrait, and iPad Landscape', () => {
  const phone = getChatLayoutGeometry('compact', 390);
  assert.equal(phone.tablet, false);
  assert.equal(phone.split, false);
  assert.equal(phone.sidebarWidth, 390);
  assert.equal(phone.inset, 20);

  const narrowTabletPortrait = getChatLayoutGeometry('tablet-portrait', 744);
  assert.equal(narrowTabletPortrait.tablet, true);
  assert.equal(narrowTabletPortrait.split, false);
  assert.equal(narrowTabletPortrait.topPadding, 84);

  const wideTabletPortrait = getChatLayoutGeometry('tablet-portrait', 834);
  assert.equal(wideTabletPortrait.tablet, true);
  assert.equal(wideTabletPortrait.split, true);
  assert.equal(wideTabletPortrait.sidebarWidth, 310);

  const tabletLandscape = getChatLayoutGeometry('tablet-landscape', 1180);
  assert.equal(tabletLandscape.tablet, true);
  assert.equal(tabletLandscape.split, true);
  assert.ok(tabletLandscape.sidebarWidth >= 300 && tabletLandscape.sidebarWidth <= 364);
  assert.equal(tabletLandscape.maxSubPageWidth, 680);
});

test('p2ui chat: multi-platform responsive layout uses dynamic useWindowDimensions instead of static Dimensions.get', () => {
  const files = [
    'src/app/(tabs)/chat.tsx',
    'src/components/ChatContextMenu.tsx',
    'src/components/ChatInputBar.tsx',
    'src/components/chat/ChatSubPageFrame.tsx',
  ];
  for (const rel of files) {
    const src = read(rel);
    assert.match(src, /useWindowDimensions/, `${rel} must use dynamic useWindowDimensions()`);
    assert.doesNotMatch(
      src,
      /Dimensions\.get\(['"]window['"]\)/,
      `${rel} must not cache static Dimensions.get('window')`,
    );
  }
});

test('p2ui chat: Liquid Glass Dock is enabled on chat tab alongside index and cinema-home', () => {
  const src = read('src/components/CustomTabBar.tsx');
  assert.match(src, /currentRouteName === 'chat'/);
  assert.match(src, /CinemaHomeDock/);
});

test('p2ui chat: core security & business contracts remain intact across rebuilt Chat screens', () => {
  const chatTab = read('src/app/(tabs)/chat.tsx');
  assert.match(chatTab, /useChatList/);
  assert.match(chatTab, /useChatPrefs/);
  assert.match(chatTab, /delete_conversation/);
  assert.match(chatTab, /ownerKey/);

  const chatSettings = read('src/app/chat/chat_settings.tsx');
  assert.match(chatSettings, /delete_conversation/);
  assert.match(chatSettings, /useChatPrefs/);

  const friendSettings = read('src/app/chat/friend_settings.tsx');
  assert.match(friendSettings, /currentRemark/);
  assert.match(friendSettings, /updateRemark/);
  assert.match(friendSettings, /deleteFriend/);
  assert.match(friendSettings, /Linking\.createURL/);

  const moments = read('src/app/chat/moments.tsx');
  assert.match(moments, /postgres_changes/);
  assert.match(moments, /visibility',\s*\['all',\s*'friends'\]/);

  const complaint = read('src/app/chat/complaint.tsx');
  assert.match(complaint, /from\('complaints'\)\.insert/);
});

test('p2ui chat: all sub-pages use ChatSubPageFrame and SemanticIcon without Android BlurView', () => {
  const subPages = [
    'src/app/chat/contacts.tsx',
    'src/app/chat/search.tsx',
    'src/app/contact_profile.tsx',
    'src/app/chat/chat_settings.tsx',
    'src/app/chat/chat_search.tsx',
    'src/app/chat/favorites.tsx',
    'src/app/chat/chat_background.tsx',
    'src/app/chat/friend_settings.tsx',
    'src/app/chat/friend_permission.tsx',
    'src/app/chat/complaint.tsx',
    'src/app/chat/moments.tsx',
  ];
  for (const rel of subPages) {
    const src = read(rel);
    assert.match(src, /ChatSubPageFrame/, `${rel} should render inside ChatSubPageFrame`);
    assert.doesNotMatch(src, /BlurView/, `${rel} must not mount raw BlurView (use GlassSurface)`);
    assert.doesNotMatch(src, /StyleSheet\.absoluteFillObject/, `${rel} must not use RN 0.88 removed absoluteFillObject`);
  }
});
