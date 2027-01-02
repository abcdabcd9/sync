// --- START OF FILE src/app/cinema-downloads.tsx ---
// 离线缓存与本地视频播放页：查看 M3U8 → MP4 下载进度、管理已下载 MP4、以及直接选取手机本地视频播放。

import React, { useState } from 'react';
import {
  Platform,
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { Image } from 'expo-image';
import { useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { cinemaHomeColors, cinemaHomeType } from '../components/cinema/cinemaHomeDesign';
import { getDeviceLayout } from '../components/ui/adaptiveLayout';
import GlassSurface from '../components/ui/GlassSurface';
import SemanticIcon from '../components/ui/SemanticIcon';
import ChatMediaPickerSheet, { type PickedMediaAsset } from '../components/chat/ChatMediaPickerSheet';
import { useSharedTypography } from '../components/ui/sharedTypography';
import { haptic } from '../constants/haptics';
import { useAppTheme } from '../context/ThemeContext';
import { useAuth } from '../hooks/useAuth';
import { useCinema } from '../hooks/useCinema';
import { useOfflineDownloads } from '../hooks/cinema/useOfflineDownloads';
import {
  formatDownloadBytes,
  formatDownloadDuration,
  type OfflineVideoItem,
} from '../services/cinema/offlineDownloadManager';

export default function CinemaDownloadsScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? cinemaHomeColors.dark : cinemaHomeColors.light;
  const font = useSharedTypography();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const tablet = getDeviceLayout(width, height) !== 'compact';

  const { user } = useAuth()!;
  const { loadUrl } = useCinema()!;
  const {
    downloads,
    startDownload,
    importVideo,
    importVideoFromUri,
    removeDownload,
    cancelDownload,
  } = useOfflineDownloads(user?.id ?? null);

  const [importing, setImporting] = useState<'library' | 'files' | null>(null);
  const [videoPickerOpen, setVideoPickerOpen] = useState(false);

  const handlePlayLocal = (item: OfflineVideoItem) => {
    if (item.status !== 'completed') return;
    haptic.medium();
    const displayTitle = item.episodeLabel
      ? `${item.title} ${item.episodeLabel}`
      : item.title;
    loadUrl(item.localUri, null, { title: displayTitle, isLocal: true });
    router.push('/cinema');
  };

  const handleImport = async (source: 'library' | 'files') => {
    if (importing) return;
    haptic.light();
    if (source === 'library') {
      setVideoPickerOpen(true);
      return;
    }
    setImporting(source);
    try {
      const item = await importVideo(source);
      if (item) {
        haptic.success();
        handlePlayLocal(item);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '导入本地视频失败';
      Alert.alert('无法导入视频', msg);
    } finally {
      setImporting(null);
    }
  };

  const handlePickedLocalVideo = async (assets: PickedMediaAsset[]) => {
    const picked = assets[0];
    if (!picked?.uri || importing) return;
    setImporting('library');
    try {
      const item = await importVideoFromUri({
        uri: picked.uri,
        fileName: picked.fileName,
        durationSec: picked.duration,
      });
      if (item) {
        haptic.success();
        handlePlayLocal(item);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '导入本地视频失败';
      Alert.alert('无法导入视频', msg);
    } finally {
      setImporting(null);
    }
  };

  const handleDelete = (item: OfflineVideoItem) => {
    haptic.light();
    Alert.alert(
      '删除离线视频',
      `确定删除「${item.title}」吗？将同时清理本地 MP4 文件。`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '删除',
          style: 'destructive',
          onPress: () => {
            void removeDownload(item.id);
          },
        },
      ],
    );
  };

  const handleRetry = (item: OfflineVideoItem) => {
    haptic.light();
    void (async () => {
      try {
        await removeDownload(item.id);
        await startDownload({
          url: item.sourceUrl,
          pageUrl: item.pageUrl,
          title: item.title,
          episodeLabel: item.episodeLabel,
        });
      } catch (err) {
        Alert.alert('重试失败', err instanceof Error ? err.message : '请稍后再试');
      }
    })();
  };

  const activeItems = downloads.filter(
    (d) => d.status === 'downloading' || d.status === 'remuxing',
  );
  const completedItems = downloads.filter((d) => d.status === 'completed');
  const failedItems = downloads.filter((d) => d.status === 'failed');

  const topPad = Math.max(insets.top + 8, 16);
  const bottomPad = Math.max(insets.bottom + 28, 36);
  const maxWidth = tablet ? 760 : undefined;

  return (
    <View style={[styles.screen, { backgroundColor: palette.pageBg }]}>
      <StatusBar style={isDark ? 'light' : 'dark'} />

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{
          paddingTop: topPad + 58,
          paddingBottom: bottomPad,
          paddingHorizontal: tablet ? 28 : 16,
          alignItems: tablet ? 'center' : undefined,
        }}
      >
        <View style={[styles.body, maxWidth ? { width: '100%', maxWidth } : undefined]}>
          {/* 本地视频直接播放入口 */}
          <Text style={[cinemaHomeType.sectionTitle, font('700'), styles.sectionTitle, { color: palette.primaryText }]}>
            直接播放本地视频
          </Text>
          <View style={styles.importRow}>
            <Pressable
              testID="cinema-import-library"
              disabled={importing !== null}
              onPress={() => void handleImport('library')}
              accessibilityRole="button"
              accessibilityLabel="从系统相册选择本地视频播放"
              style={({ pressed }) => [
                styles.importCard,
                { backgroundColor: palette.cardBg, borderColor: palette.cardBorder },
                pressed && styles.pressed,
              ]}
            >
              <View style={styles.importIcon}>
                {importing === 'library' ? (
                  <ActivityIndicator size="small" color={palette.accent} />
                ) : (
                  <SemanticIcon name="photo" size={22} color={palette.accent} />
                )}
              </View>
              <Text style={[styles.importTitle, font('600'), { color: palette.primaryText }]}>
                从相册选取
              </Text>
              <Text style={[styles.importDesc, font('400'), { color: palette.secondaryText }]}>
                选取相册视频直接播放
              </Text>
            </Pressable>

            <Pressable
              testID="cinema-import-files"
              disabled={importing !== null}
              onPress={() => void handleImport('files')}
              accessibilityRole="button"
              accessibilityLabel="从手机文件选择本地视频播放"
              style={({ pressed }) => [
                styles.importCard,
                { backgroundColor: palette.cardBg, borderColor: palette.cardBorder },
                pressed && styles.pressed,
              ]}
            >
              <View style={styles.importIcon}>
                {importing === 'files' ? (
                  <ActivityIndicator size="small" color={palette.accent} />
                ) : (
                  <SemanticIcon name="folder" size={22} color={palette.accent} />
                )}
              </View>
              <Text style={[styles.importTitle, font('600'), { color: palette.primaryText }]}>
                从文件选取
              </Text>
              <Text style={[styles.importDesc, font('400'), { color: palette.secondaryText }]}>
                MP4 / MOV 本地文件秒播
              </Text>
            </Pressable>
          </View>

          {/* 正在下载 / 转封装 MP4 */}
          {activeItems.length > 0 && (
            <View style={styles.section}>
              <Text style={[cinemaHomeType.sectionTitle, font('700'), styles.sectionTitle, { color: palette.primaryText }]}>
                正在下载（{activeItems.length}）
              </Text>
              {activeItems.map((item) => {
                const pct = Math.round(item.progress * 100);
                const statusText =
                  item.status === 'remuxing'
                    ? '正在生成标准 MP4…'
                    : item.totalSegments && item.totalSegments > 0
                      ? `分片 ${item.downloadedSegments ?? 0}/${item.totalSegments} · ${formatDownloadBytes(item.bytesWritten)}`
                      : `已下载 ${formatDownloadBytes(item.bytesWritten)}`;
                return (
                  <View
                    key={item.id}
                    style={[
                      styles.videoCard,
                      { backgroundColor: palette.cardBg, borderColor: palette.cardBorder },
                    ]}
                  >
                    <View style={styles.videoMeta}>
                      <Text numberOfLines={1} style={[styles.videoTitle, font('600'), { color: palette.primaryText }]}>
                        {item.title}
                        {item.episodeLabel ? ` · ${item.episodeLabel}` : ''}
                      </Text>
                      <Text numberOfLines={1} style={[styles.videoSub, font('400'), { color: palette.secondaryText }]}>
                        {statusText}（{pct}%）
                      </Text>
                      <View style={[styles.barTrack, { backgroundColor: palette.progressTrack }]}>
                        <View
                          style={[
                            styles.barFill,
                            { width: `${Math.max(4, pct)}%`, backgroundColor: palette.accent },
                          ]}
                        />
                      </View>
                    </View>
                    <Pressable
                      onPress={() => cancelDownload(item.id)}
                      accessibilityRole="button"
                      accessibilityLabel={`取消下载 ${item.title}`}
                      style={({ pressed }) => [styles.iconAction, pressed && styles.pressed]}
                    >
                      <SemanticIcon name="close" size={18} color={palette.secondaryText} />
                    </Pressable>
                  </View>
                );
              })}
            </View>
          )}

          {/* 已下载 / 已导入本地 MP4 */}
          <View style={styles.section}>
            <Text style={[cinemaHomeType.sectionTitle, font('700'), styles.sectionTitle, { color: palette.primaryText }]}>
              已保存到本地（{completedItems.length}）
            </Text>
            {completedItems.length === 0 ? (
              <View
                style={[
                  styles.emptyBox,
                  { backgroundColor: palette.cardBg, borderColor: palette.cardBorder },
                ]}
              >
                <SemanticIcon name="download" size={28} color={palette.iconMuted} />
                <Text style={[styles.emptyTitle, font('600'), { color: palette.primaryText }]}>
                  暂无离线 MP4 视频
                </Text>
                <Text style={[styles.emptyDesc, font('400'), { color: palette.secondaryText }]}>
                  在内置浏览器识别到 M3U8/MP4 片源后点击下载按钮，或在放映厅「更多」菜单中点击「下载到本地 (MP4)」，即可自动转为 MP4 离线秒播。
                </Text>
              </View>
            ) : (
              completedItems.map((item) => {
                const durLabel = formatDownloadDuration(item.durationSec);
                const sizeLabel = formatDownloadBytes(item.bytesWritten);
                const badge = item.sourceKind === 'imported' ? '本地' : 'MP4';
                return (
                  <Pressable
                    key={item.id}
                    onPress={() => handlePlayLocal(item)}
                    accessibilityRole="button"
                    accessibilityLabel={`播放离线视频 ${item.title}`}
                    style={({ pressed }) => [
                      styles.videoCard,
                      { backgroundColor: palette.cardBg, borderColor: palette.cardBorder },
                      pressed && styles.pressed,
                    ]}
                  >
                    <View style={[styles.thumbBox, { backgroundColor: isDark ? '#1c1d22' : '#e8eaef' }]}>
                      {item.thumbnailUri ? (
                        <Image
                          source={{ uri: item.thumbnailUri }}
                          contentFit="cover"
                          cachePolicy="memory-disk"
                          transition={0}
                          recyclingKey={item.id}
                          style={StyleSheet.absoluteFill}
                        />
                      ) : (
                        <SemanticIcon name="cinema" size={22} color={palette.iconMuted} />
                      )}
                      <View style={styles.thumbBadge}>
                        <Text style={[styles.thumbBadgeText, font('600')]}>{badge}</Text>
                      </View>
                    </View>
                    <View style={styles.videoMeta}>
                      <Text numberOfLines={1} style={[styles.videoTitle, font('600'), { color: palette.primaryText }]}>
                        {item.title}
                        {item.episodeLabel ? ` · ${item.episodeLabel}` : ''}
                      </Text>
                      <Text numberOfLines={1} style={[styles.videoSub, font('400'), { color: palette.secondaryText }]}>
                        {durLabel ? `${durLabel}  ` : ''}{sizeLabel}
                      </Text>
                    </View>
                    <View style={styles.trailingActions}>
                      <SemanticIcon name="circlePlay" size={24} color={palette.accent} />
                      <Pressable
                        onPress={() => handleDelete(item)}
                        hitSlop={10}
                        accessibilityRole="button"
                        accessibilityLabel={`删除 ${item.title}`}
                        style={({ pressed }) => [styles.iconAction, pressed && styles.pressed]}
                      >
                        <SemanticIcon name="trash" size={18} color={palette.secondaryText} />
                      </Pressable>
                    </View>
                  </Pressable>
                );
              })
            )}
          </View>

          {/* 失败任务 */}
          {failedItems.length > 0 && (
            <View style={styles.section}>
              <Text style={[cinemaHomeType.sectionTitle, font('700'), styles.sectionTitle, { color: palette.primaryText }]}>
                下载失败（{failedItems.length}）
              </Text>
              {failedItems.map((item) => (
                <View
                  key={item.id}
                  style={[
                    styles.videoCard,
                    { backgroundColor: palette.cardBg, borderColor: palette.cardBorder },
                  ]}
                >
                  <View style={styles.videoMeta}>
                    <Text numberOfLines={1} style={[styles.videoTitle, font('600'), { color: palette.primaryText }]}>
                      {item.title}
                    </Text>
                    <Text numberOfLines={2} style={[styles.errorText, font('400')]}>
                      {item.errorMessage || '下载失败，请重试'}
                    </Text>
                  </View>
                  <View style={styles.trailingActions}>
                    {item.sourceKind !== 'imported' && (
                      <Pressable
                        onPress={() => handleRetry(item)}
                        hitSlop={8}
                        accessibilityRole="button"
                        accessibilityLabel={`重试下载 ${item.title}`}
                        style={({ pressed }) => [styles.iconAction, pressed && styles.pressed]}
                      >
                        <SemanticIcon name="refresh" size={18} color={palette.accent} />
                      </Pressable>
                    )}
                    <Pressable
                      onPress={() => void removeDownload(item.id)}
                      hitSlop={8}
                      accessibilityRole="button"
                      accessibilityLabel={`删除失败记录 ${item.title}`}
                      style={({ pressed }) => [styles.iconAction, pressed && styles.pressed]}
                    >
                      <SemanticIcon name="trash" size={18} color={palette.secondaryText} />
                    </Pressable>
                  </View>
                </View>
              ))}
            </View>
          )}
        </View>
      </ScrollView>

      {/* 顶部悬浮 Liquid Glass 导航栏：上滑时列表自然穿透到玻璃胶囊后方 */}
      <View
        pointerEvents="box-none"
        style={[
          styles.header,
          {
            top: topPad,
            paddingHorizontal: tablet ? 28 : 16,
          },
        ]}
      >
        <Pressable
          onPress={() => router.back()}
          accessibilityRole="button"
          accessibilityLabel="返回影院"
          style={({ pressed }) => [pressed && styles.pressed]}
        >
          <GlassSurface dark={isDark} radius={22} style={styles.backBtn}>
            <SemanticIcon name="chevronBack" size={20} color={palette.primaryText} />
          </GlassSurface>
        </Pressable>
        <GlassSurface dark={isDark} radius={22} style={styles.headerTitlePill}>
          <Text style={[styles.headerTitle, font('500'), { color: palette.primaryText }]}>
            离线与本地视频
          </Text>
        </GlassSurface>
        <View style={styles.headerRightSpacer} pointerEvents="none" />
      </View>

      {/* 自制相册视频选择器：选取手机本地视频直接播放 */}
      <ChatMediaPickerSheet
        visible={videoPickerOpen}
        onClose={() => setVideoPickerOpen(false)}
        mediaTypes="video"
        maxSelection={1}
        title="选择本地视频"
        confirmLabel="播放"
        onSendAssets={(assets) => {
          void handlePickedLocalVideo(assets);
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, position: 'relative' },
  pressed: Platform.OS === 'ios' ? { opacity: 0.72 } : {},
  header: {
    position: 'absolute',
    left: 0,
    right: 0,
    zIndex: 20,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  backBtn: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitlePill: {
    height: 44,
    paddingHorizontal: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: { fontSize: 17, lineHeight: 22 },
  headerRightSpacer: { width: 44, height: 44 },
  body: { gap: 8 },
  section: { marginTop: 18 },
  sectionTitle: { marginBottom: 12 },
  importRow: { flexDirection: 'row', gap: 12 },
  importCard: {
    flex: 1,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 16,
    gap: 6,
  },
  importIcon: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(10,132,255,0.12)',
    marginBottom: 4,
  },
  importTitle: { fontSize: 15, lineHeight: 20 },
  importDesc: { fontSize: 12, lineHeight: 16 },
  videoCard: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 12,
    marginBottom: 10,
    gap: 12,
  },
  thumbBox: {
    width: 84,
    height: 52,
    borderRadius: 10,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  thumbBadge: {
    position: 'absolute',
    right: 4,
    bottom: 4,
    backgroundColor: 'rgba(0,0,0,0.68)',
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
  },
  thumbBadgeText: { color: '#FFFFFF', fontSize: 10, lineHeight: 13 },
  videoMeta: { flex: 1, gap: 4 },
  videoTitle: { fontSize: 15, lineHeight: 20 },
  videoSub: { fontSize: 12, lineHeight: 16 },
  errorText: { fontSize: 12, lineHeight: 16, color: '#FF453A' },
  barTrack: { height: 4, borderRadius: 2, overflow: 'hidden', marginTop: 4 },
  barFill: { height: '100%', borderRadius: 2 },
  trailingActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  iconAction: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyBox: {
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    paddingVertical: 26,
    paddingHorizontal: 20,
    alignItems: 'center',
    gap: 8,
  },
  emptyTitle: { fontSize: 15, lineHeight: 20 },
  emptyDesc: { fontSize: 13, lineHeight: 19, textAlign: 'center' },
});
// --- END OF FILE src/app/cinema-downloads.tsx ---
