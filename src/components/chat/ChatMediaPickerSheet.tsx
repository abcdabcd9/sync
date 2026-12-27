import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  FlatList,
  Linking,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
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
  /** 是否勾选「原图」 */
  original?: boolean;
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
  /** 是否显示底部「原图」勾选项（默认除纯视频模式外均显示） */
  showOriginalToggle?: boolean;
  /** 是否以内联绝对定位层渲染（适合已处于另一个 Modal 内部时使用，避免 iOS 嵌套 Modal 冲突） */
  inline?: boolean;
}

interface CachedKindAssets {
  assets: MediaLibrary.Asset[];
  endCursor?: string;
  hasNextPage: boolean;
}

// 模块级按类型缓存：连续快速开关相册时首帧即有数据，彻底杜绝二次打开读取空白或权限竞态
const cachedAssetsByKind: Partial<Record<MediaPickerKind, CachedKindAssets>> = {};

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

async function ensureMediaPermission(): Promise<boolean> {
  const current = await MediaLibrary.getPermissionsAsync();
  if (current.status === 'granted' || current.accessPrivileges === 'limited') {
    return true;
  }
  const requested = await MediaLibrary.requestPermissionsAsync();
  return requested.status === 'granted' || requested.accessPrivileges === 'limited';
}

interface DragBridge {
  startY: number;
  currentY: number;
  expandedY: number;
  collapsedY: number;
  screenHeight: number;
  expanded: boolean;
  snapTo: (target: 'expanded' | 'collapsed' | 'closed') => void;
}

function createSheetDragBundle(
  initial: Pick<DragBridge, 'expandedY' | 'collapsedY' | 'screenHeight'>,
  translateY: Animated.Value,
) {
  const bridge: DragBridge = {
    startY: initial.collapsedY,
    currentY: initial.screenHeight,
    expandedY: initial.expandedY,
    collapsedY: initial.collapsedY,
    screenHeight: initial.screenHeight,
    expanded: false,
    snapTo: () => {},
  };
  const panResponder = PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponder: (_, gs) =>
      Math.abs(gs.dy) > 6 && Math.abs(gs.dy) > Math.abs(gs.dx),
    onPanResponderGrant: () => {
      translateY.stopAnimation((val) => {
        bridge.startY = Number.isFinite(val) ? val : bridge.currentY;
        bridge.currentY = bridge.startY;
      });
    },
    onPanResponderMove: (_, gs) => {
      const minY = bridge.expandedY;
      const maxY = bridge.screenHeight;
      const raw = bridge.startY + gs.dy;
      // 超出顶部边界时施加柔和橡皮筋阻尼
      const next =
        raw < minY
          ? minY + (raw - minY) * 0.18
          : Math.min(maxY, raw);
      bridge.currentY = next;
      translateY.setValue(next);
    },
    onPanResponderRelease: (_, gs) => {
      const midY = (bridge.expandedY + bridge.collapsedY) / 2;
      const cur = bridge.currentY;
      const vy = gs.vy;

      // 快速向下划或拖过半屏下方阈值 → 关闭
      if (vy > 1.05 || cur > bridge.collapsedY + 95) {
        bridge.snapTo('closed');
        return;
      }
      // 快速向上划或拖过中线 → 展开全屏
      if (vy < -0.35 || cur < midY) {
        bridge.snapTo('expanded');
        return;
      }
      // 从展开态下滑 → 回到半屏
      if (bridge.expanded && (vy > 0.35 || cur >= midY)) {
        bridge.snapTo('collapsed');
        return;
      }
      // 从半屏轻滑 → 决定关闭或回弹半屏
      if (!bridge.expanded && vy > 0.45 && gs.dy > 30) {
        bridge.snapTo('closed');
        return;
      }
      bridge.snapTo('collapsed');
    },
    onPanResponderTerminate: () => {
      bridge.snapTo(bridge.expanded ? 'expanded' : 'collapsed');
    },
  });
  return {
    panHandlers: panResponder.panHandlers,
    isExpanded: () => bridge.expanded,
    setGeometry: (expandedY: number, collapsedY: number, screenHeight: number, snapTo: DragBridge['snapTo']) => {
      bridge.expandedY = expandedY;
      bridge.collapsedY = collapsedY;
      bridge.screenHeight = screenHeight;
      bridge.snapTo = snapTo;
    },
    setExpandedState: (expanded: boolean, currentY?: number) => {
      bridge.expanded = expanded;
      if (typeof currentY === 'number') bridge.currentY = currentY;
    },
    setCurrentY: (currentY: number) => {
      bridge.currentY = currentY;
    },
  };
}

/**
 * 全局自制相册媒体选择抽屉（还原 Figma `294:849` + `295:940`）：
 * - 支持手指拖动顶栏 / 抓手流畅展开全屏、下拉收起或关闭（纯原生线程 120fps 弹簧动画）；
 * - 半屏状态下向上浏览网格也会自动丝滑展开全屏；
 * - 支持底部勾选「原图」，并自动分页加载手机全量相册；
 * - 内置权限检查去重、按类型缓存与瞬态重试，彻底消除连续打开两次读取不到的问题。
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
  showOriginalToggle,
  inline = false,
}: ChatMediaPickerSheetProps) {
  const { isDark } = useAppTheme();
  const palette = isDark ? chatColors.dark : chatColors.light;
  const font = useSharedTypography();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();

  const expandedY = Math.max(insets.top + 6, 16);
  const collapsedHeight = Math.min(height * 0.66, 560);
  const collapsedY = Math.max(expandedY + 96, Math.round(height - collapsedHeight));
  const sheetHeight = Math.max(320, height - expandedY);

  const [mounted, setMounted] = useState(visible);
  const [expanded, setExpanded] = useState(false);
  const [useOriginal, setUseOriginal] = useState(false);
  const [loading, setLoading] = useState(false);
  const [prevVisible, setPrevVisible] = useState(visible);
  const [assets, setAssets] = useState<MediaLibrary.Asset[]>(
    () => cachedAssetsByKind[mediaTypes]?.assets ?? [],
  );
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [previewAsset, setPreviewAsset] = useState<MediaLibrary.Asset | null>(null);
  const [permissionDenied, setPermissionDenied] = useState(false);
  const [resolving, setResolving] = useState(false);

  const endCursorRef = useRef<string | undefined>(cachedAssetsByKind[mediaTypes]?.endCursor);
  const hasNextPageRef = useRef(Boolean(cachedAssetsByKind[mediaTypes]?.hasNextPage));
  const loadingMoreRef = useRef(false);
  const loadGenRef = useRef(0);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const [backdropOpacity] = useState(() => new Animated.Value(0));
  const [sheetTranslateY] = useState(() => new Animated.Value(height));
  const [dragCtrl] = useState(() =>
    createSheetDragBundle({ expandedY, collapsedY, screenHeight: height }, sheetTranslateY),
  );

  const columns = width >= 768 ? 5 : 4;
  const tileGap = 3;
  const tileSize = Math.floor((width - tileGap * (columns - 1)) / columns);
  const effectiveMax = Math.max(1, maxSelection);
  const isSingle = effectiveMax === 1;
  const originalToggleVisible =
    typeof showOriginalToggle === 'boolean' ? showOriginalToggle : mediaTypes !== 'video';

  const resolvedTitle =
    title ?? (mediaTypes === 'photo' ? '选择照片' : mediaTypes === 'video' ? '选择视频' : '照片与视频');
  const emptyText =
    mediaTypes === 'photo'
      ? '相册暂无照片'
      : mediaTypes === 'video'
        ? '相册暂无视频'
        : '相册暂无照片或视频';

  const animateSnap = useCallback(
    (target: 'expanded' | 'collapsed' | 'closed') => {
      if (target === 'closed') {
        haptic.light();
        dragCtrl.setExpandedState(false);
        setExpanded(false);
        Animated.parallel([
          Animated.timing(backdropOpacity, {
            toValue: 0,
            duration: 180,
            easing: Easing.in(Easing.cubic),
            useNativeDriver: true,
          }),
          Animated.timing(sheetTranslateY, {
            toValue: height,
            duration: 210,
            easing: Easing.in(Easing.cubic),
            useNativeDriver: true,
          }),
        ]).start(() => {
          dragCtrl.setCurrentY(height);
          onCloseRef.current();
        });
        return;
      }

      const toVal = target === 'expanded' ? expandedY : collapsedY;
      const nextExpanded = target === 'expanded';
      if (dragCtrl.isExpanded() !== nextExpanded) {
        haptic.light();
      }
      dragCtrl.setExpandedState(nextExpanded, toVal);
      setExpanded(nextExpanded);

      Animated.spring(sheetTranslateY, {
        toValue: toVal,
        damping: 22,
        stiffness: 260,
        mass: 0.86,
        useNativeDriver: true,
      }).start();
    },
    [backdropOpacity, sheetTranslateY, height, expandedY, collapsedY, dragCtrl],
  );

  useEffect(() => {
    dragCtrl.setGeometry(expandedY, collapsedY, height, animateSnap);
  }, [dragCtrl, expandedY, collapsedY, height, animateSnap]);

  // 渲染期同步打开状态：缓存命中则秒出不闪骨架，未命中则首帧直接显示骨架不闪空态
  if (visible !== prevVisible) {
    setPrevVisible(visible);
    if (visible) {
      const cached = cachedAssetsByKind[mediaTypes];
      setMounted(true);
      setExpanded(false);
      setSelectedIds([]);
      setPreviewAsset(null);
      setUseOriginal(false);
      setPermissionDenied(false);
      if (cached && cached.assets.length > 0) {
        setAssets(cached.assets);
        setLoading(false);
      } else {
        setAssets([]);
        setLoading(true);
      }
    }
  }

  // 进场 / 退场动画（完全替代系统 Modal slide，避免快速连开连关时的原生 Modal 冲突）
  useEffect(() => {
    if (visible) {
      dragCtrl.setExpandedState(false, collapsedY);
      backdropOpacity.stopAnimation();
      sheetTranslateY.stopAnimation();
      backdropOpacity.setValue(0);
      sheetTranslateY.setValue(height);

      Animated.parallel([
        Animated.timing(backdropOpacity, {
          toValue: 1,
          duration: 200,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
        Animated.spring(sheetTranslateY, {
          toValue: collapsedY,
          damping: 22,
          stiffness: 250,
          mass: 0.88,
          useNativeDriver: true,
        }),
      ]).start();
      return undefined;
    }

    if (!mounted) return undefined;
    let alive = true;
    Animated.parallel([
      Animated.timing(backdropOpacity, {
        toValue: 0,
        duration: 170,
        easing: Easing.in(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(sheetTranslateY, {
        toValue: height,
        duration: 195,
        easing: Easing.in(Easing.cubic),
        useNativeDriver: true,
      }),
    ]).start(() => {
      if (alive) setMounted(false);
    });
    return () => {
      alive = false;
    };
  }, [visible, mounted, height, collapsedY, backdropOpacity, sheetTranslateY, dragCtrl]);

  const fetchFirstPage = useCallback(
    async (gen: number) => {
      const hasCached = Boolean(cachedAssetsByKind[mediaTypes]?.assets.length);
      try {
        const granted = await ensureMediaPermission();
        if (loadGenRef.current !== gen) return;
        if (!granted) {
          setPermissionDenied(true);
          if (!hasCached) setAssets([]);
          setLoading(false);
          return;
        }
        setPermissionDenied(false);

        const loadOnce = () =>
          MediaLibrary.getAssetsAsync({
            first: 80,
            mediaType: resolveMediaTypes(mediaTypes),
            sortBy: [[MediaLibrary.SortBy.creationTime, false]],
          });

        let page: MediaLibrary.PagedInfo<MediaLibrary.Asset>;
        try {
          page = await loadOnce();
        } catch {
          // 连续开关相册时的瞬态桥接抖动：220ms 后自动重试一次
          await new Promise((r) => setTimeout(r, 220));
          if (loadGenRef.current !== gen) return;
          page = await loadOnce();
        }

        if (loadGenRef.current !== gen) return;
        const list = page.assets || [];
        endCursorRef.current = page.endCursor;
        hasNextPageRef.current = Boolean(page.hasNextPage);
        cachedAssetsByKind[mediaTypes] = {
          assets: list,
          endCursor: page.endCursor,
          hasNextPage: Boolean(page.hasNextPage),
        };
        setAssets(list);
        setLoading(false);
      } catch {
        if (loadGenRef.current !== gen) return;
        // 若已有缓存照片，静默保留，不误判为无权限或清空列表
        setLoading(false);
      }
    },
    [mediaTypes],
  );

  useEffect(() => {
    if (!visible) return;
    loadingMoreRef.current = false;
    const cached = cachedAssetsByKind[mediaTypes];
    endCursorRef.current = cached?.endCursor;
    hasNextPageRef.current = Boolean(cached?.hasNextPage);

    const gen = loadGenRef.current + 1;
    loadGenRef.current = gen;
    void fetchFirstPage(gen);

    return () => {
      loadGenRef.current += 1;
    };
  }, [visible, mediaTypes, fetchFirstPage]);

  const handleLoadMore = useCallback(async () => {
    if (!hasNextPageRef.current || loadingMoreRef.current || !endCursorRef.current) return;
    loadingMoreRef.current = true;
    const gen = loadGenRef.current;
    try {
      const page = await MediaLibrary.getAssetsAsync({
        first: 80,
        after: endCursorRef.current,
        mediaType: resolveMediaTypes(mediaTypes),
        sortBy: [[MediaLibrary.SortBy.creationTime, false]],
      });
      if (loadGenRef.current !== gen) return;
      endCursorRef.current = page.endCursor;
      hasNextPageRef.current = Boolean(page.hasNextPage);
      if (page.assets?.length) {
        setAssets((prev) => {
          const existing = new Set(prev.map((a) => a.id));
          const extra = page.assets.filter((a) => !existing.has(a.id));
          const merged = extra.length ? [...prev, ...extra] : prev;
          cachedAssetsByKind[mediaTypes] = {
            assets: merged,
            endCursor: page.endCursor,
            hasNextPage: Boolean(page.hasNextPage),
          };
          return merged;
        });
      }
    } catch {
      hasNextPageRef.current = false;
    } finally {
      loadingMoreRef.current = false;
    }
  }, [mediaTypes]);

  const handleGridScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (!dragCtrl.isExpanded() && e.nativeEvent.contentOffset.y > 28) {
        animateSnap('expanded');
      }
    },
    [dragCtrl, animateSnap],
  );

  const toggleSelect = (id: string) => {
    haptic.selection();
    setSelectedIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (isSingle) return [id];
      if (prev.length >= effectiveMax) return prev;
      return [...prev, id];
    });
  };

  const handleConfirmIds = async (targetIds: string[]) => {
    if (!targetIds.length || resolving) return;
    setResolving(true);
    haptic.medium();
    try {
      const picked: PickedMediaAsset[] = [];
      for (const id of targetIds) {
        const asset = assets.find((a) => a.id === id);
        if (!asset) continue;
        let uri = asset.uri;
        try {
          const info = await MediaLibrary.getAssetInfoAsync(asset, {
            shouldDownloadFromNetwork: useOriginal,
          });
          if (info?.localUri) uri = info.localUri;
        } catch {}
        picked.push({
          uri,
          type: asset.mediaType === 'video' ? 'video' : 'image',
          width: asset.width,
          height: asset.height,
          duration: asset.duration,
          fileName: asset.filename,
          original: useOriginal,
        });
      }
      setPreviewAsset(null);
      onClose();
      if (picked.length > 0) onSendAssets(picked);
    } finally {
      setResolving(false);
    }
  };

  const handleConfirmSend = () => {
    void handleConfirmIds(selectedIds);
  };

  if (!mounted) return null;

  const confirmBtnText = resolving
    ? '处理中'
    : selectedIds.length > 0
      ? isSingle
        ? confirmLabel
        : `${confirmLabel} (${selectedIds.length})`
      : confirmLabel;

  const sheetContent = (
    <View style={[styles.root, inline && styles.inlineRoot]} pointerEvents="box-none">
      <Animated.View
        pointerEvents="none"
        style={[styles.backdropTint, { opacity: backdropOpacity }]}
      />
      <Pressable
        style={StyleSheet.absoluteFill}
        onPress={() => animateSnap('closed')}
        accessibilityRole="button"
        accessibilityLabel="关闭相册选择"
      />
      <Animated.View
        style={[
          styles.sheet,
          {
            height: sheetHeight,
            backgroundColor: palette.pageBg,
            paddingBottom: Math.max(insets.bottom, 10),
            transform: [{ translateY: sheetTranslateY }],
          },
        ]}
      >
        {/* 可拖动抓手 + 顶部标题栏：支持手指上下顺滑拖动展开全屏 / 收起 / 关闭，也支持点击切换 */}
        <View {...dragCtrl.panHandlers} style={styles.dragZone}>
          <Pressable
            onPress={() => animateSnap(expanded ? 'collapsed' : 'expanded')}
            style={styles.grabberWrap}
            accessibilityRole="button"
            accessibilityLabel={expanded ? '收起相册抽屉' : '展开全屏选择媒体'}
          >
            <View style={[styles.grabber, { backgroundColor: palette.mutedText }]} />
          </Pressable>

          <View style={[styles.header, { borderBottomColor: palette.divider }]}>
            <Pressable
              onPress={() => animateSnap('closed')}
              style={({ pressed }) => [styles.headerSideBtn, pressed && styles.pressed]}
            >
              <Text style={[styles.cancelText, font('400'), { color: palette.primaryText }]}>
                取消
              </Text>
            </Pressable>

            <Pressable
              onPress={() => animateSnap(expanded ? 'collapsed' : 'expanded')}
              style={styles.titleBtn}
            >
              <Text style={[styles.titleText, font('600'), { color: palette.primaryText }]}>
                {resolvedTitle}
              </Text>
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
        </View>

        <SkeletonCrossfade
          loading={loading}
          delayMs={0}
          fadeMs={180}
          style={styles.bodyFlex}
          skeleton={<MediaGridSkeleton columns={columns} rows={5} dark={isDark} />}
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
              ) : (
                <Pressable
                  onPress={() => {
                    haptic.light();
                    setLoading(true);
                    const gen = loadGenRef.current + 1;
                    loadGenRef.current = gen;
                    void fetchFirstPage(gen);
                  }}
                  style={({ pressed }) => [pressed && styles.pressed]}
                >
                  <GlassSurface dark={isDark} radius={22} style={styles.fallbackBtn}>
                    <Text style={[styles.fallbackText, font('600'), { color: palette.accent }]}>
                      重新读取相册
                    </Text>
                  </GlassSurface>
                </Pressable>
              )}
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
              onScroll={handleGridScroll}
              scrollEventThrottle={16}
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
                    onPress={() => {
                      haptic.light();
                      setPreviewAsset(item);
                    }}
                    accessibilityRole="button"
                    accessibilityLabel="全屏预览"
                    style={[styles.tile, { width: tileSize, height: tileSize }]}
                  >
                    <Image
                      source={{ uri: item.uri }}
                      contentFit="cover"
                      style={StyleSheet.absoluteFill}
                    />
                    {isSelected && <View style={styles.selectedScrim} />}
                    <Pressable
                      onPress={(e) => {
                        e.stopPropagation();
                        toggleSelect(item.id);
                      }}
                      hitSlop={10}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: isSelected }}
                      accessibilityLabel={isSelected ? '取消选择' : '选择'}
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
                    </Pressable>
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

        {/* 底部工具栏：原图勾选 */}
        {originalToggleVisible ? (
          <View style={[styles.footerBar, { borderTopColor: palette.divider }]}>
            <Pressable
              onPress={() => {
                haptic.selection();
                setUseOriginal((prev) => !prev);
              }}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: useOriginal }}
              accessibilityLabel="发送原图"
              style={({ pressed }) => [styles.originalToggle, pressed && styles.pressed]}
            >
              <View
                style={[
                  styles.originalCheck,
                  useOriginal
                    ? { backgroundColor: palette.accent, borderColor: palette.accent }
                    : { borderColor: palette.secondaryText },
                ]}
              >
                {useOriginal ? <Ionicons name="checkmark" size={12} color="#ffffff" /> : null}
              </View>
              <Text
                style={[
                  styles.originalLabel,
                  font(useOriginal ? '600' : '500'),
                  { color: useOriginal ? palette.accent : palette.primaryText },
                ]}
              >
                原图
              </Text>
            </Pressable>
          </View>
        ) : null}
      </Animated.View>

      {/* 发送前全屏预览层（不嵌套第二个 Modal，iOS / Android 与内联模式均丝滑可用） */}
      {previewAsset ? (() => {
        const previewSelIdx = selectedIds.indexOf(previewAsset.id);
        const previewSelected = previewSelIdx >= 0;
        const previewIsVideo = previewAsset.mediaType === 'video';
        const previewSendIds = selectedIds.length > 0 ? selectedIds : [previewAsset.id];
        const previewBtnText = resolving
          ? '处理中'
          : previewSendIds.length > 0 && !isSingle && selectedIds.length > 0
            ? `${confirmLabel} (${selectedIds.length})`
            : confirmLabel;
        return (
          <View style={styles.previewOverlay}>
            <Image
              source={{ uri: previewAsset.uri }}
              contentFit="contain"
              style={StyleSheet.absoluteFill}
            />
            {previewIsVideo ? (
              <View style={styles.previewVideoBadge} pointerEvents="none">
                <Ionicons name="videocam" size={15} color="#ffffff" />
                <Text style={[styles.previewVideoBadgeText, font('500')]}>
                  视频 {formatVideoDuration(previewAsset.duration)}
                </Text>
              </View>
            ) : null}

            <View
              style={[
                styles.previewTopBar,
                { paddingTop: Math.max(insets.top + 8, 18) },
              ]}
            >
              <Pressable
                onPress={() => {
                  haptic.light();
                  setPreviewAsset(null);
                }}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel="返回相册网格"
                style={({ pressed }) => [styles.previewBackBtn, pressed && styles.pressed]}
              >
                <Ionicons name="chevron-back" size={24} color="#ffffff" />
              </Pressable>

              <Pressable
                onPress={() => toggleSelect(previewAsset.id)}
                hitSlop={10}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: previewSelected }}
                accessibilityLabel={previewSelected ? '取消选择当前项' : '选择当前项'}
                style={styles.previewSelectBtn}
              >
                <View
                  style={[
                    styles.previewBadge,
                    previewSelected
                      ? { backgroundColor: palette.accent, borderColor: '#ffffff' }
                      : styles.badgeUnselected,
                  ]}
                >
                  {previewSelected ? (
                    isSingle ? (
                      <Ionicons name="checkmark" size={16} color="#ffffff" />
                    ) : (
                      <Text style={[styles.previewBadgeText, font('700')]}>
                        {previewSelIdx + 1}
                      </Text>
                    )
                  ) : null}
                </View>
              </Pressable>
            </View>

            <View
              style={[
                styles.previewBottomBar,
                { paddingBottom: Math.max(insets.bottom + 10, 18) },
              ]}
            >
              {originalToggleVisible ? (
                <Pressable
                  onPress={() => {
                    haptic.selection();
                    setUseOriginal((prev) => !prev);
                  }}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: useOriginal }}
                  accessibilityLabel="发送原图"
                  style={({ pressed }) => [styles.originalToggle, pressed && styles.pressed]}
                >
                  <View
                    style={[
                      styles.originalCheck,
                      useOriginal
                        ? { backgroundColor: palette.accent, borderColor: palette.accent }
                        : { borderColor: 'rgba(255,255,255,0.75)' },
                    ]}
                  >
                    {useOriginal ? <Ionicons name="checkmark" size={12} color="#ffffff" /> : null}
                  </View>
                  <Text
                    style={[
                      styles.originalLabel,
                      font(useOriginal ? '600' : '500'),
                      { color: useOriginal ? '#409cff' : '#ffffff' },
                    ]}
                  >
                    原图
                  </Text>
                </Pressable>
              ) : (
                <View />
              )}

              <Pressable
                disabled={resolving}
                onPress={() => void handleConfirmIds(previewSendIds)}
                style={({ pressed }) => [
                  styles.sendPill,
                  { backgroundColor: palette.accent },
                  pressed && styles.pressed,
                ]}
              >
                <Text style={[styles.sendText, font('600'), { color: '#ffffff' }]}>
                  {previewBtnText}
                </Text>
              </Pressable>
            </View>
          </View>
        );
      })() : null}
    </View>
  );

  if (inline) return sheetContent;

  return (
    <Modal
      visible={mounted}
      transparent
      animationType="none"
      statusBarTranslucent
      onRequestClose={() => {
        if (previewAsset) {
          setPreviewAsset(null);
          return;
        }
        animateSnap('closed');
      }}
    >
      {sheetContent}
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  inlineRoot: {
    ...StyleSheet.absoluteFill,
    zIndex: 100,
  },
  backdropTint: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(0,0,0,0.36)',
  },
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    borderTopLeftRadius: 26,
    borderTopRightRadius: 26,
    overflow: 'hidden',
  },
  dragZone: {
    paddingTop: 8,
  },
  grabberWrap: {
    alignItems: 'center',
    paddingVertical: 6,
  },
  grabber: {
    width: 40,
    height: 4.5,
    borderRadius: 2.25,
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
  bodyFlex: { flex: 1 },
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
  footerBar: {
    paddingHorizontal: 20,
    paddingTop: 10,
    paddingBottom: 4,
    borderTopWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  originalToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 6,
    paddingHorizontal: 14,
  },
  originalCheck: {
    width: 19,
    height: 19,
    borderRadius: 9.5,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  originalLabel: {
    fontSize: 15,
  },
  previewOverlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: '#000000',
    zIndex: 40,
    justifyContent: 'space-between',
  },
  previewTopBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingBottom: 12,
    backgroundColor: 'rgba(0,0,0,0.42)',
  },
  previewBackBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewSelectBtn: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewBadge: {
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: 1.8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewBadgeText: {
    color: '#ffffff',
    fontSize: 13,
  },
  previewVideoBadge: {
    position: 'absolute',
    alignSelf: 'center',
    bottom: 92,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(0,0,0,0.62)',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
  },
  previewVideoBadgeText: {
    color: '#ffffff',
    fontSize: 13,
    fontVariant: ['tabular-nums'],
  },
  previewBottomBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingTop: 12,
    backgroundColor: 'rgba(0,0,0,0.52)',
  },
  pressed: Platform.OS === 'ios' ? { opacity: 0.7 } : {},
});
