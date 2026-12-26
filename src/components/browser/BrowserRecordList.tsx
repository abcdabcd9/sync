import type { ReactElement, ReactNode } from 'react';
import { Pressable, SectionList, StyleSheet, Text, View } from 'react-native';
import { useSharedTypography } from '../ui/sharedTypography';
import { browserChromeColors, browserChromeMetrics, browserChromeType } from './browserDesign';
import { useBrowserPageScroll } from './BrowserPageFrame';

type Colors = (typeof browserChromeColors)[keyof typeof browserChromeColors];

export interface BrowserRecordSection<T> {
  title: string;
  data: readonly T[];
}

export function groupBrowserRecordsByDate<T>(
  records: readonly T[],
  timestampOf: (record: T) => number,
  now = new Date(),
): BrowserRecordSection<T>[] {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
  const groups = new Map<string, T[]>();
  for (const record of records) {
    const timestamp = timestampOf(record);
    const title = timestamp >= today ? '今天' : timestamp >= yesterday ? '昨天' : '更早';
    const items = groups.get(title);
    if (items) items.push(record);
    else groups.set(title, [record]);
  }
  return Array.from(groups, ([title, data]) => ({ title, data }));
}

interface BrowserRecordListProps<T> {
  colors: Colors;
  sections: BrowserRecordSection<T>[];
  keyExtractor: (item: T) => string;
  renderRow: (item: T) => ReactNode;
  empty: ReactElement;
}

export default function BrowserRecordList<T>({
  colors, sections, keyExtractor, renderRow, empty,
}: BrowserRecordListProps<T>) {
  const type = useSharedTypography();
  const pageScroll = useBrowserPageScroll();

  return (
    <SectionList<T, BrowserRecordSection<T>>
      sections={sections}
      keyExtractor={keyExtractor}
      stickySectionHeadersEnabled={false}
      showsVerticalScrollIndicator={false}
      contentContainerStyle={[
        styles.list,
        pageScroll && { paddingTop: pageScroll.topPadding, paddingBottom: pageScroll.bottomPadding },
      ]}
      ListHeaderComponent={pageScroll ? <>{pageScroll.renderTitle()}</> : undefined}
      ListEmptyComponent={empty}
      renderSectionHeader={({ section }) => (
        <Text
          accessibilityRole="header"
          testID="browser-record-section"
          style={[browserChromeType.groupLabel, type('400'), styles.sectionLabel, { color: colors.secondaryText }]}
        >
          {section.title}
        </Text>
      )}
      renderItem={({ item, index, section }) => {
        const first = index === 0;
        const last = index === section.data.length - 1;
        return (
          <View
            testID={first ? 'browser-record-group-start' : last ? 'browser-record-group-end' : undefined}
            style={[
              styles.card,
              { backgroundColor: colors.card },
              first && styles.firstRow,
              last && styles.lastRow,
            ]}
          >
            {renderRow(item)}
            {!last && <View style={[styles.divider, { backgroundColor: colors.divider }]} />}
          </View>
        );
      }}
      renderSectionFooter={() => <View style={styles.sectionSpace} />}
    />
  );
}

interface BrowserRecordRowProps {
  colors: Colors;
  title?: string;
  subtitle: string;
  detail?: string;
  actionLabel?: string;
  thumbnail?: ReactNode;
  onPress: () => void;
  onDelete: () => void;
  progress?: number;
  completed?: boolean;
  tall?: boolean;
}

export function BrowserRecordRow({
  colors, title, subtitle, detail, actionLabel, thumbnail, onPress, onDelete, progress, completed, tall = false,
}: BrowserRecordRowProps) {
  const type = useSharedTypography();
  return (
    <View
      testID="browser-record-row"
      style={[
        styles.row,
        { minHeight: tall ? browserChromeMetrics.watchRow.height : browserChromeMetrics.historyRow.height },
      ]}
    >
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={actionLabel}
        style={[
          styles.open,
          !title && styles.openSingleLine,
          thumbnail ? styles.openWithThumb : null,
        ]}
      >
        {thumbnail ? <View style={styles.thumbSlot}>{thumbnail}</View> : null}
        <View style={styles.textCol}>
          {title ? (
            <Text style={[browserChromeType.recordTitle, type('500'), styles.title, { color: colors.primaryText }]} numberOfLines={1}>
              {title}
            </Text>
          ) : null}
          <View style={[styles.metaRow, tall && styles.watchMeta, thumbnail ? styles.watchMetaWithThumb : null]}>
            <Text
              style={[
                title ? browserChromeType.recordSubtitle : browserChromeType.recordTitle,
                type('500'),
                title ? styles.subtitle : styles.title,
                { color: title ? colors.secondaryText : colors.primaryText },
              ]}
              numberOfLines={1}
            >
              {subtitle}
            </Text>
            {detail ? (
              <Text style={[browserChromeType.recordSubtitle, type('500'), styles.detail, { color: colors.secondaryText }]} numberOfLines={1}>
                {detail}
              </Text>
            ) : null}
          </View>
          {progress !== undefined && (
            <View
              testID="browser-watch-track"
              style={[
                styles.track,
                thumbnail ? styles.trackWithThumb : null,
                { backgroundColor: colors.divider },
              ]}
            >
              <View
                style={[styles.trackFill, {
                  width: `${progress * 100}%`,
                  backgroundColor: completed ? colors.secondaryText : colors.accent,
                }]}
              />
            </View>
          )}
        </View>
      </Pressable>
      <Pressable
        onPress={onDelete}
        accessibilityRole="button"
        accessibilityLabel={`删除 ${title || subtitle}`}
        hitSlop={4}
        style={styles.delete}
      >
        <Text style={[browserChromeType.groupLabel, type('400'), { color: colors.secondaryText }]}>删除</Text>
      </Pressable>
    </View>
  );
}

const radius = browserChromeMetrics.listGroup.radius;
const styles = StyleSheet.create({
  list: { paddingTop: 28, paddingBottom: 26 },
  sectionLabel: { marginBottom: 14 },
  sectionSpace: { height: 28 },
  card: { overflow: 'hidden' },
  firstRow: { borderTopLeftRadius: radius, borderTopRightRadius: radius },
  lastRow: { borderBottomLeftRadius: radius, borderBottomRightRadius: radius },
  divider: { height: 1, marginHorizontal: 18, position: 'absolute', bottom: 0, left: 0, right: 0 },
  row: { paddingLeft: 18, paddingRight: 13, flexDirection: 'row', alignItems: 'stretch' },
  open: { flex: 1, minWidth: 0, paddingTop: 11 },
  openSingleLine: { paddingTop: 0, justifyContent: 'center' },
  openWithThumb: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingTop: 11,
    paddingBottom: 11,
    gap: 12,
  },
  thumbSlot: { flexShrink: 0 },
  textCol: { flex: 1, minWidth: 0 },
  title: { lineHeight: 19 },
  metaRow: { flexDirection: 'row', gap: 10, marginTop: 4, alignItems: 'center' },
  watchMeta: { justifyContent: 'space-between', marginTop: 5, marginRight: 27 },
  watchMetaWithThumb: { marginRight: 10 },
  subtitle: { flexShrink: 1, lineHeight: 13 },
  detail: { lineHeight: 13, fontVariant: ['tabular-nums'] },
  delete: { minWidth: 44, marginLeft: 6, alignItems: 'center', justifyContent: 'center' },
  trackFill: { height: 3, borderRadius: 2 },
  track: { height: 3, borderRadius: 2, marginTop: 11, marginRight: 27, overflow: 'hidden' },
  trackWithThumb: { marginRight: 10, marginTop: 10 },
});
