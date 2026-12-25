import { Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { Bookmark, HistoryEntry } from '../../types/browser';
import { getDeviceLayout } from '../ui/adaptiveLayout';
import { useSharedTypography } from '../ui/sharedTypography';
import SemanticIcon from '../ui/SemanticIcon';
import {
  browserChromeColors,
  browserChromeMetrics as M,
  browserChromeType as T,
  browserPageGeometry,
} from './browserDesign';

export interface BrowserStartPageProps {
  dark: boolean;
  bookmarks: readonly Bookmark[];
  history: readonly HistoryEntry[];
  onOpenUrl: (url: string) => void;
  onOpenBookmarks: () => void;
  onOpenHistory: () => void;
  onAddBookmark: () => void;
}

function hostOf(url: string): string {
  return url.replace(/^https?:\/\//i, '').replace(/^www\./i, '').split('/')[0] || url;
}

export default function BrowserStartPage({
  dark, bookmarks, history, onOpenUrl, onOpenBookmarks, onOpenHistory, onAddBookmark,
}: BrowserStartPageProps) {
  const colors = browserChromeColors[dark ? 'dark' : 'light'];
  const type = useSharedTypography();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const layout = getDeviceLayout(width, height);
  const geometry = browserPageGeometry(layout, insets);
  const split = layout === 'tablet-landscape';
  const compact = layout === 'compact';
  const innerWidth = width - geometry.contentInset * 2;
  const bookmarkWidth = split ? (innerWidth - 48) / 2 + 3 : innerWidth;
  const tileWidth = split ? (bookmarkWidth - 16) / 2 : (bookmarkWidth - 42) / 4;
  const tileHeight = compact ? M.bookmarkTile.height : 106;
  const tiles = bookmarks.slice(0, 3).map((bookmark) => ({
    key: bookmark.url,
    title: bookmark.title || hostOf(bookmark.url),
    onPress: () => onOpenUrl(bookmark.url),
  }));
  tiles.push({ key: 'add', title: '添加', onPress: onAddBookmark });

  return (
    <ScrollView
      testID="browser-start"
      style={[styles.root, { backgroundColor: colors.canvas }]}
      contentContainerStyle={{
        paddingTop: geometry.titleY,
        paddingBottom: geometry.toolbarBottom + M.navToolbar.height + 8,
        paddingHorizontal: geometry.contentInset,
      }}
      showsVerticalScrollIndicator={false}
    >
      <Text testID="browser-start-title" accessibilityRole="header" style={[T.pageTitle, type('700'), { color: colors.primaryText }]}>
        开始浏览
      </Text>

      <View style={[styles.sections, { marginTop: compact ? 29 : 40 }, split && styles.split]}>
        <View style={{ width: bookmarkWidth }}>
          <View style={styles.header}>
            <Text accessibilityRole="header" style={[T.sectionTitle, type('700'), { color: colors.primaryText }]}>书签</Text>
            <Pressable onPress={onOpenBookmarks} hitSlop={8} style={styles.sectionLinkRow} accessibilityRole="button" accessibilityLabel="查看全部书签">
              <Text style={[T.sectionLink, type('500'), { color: colors.secondaryText }]}>全部</Text>
              <SemanticIcon name="chevronRight" size={12} color={colors.secondaryText} />
            </Pressable>
          </View>
          <View style={[styles.tiles, { columnGap: split ? 16 : 14, rowGap: 14, marginTop: compact ? 12 : 13 }]}>
            {tiles.map((tile) => {
              const add = tile.key === 'add';
              return (
                <Pressable
                  key={tile.key}
                  onPress={tile.onPress}
                  accessibilityRole="button"
                  accessibilityLabel={add ? '添加书签' : tile.title}
                  style={{ width: tileWidth }}
                >
                  <View
                    testID="browser-start-tile"
                    style={[
                      styles.tile,
                      { height: tileHeight, backgroundColor: colors.card },
                    ]}
                  >
                    <View style={[styles.avatar, { backgroundColor: colors.avatar }]}>
                      {add ? <SemanticIcon name="add" size={18} color={colors.secondaryText} /> : (
                        <Text style={[T.avatarInitial, type('500'), { color: colors.secondaryText }]}>
                          {Array.from(tile.title.trim())[0]?.toUpperCase()}
                        </Text>
                      )}
                    </View>
                  </View>
                  <Text
                    numberOfLines={1}
                    style={[T.tileLabel, type('400'), styles.tileLabel, {
                      marginTop: compact ? 11 : 14,
                      color: colors.secondaryText,
                    }]}
                  >
                    {tile.title}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <View style={split ? styles.recentColumn : { marginTop: compact ? 21 : 12 }}>
          <View style={styles.header}>
            <Text accessibilityRole="header" style={[T.sectionTitle, type('700'), { color: colors.primaryText }]}>最近浏览</Text>
            <Pressable onPress={onOpenHistory} hitSlop={8} style={styles.sectionLinkRow} accessibilityRole="button" accessibilityLabel="查看全部历史">
              <Text style={[T.sectionLink, type('500'), { color: colors.secondaryText }]}>全部</Text>
              <SemanticIcon name="chevronRight" size={12} color={colors.secondaryText} />
            </Pressable>
          </View>
          <View testID="browser-start-recent" style={[styles.recentCard, {
            marginTop: compact ? 11 : split ? 13 : 14,
            backgroundColor: colors.card,
          }]}>
            {history.length === 0 ? (
              <Text style={[T.groupLabel, type('400'), styles.empty, { color: colors.secondaryText }]}>暂无浏览记录</Text>
            ) : history.slice(0, 3).map((entry, index, entries) => (
              <Pressable
                key={entry.id}
                onPress={() => onOpenUrl(entry.url)}
                style={styles.recentRow}
                accessibilityRole="button"
              >
                <View style={[styles.favicon, { backgroundColor: colors.avatar }]}>
                  <SemanticIcon name="globe" size={16} color={colors.secondaryText} />
                </View>
                <View style={styles.recentText}>
                  <Text style={[T.recentTitle, type('500'), styles.recentTitle, { color: colors.primaryText }]} numberOfLines={1}>
                    {entry.title || hostOf(entry.url)}
                  </Text>
                  <Text style={[T.recentDomain, type('500'), styles.recentDomain, { color: colors.secondaryText }]} numberOfLines={1}>
                    {hostOf(entry.url)}
                  </Text>
                </View>
                {index < entries.length - 1 && <View style={[styles.divider, { backgroundColor: colors.divider }]} />}
              </Pressable>
            ))}
          </View>
        </View>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  sectionLinkRow: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  root: { flex: 1 },
  sections: { alignItems: 'stretch' },
  split: { flexDirection: 'row', gap: 48 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  tiles: { flexDirection: 'row', flexWrap: 'wrap' },
  tile: { borderRadius: M.bookmarkTile.radius, alignItems: 'center', justifyContent: 'center' },
  avatar: {
    width: M.bookmarkAvatar.size,
    height: M.bookmarkAvatar.size,
    borderRadius: M.bookmarkAvatar.radius,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tileLabel: { textAlign: 'center' },
  recentColumn: { flex: 1, minWidth: 0 },
  recentCard: { borderRadius: M.recentCard.radius, overflow: 'hidden' },
  empty: { padding: 18 },
  recentRow: { height: 64, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, gap: 12 },
  favicon: {
    width: M.historyFavicon.size,
    height: M.historyFavicon.size,
    borderRadius: M.historyFavicon.radius,
    alignItems: 'center',
    justifyContent: 'center',
  },
  recentText: { flex: 1, alignSelf: 'stretch', paddingTop: 11 },
  recentTitle: { lineHeight: 19 },
  recentDomain: { lineHeight: 13, marginTop: 4 },
  divider: { height: 1, position: 'absolute', bottom: 0, left: 58, right: 16 },
});
