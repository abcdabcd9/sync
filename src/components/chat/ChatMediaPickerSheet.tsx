import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Linking,
  Platform,
  FlatList,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import * as MediaLibrary from 'expo-media-library/legacy';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAppTheme } from '../../context/ThemeContext';
import { haptic } from '../../constants/haptics';
import GlassSurface from '../ui/GlassSurface';
import { SkeletonCrossfade } from '../ui/Skeleton';
import { MediaGridSkeleton } from '../ui/SkeletonPresets';
import { useSharedTypography } from '../ui/sharedTypography';
import { chatColors } from './chatDesign';

export interface PickedMediaAsset {
  uri: string;
  type: 'image' | 'video';
  width?: number;
  height?: number;
  duration?: number;
  fileName?: string;
}

export type MediaPickerKind = 'all' | 'photo' | 'video';

export interface ChatMediaPickerSheetProps {
  visible: boolean;
  onClose: () => void;
  onSendAssets: (assets: PickedMediaAsset[]) => void;
  /** 可选：仅在相册权限被拒时的兼容兜底 */
  onFallbackSystemPicker?: () => void;
  /** 筛选媒体类型：默认 'all'（照片与视频） */
  mediaTypes?: MediaPickerKind;
  /** 最大可选数量：默认 9；设为 1 时为单选模式 */
  maxSelection?: number;
  /** 顶部标题覆盖 */
  title?: string;
  /** 右上角确认按钮文案前缀：默认 '发送' */
  confirmLabel?: string;
  /** 是否以内联绝对定位层渲染（适合已处于另一个 Modal 内部时使用，避免 iOS 嵌套 Modal 冲突） */
  inline?: boolean;
}

function formatVideoDuration(sec: number): string {
  const safe = Math.max(0, Math.round(sec || 0));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function resolveMediaTypes(kind: MediaPickerKind): MediaLibrary.MediaTypeValue[] {
  if (kind === 'photo') return [MediaLibrary.MediaType.photo];
  if (kind === 'video') return [MediaLibrary.MediaType.video];
  return [MediaLibrary.MediaType.photo, MediaLibrary.MediaType.video];
}

/**
 * 全局自制相册媒体选择抽屉与全屏网格（还原 Figma `294:849` + `295:940`）。
 * 支持照片 / 视频 / 全媒体筛选、单选与多选编号角标、分页加载全量相册、视频时长角标、半屏 / 全屏切换。
 */
export default function ChatMediaPickerSheet({
  visible,
  onClose,
  onSendAssets,
  onFallbackSystemPicker,
  mediaTypes = 'all',
  maxSelection = 9,
  title,
  confirmLabel = '发送',
  inline = false,
}: ChatMediaPickerSheetProps) {
  const { isDark } = useAppTheme();
  const palette = isDark ? chatColors.dark : chatColors.light;
  const font = useSharedTypography();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();

  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(visible);
  const [prevVisible, setPrevVisible] = useState(visible);
  const [assets, setAssets] = useState<MediaLibrary.Asset[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [permissionDenied, setPermissionDenied] = useState(false);
  const [resolving, setResolving] = useState(false);
  const endCursorRef = useRef<string | undefined>(undefined);
  const hasNextPageRef = useRef(false);
  const loadingMoreRef = useRef(false);

  // 首帧同步重置加载态，杜绝打开抽屉第 0 帧闪现「相册暂无照片」后再切骨架屏的双重跳动
  if (visible !== prevVisible) {
    setPrevVisible(visible);
    if (visible) {
      setExpanded(false);
      setSelectedIds([]);
      setPermissionDenied(false);
      setLoading(true);
    }
  }

  const columns = width >= 768 ? 5 : 4;
  const tileGap = 3;
  const tileSize = Math.floor((width - tileGap * (columns - 1)) / columns);
  const effectiveMax = Math.max(1, maxSelection);
  const isSingle = effectiveMax === 1;

  const resolvedTitle =
    title ?? (mediaTypes === 'photo' ? '选择照片' : mediaTypes === 'video' ? '选择视频' : '照片与视频');
  const emptyText =
    mediaTypes === 'photo'
      ? '相册暂无照片'
      : mediaTypes === 'video'
        ? '相册暂无视频'
        : '相册暂无照片或视频';

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    endCursorRef.current = undefined;
    hasNextPageRef.current = false;
    loadingMoreRef.current = false;

    (async () => {
      try {
        const perm = await MediaLibrary.requestPermissionsAsync();
        if (cancelled) return;
        if (perm.status !== 'granted') {
          setPermissionDenied(true);
          setAssets([]);
          setLoading(false);
          return;
        }
        const page = await MediaLibrary.getAssetsAsync({
          first: 80,
          mediaType: resolveMediaTypes(mediaTypes),
          sortBy: [[MediaLibrary.SortBy.creationTime, false]],
        });
        if (!cancelled) {
          endCursorRef.current = page.endCursor;
          hasNextPageRef.current = Boolean(page.hasNextPage);
          setAssets(page.assets || []);
          setLoading(false);
        }
      } catch {
        if (!cancelled) {
          setPermissionDenied(true);
          setAssets([]);
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [visible, mediaTypes]);

  const handleLoadMore = useCallback(async () => {
    if (!hasNextPageRef.current || loadingMoreRef.current || !endCursorRef.current) return;
    loadingMoreRef.current = true;
    try {
      const page = await MediaLibrary.getAssetsAsync({
        first: 80,
        after: endCursorRef.current,
        mediaType: resolveMediaTypes(mediaTypes),
        sortBy: [[MediaLibrary.SortBy.creationTime, false]],
      });
      endCursorRef.current = page.endCursor;
      hasNextPageRef.current = Boolean(page.hasNextPage);
      if (page.assets?.length) {
        setAssets((prev) => {
          const existing = new Set(prev.map((a) => a.id));
          const extra = page.assets.filter((a) => !existing.has(a.id));
          return extra.length ? [...prev, ...extra] : prev;
        });
      }
    } catch {
      hasNextPageRef.current = false;
    } finally {
      loadingMoreRef.current = false;
    }
  }, [mediaTypes]);

  const toggleSelect = (id: string) => {
    haptic.selection();
    setSelectedIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (isSingle) return [id];
      if (prev.length >= effectiveMax) return prev;
      return [...prev, id];
    });
  };

  const handleConfirmSend = async () => {
    if (!selectedIds.length || resolving) return;
    setResolving(true);
    haptic.medium();
    try {
      const picked: PickedMediaAsset[] = [];
      for (const id of selectedIds) {
        const asset = assets.find((a) => a.id === id);
        if (!asset) continue;
        let uri = asset.uri;
        try {
          const info = await MediaLibrary.getAssetInfoAsync(asset);
          if (info?.localUri) uri = info.localUri;
        } catch {}
        picked.push({
          uri,
          type: asset.mediaType === 'video' ? 'video' : 'image',
          width: asset.width,
          height: asset.height,
          duration: asset.duration,
          fileName: asset.filename,
        });
      }
      onClose();
      if (picked.length > 0) onSendAssets(picked);
    } finally {
      setResolving(false);
    }
  };

  if (!visible) return null;

  const sheetHeight = expanded ? height : Math.min(height * 0.66, 560);
  const confirmBtnText = resolving
    ? '处理中'
    : selectedIds.length > 0
      ? isSingle
        ? confirmLabel
        : `${confirmLabel} (${selectedIds.length})`
      : confirmLabel;

  const sheetContent = (
    <View style={[styles.backdrop, inline && styles.inlineBackdrop]}>
      {!expanded && <Pressable style={styles.dismissArea} onPress={onClose} />}
      <View
        style={[
          styles.sheet,
          {
            height: sheetHeight,
            backgroundColor: palette.pageBg,
            borderTopLeftRadius: expanded ? 0 : 26,
            borderTopRightRadius: expanded ? 0 : 26,
            paddingTop: expanded ? Math.max(insets.top + 8, 20) : 10,
            paddingBottom: Math.max(insets.bottom, 12),
          },
        ]}
      >
        {!expanded && (
          <Pressable
            onPress={() => {
              haptic.light();
              setExpanded(true);
            }}
            style={styles.grabberWrap}
            accessibilityRole="button"
            accessibilityLabel="展开全屏选择媒体"
          >
            <View style={[styles.grabber, { backgroundColor: palette.mutedText }]} />
          </Pressable>
        )}

        {/* 顶部标题栏：取消 | 标题（可点切换全屏） | 确认按钮 */}
        <View style={[styles.header, { borderBottomColor: palette.divider }]}>
          <Pressable
            onPress={() => {
              haptic.light();
              onClose();
            }}
            style={({ pressed }) => [styles.headerSideBtn, pressed && styles.pressed]}
          >
            <Text style={[styles.cancelText, font('400'), { color: palette.primaryText }]}>
              取消
            </Text>
          </Pressable>

          <Pressable
            onPress={() => {
              haptic.light();
              setExpanded((v) => !v);
            }}
            style={styles.titleBtn}
          >
            <Text style={[styles.titleText, font('600'), { color: palette.primaryText }]}>
              {resolvedTitle}
            </Text>
            <Ionicons
              name={expanded ? 'chevron-down' : 'chevron-up'}
              size={15}
              color={palette.secondaryText}
            />
          </Pressable>

          <Pressable
            disabled={selectedIds.length === 0 || resolving}
            onPress={handleConfirmSend}
            style={({ pressed }) => [
              styles.sendPill,
              {
                backgroundColor:
                  selectedIds.length > 0 ? palette.accent : palette.divider,
              },
              pressed && styles.pressed,
            ]}
          >
            <Text
              style={[
                styles.sendText,
                font('600'),
                { color: selectedIds.length > 0 ? '#ffffff' : palette.mutedText },
              ]}
            >
              {confirmBtnText}
            </Text>
          </Pressable>
        </View>

        <SkeletonCrossfade
          loading={loading}
          delayMs={0}
          fadeMs={180}
          style={styles.bodyFlex}
          skeleton={<MediaGridSkeleton columns={columns} rows={4} dark={isDark} />}
        >
          {permissionDenied || assets.length === 0 ? (
            <View style={styles.center}>
              <Ionicons name="images-outline" size={40} color={palette.mutedText} />
              <Text style={[styles.emptyTitle, font('500'), { color: palette.primaryText }]}>
                {permissionDenied ? '未获得相册访问权限' : emptyText}
              </Text>
              {permissionDenied ? (
                <Pressable
                  onPress={() => {
                    haptic.light();
                    if (onFallbackSystemPicker) {
                      onClose();
                      onFallbackSystemPicker();
                    } else {
                      void Linking.openSettings();
                    }
                  }}
                  style={({ pressed }) => [pressed && styles.pressed]}
                >
                  <GlassSurface dark={isDark} radius={22} style={styles.fallbackBtn}>
                    <Text style={[styles.fallbackText, font('600'), { color: palette.accent }]}>
                      {onFallbackSystemPicker ? '前往授权或选择' : '前往系统设置开启权限'}
                    </Text>
                  </GlassSurface>
                </Pressable>
              ) : null}
            </View>
          ) : (
            <FlatList
              data={assets}
              key={columns}
              numColumns={columns}
              keyExtractor={(item) => item.id}
              initialNumToRender={16}
              maxToRenderPerBatch={12}
              windowSize={5}
              removeClippedSubviews={Platform.OS === 'android'}
              columnWrapperStyle={{ gap: tileGap }}
              contentContainerStyle={{ gap: tileGap, paddingBottom: 16 }}
              showsVerticalScrollIndicator={false}
              onEndReached={handleLoadMore}
              onEndReachedThreshold={0.4}
              renderItem={({ item }) => {
                const selIdx = selectedIds.indexOf(item.id);
                const isSelected = selIdx >= 0;
                const isVideo = item.mediaType === 'video';
                return (
                  <Pressable
                    onPress={() => toggleSelect(item.id)}
                    style={[styles.tile, { width: tileSize, height: tileSize }]}
                  >
                    <Image
                      source={{ uri: item.uri }}
                      contentFit="cover"
                      style={StyleSheet.absoluteFill}
                    />
                    {isSelected && <View style={styles.selectedScrim} />}
                    <View
                      style={[
                        styles.badge,
                        isSelected
                          ? { backgroundColor: palette.accent, borderColor: '#ffffff' }
                          : styles.badgeUnselected,
                      ]}
                    >
                      {isSelected ? (
                        isSingle ? (
                          <Ionicons name="checkmark" size={14} color="#ffffff" />
                        ) : (
                          <Text style={[styles.badgeText, font('700')]}>{selIdx + 1}</Text>
                        )
                      ) : null}
                    </View>
                    {isVideo && (
                      <View style={styles.videoTag}>
                        <Ionicons name="play" size={10} color="#ffffff" />
                        <Text style={[styles.videoTagText, font('500')]}>
                          {formatVideoDuration(item.duration)}
                        </Text>
                      </View>
                    )}
                  </Pressable>
                );
              }}
            />
          )}
        </SkeletonCrossfade>
      </View>
    </View>
  );

  if (inline) return sheetContent;

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      {sheetContent}
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(0,0,0,0.34)',
  },
  inlineBackdrop: {
    ...StyleSheet.absoluteFill,
    zIndex: 100,
  },
  dismissArea: { flex: 1 },
  bodyFlex: { flex: 1 },
  sheet: {
    overflow: 'hidden',
  },
  grabberWrap: {
    alignItems: 'center',
    paddingVertical: 6,
  },
  grabber: {
    width: 38,
    height: 4,
    borderRadius: 2,
    opacity: 0.45,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerSideBtn: { paddingVertical: 6, minWidth: 56 },
  cancelText: { fontSize: 16 },
  titleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 4,
  },
  titleText: { fontSize: 16 },
  sendPill: {
    height: 34,
    paddingHorizontal: 14,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: 68,
  },
  sendText: { fontSize: 14 },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 14,
    paddingHorizontal: 24,
  },
  emptyTitle: { fontSize: 15 },
  fallbackBtn: {
    height: 44,
    paddingHorizontal: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fallbackText: { fontSize: 15 },
  tile: {
    position: 'relative',
    backgroundColor: '#1e1e22',
    overflow: 'hidden',
  },
  selectedScrim: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(0,0,0,0.22)',
  },
  badge: {
    position: 'absolute',
    top: 6,
    right: 6,
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeUnselected: {
    backgroundColor: 'rgba(0,0,0,0.28)',
    borderColor: 'rgba(255,255,255,0.85)',
  },
  badgeText: {
    color: '#ffffff',
    fontSize: 12,
  },
  videoTag: {
    position: 'absolute',
    left: 5,
    bottom: 5,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: 'rgba(0,0,0,0.58)',
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 6,
  },
  videoTagText: {
    color: '#ffffff',
    fontSize: 10,
    fontVariant: ['tabular-nums'],
  },
  pressed: Platform.OS === 'ios' ? { opacity: 0.7 } : {},
});
