import { useState, type ComponentRef, type RefObject } from 'react';
import { Animated, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import type { SniffedMedia } from '../../types/browser';
import type { FilterFormat, FormatCounts } from '../../hooks/browser/snifferMediaLogic';
import { FILTER_OPTIONS } from '../../hooks/browser/useBrowserSniffer';
import { ellipsisMiddle } from '../../constants/browser';
import SemanticIcon from '../ui/SemanticIcon';
import { useSharedTypography } from '../ui/sharedTypography';
import BrowserFloatingPanel from './BrowserFloatingPanel';
import { browserChromeColors, browserChromeType as typeTokens } from './browserDesign';

interface SniffedMediaModalProps {
  visible: boolean;
  onRequestClose: () => void;
  isDark: boolean;
  pickerAnim?: Animated.Value;
  blurTarget?: RefObject<ComponentRef<typeof View> | null>;
  sniffedMediaList: readonly SniffedMedia[];
  filteredMediaList: readonly SniffedMedia[];
  filterFormat: FilterFormat;
  onFilterChange: (format: FilterFormat) => void;
  formatCounts: FormatCounts;
  onDetectAgain: () => void;
  isSniffing: boolean;
  onClear: () => void;
  onPlay: (url: string) => void;
  onDownload?: (url: string) => void;
  onCopy: (url: string) => void;
  onRemove: (id: string) => void;
}

type PanelView = { type: 'results' } | { type: 'formats' } | { type: 'item'; item: SniffedMedia };

export default function SniffedMediaModal({
  visible, onRequestClose, isDark, blurTarget, sniffedMediaList, filteredMediaList,
  filterFormat, onFilterChange, formatCounts, onDetectAgain, isSniffing, onClear, onPlay, onDownload, onCopy, onRemove,
}: SniffedMediaModalProps) {
  const [view, setView] = useState<PanelView>({ type: 'results' });
  const [prevVisible, setPrevVisible] = useState(visible);
  if (visible !== prevVisible) {
    setPrevVisible(visible);
    if (!visible && view.type !== 'results') {
      setView({ type: 'results' });
    }
  }
  const colors = browserChromeColors[isDark ? 'dark' : 'light'];
  const type = useSharedTypography();
  const backToResults = () => setView({ type: 'results' });
  const handleClose = view.type === 'results' ? onRequestClose : backToResults;

  return (
    <BrowserFloatingPanel
      visible={visible}
      blurTarget={blurTarget}
      dark={isDark}
      kind="sniffer"
      onClose={handleClose}
    >
      <View style={styles.inner}>
        {view.type === 'results' ? (
          <>
            <View style={styles.header}>
              <Text style={[typeTokens.snifferTitle, type('700'), styles.heading, { color: colors.primaryText }]}>视频嗅探</Text>
              <Pressable
                onPress={onDetectAgain}
                hitSlop={8}
                disabled={isSniffing}
                accessibilityRole="button"
              >
                <Text style={[typeTokens.snifferAction, type('500'), { color: colors.primaryText }]}>
                  {isSniffing ? '检测中…' : '重新检测'}
                </Text>
              </Pressable>
            </View>
            <Text style={[typeTokens.snifferMeta, type('400'), styles.count, { color: colors.secondaryText }]}>
              检测到 {sniffedMediaList.length} 个视频
            </Text>
            <View style={[styles.separator, { backgroundColor: colors.menuDivider }]} />
            <FlatList
              data={filteredMediaList}
              style={styles.list}
              keyExtractor={(item) => item.id}
              showsVerticalScrollIndicator={false}
              ListEmptyComponent={
                <Text style={[typeTokens.snifferMeta, type('400'), styles.empty, { color: colors.secondaryText }]}>
                  {sniffedMediaList.length ? `未找到 ${filterFormat} 格式的视频源` : '暂无嗅探到的视频源'}
                </Text>
              }
              renderItem={({ item, index }) => (
                <Pressable
                  onPress={() => onPlay(item.url)}
                  onLongPress={() => setView({ type: 'item', item })}
                  accessibilityRole="button"
                  accessibilityLabel={`播放 ${item.domain || '视频'} ${index + 1}`}
                  accessibilityHint="长按可复制地址或删除"
                  accessibilityActions={[{ name: 'longpress', label: '视频源操作' }]}
                  onAccessibilityAction={({ nativeEvent }) => {
                    if (nativeEvent.actionName === 'longpress') setView({ type: 'item', item });
                  }}
                  style={styles.mediaRow}
                >
                  <View style={styles.mediaText}>
                    <Text style={[typeTokens.snifferItem, type('500'), styles.mediaTitle, { color: colors.primaryText }]} numberOfLines={1}>
                      {item.domain || '视频'}
                    </Text>
                    <Text style={[typeTokens.snifferMeta, type('400'), styles.meta, { color: colors.secondaryText }]} numberOfLines={1}>
                      {item.ext.toUpperCase()} · {ellipsisMiddle(item.url)}
                    </Text>
                  </View>
                  <View style={styles.rowActions}>
                    {onDownload && (
                      <Pressable
                        onPress={(e) => {
                          e.stopPropagation();
                          onDownload(item.url);
                        }}
                        hitSlop={8}
                        accessibilityRole="button"
                        accessibilityLabel={`下载到本地 MP4 ${item.domain || '视频'} ${index + 1}`}
                        style={styles.downloadBtn}
                      >
                        <SemanticIcon name="download" size={20} color={colors.accent} />
                      </Pressable>
                    )}
                    <SemanticIcon name="circlePlay" size={22} color={colors.primaryText} />
                  </View>
                  <View style={[styles.rowDivider, { backgroundColor: colors.menuDivider }]} />
                </Pressable>
              )}
            />
            <Pressable
              onPress={() => setView({ type: 'formats' })}
              accessibilityRole="button"
              accessibilityLabel="筛选视频格式及管理结果"
              style={styles.footer}
            >
              <Text style={[typeTokens.snifferMeta, type('400'), styles.meta, { color: colors.secondaryText }]}>
                {filterFormat === 'ALL' ? '选择视频后在放映厅播放' : `格式：${filterFormat}`}
              </Text>
            </Pressable>
          </>
        ) : (
          <>
            <View style={styles.header}>
              <Text style={[typeTokens.snifferTitle, type('700'), styles.heading, { color: colors.primaryText }]}>
                {view.type === 'formats' ? '视频格式' : '视频源操作'}
              </Text>
              <Pressable onPress={backToResults} hitSlop={8} accessibilityRole="button" accessibilityLabel="返回视频列表">
                <SemanticIcon name="chevronBack" size={18} color={colors.primaryText} />
              </Pressable>
            </View>
            {view.type === 'formats' ? (
              <>
                <View style={styles.formats}>
                  {FILTER_OPTIONS.map((format) => (
                    <Pressable
                      key={format}
                      onPress={() => {
                        onFilterChange(format);
                        backToResults();
                      }}
                      accessibilityRole="button"
                      accessibilityState={{ selected: filterFormat === format }}
                      style={[styles.option, { backgroundColor: colors.card }]}
                    >
                      <Text style={[typeTokens.snifferAction, type('500'), { color: filterFormat === format ? colors.accent : colors.primaryText }]}>
                        {format === 'ALL' ? '全部' : format} ({formatCounts[format]})
                      </Text>
                    </Pressable>
                  ))}
                </View>
                <Pressable
                  disabled={sniffedMediaList.length === 0}
                  onPress={() => {
                    backToResults();
                    onClear();
                  }}
                  accessibilityRole="button"
                  style={styles.option}
                >
                  <Text style={[typeTokens.snifferAction, type('500'), { color: colors.secondaryText }]}>清空结果</Text>
                </Pressable>
              </>
            ) : (
              <>
                {onDownload && (
                  <Pressable
                    style={styles.option}
                    accessibilityRole="button"
                    onPress={() => {
                      onDownload(view.item.url);
                      backToResults();
                    }}
                  >
                    <Text style={[typeTokens.snifferAction, type('500'), { color: colors.accent }]}>下载到本地（转为 MP4）</Text>
                  </Pressable>
                )}
                <Pressable
                  style={styles.option}
                  accessibilityRole="button"
                  onPress={() => {
                    onCopy(view.item.url);
                    backToResults();
                  }}
                >
                  <Text style={[typeTokens.snifferAction, type('500'), { color: colors.primaryText }]}>复制视频地址</Text>
                </Pressable>
                <Pressable
                  style={styles.option}
                  accessibilityRole="button"
                  onPress={() => {
                    onRemove(view.item.id);
                    backToResults();
                  }}
                >
                  <Text style={[typeTokens.snifferAction, type('500'), { color: colors.primaryText }]}>删除视频源</Text>
                </Pressable>
              </>
            )}
          </>
        )}
      </View>
    </BrowserFloatingPanel>
  );
}

const styles = StyleSheet.create({
  inner: { flex: 1, paddingHorizontal: 18, paddingTop: 17, overflow: 'hidden' },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingRight: 4 },
  heading: { lineHeight: 22 },
  count: { lineHeight: 14, marginTop: 8, marginBottom: 15 },
  separator: { height: 1 },
  list: { flex: 1 },
  mediaRow: {
    height: 66, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingRight: 8,
  },
  mediaText: { flex: 1, marginRight: 10, alignSelf: 'stretch', paddingTop: 10 },
  rowActions: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  downloadBtn: { padding: 4 },
  mediaTitle: { lineHeight: 19, marginBottom: 5 },
  meta: { lineHeight: 14 },
  rowDivider: { height: 1, position: 'absolute', bottom: 0, left: 0, right: 0 },
  empty: { paddingVertical: 12 },
  footer: { height: 43, paddingTop: 13 },
  formats: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingVertical: 12 },
  option: { paddingHorizontal: 14, paddingVertical: 10, borderRadius: 10 },
});
