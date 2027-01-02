import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  Linking,
  Platform,
  Animated,
  FlatList,
  Modal,
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { Image } from 'expo-image';
import { safeManipulateImage, type ImageManipulatorAction } from '../../utils/safeImageManipulator';
import { Ionicons } from '@expo/vector-icons';
import * as MediaLibrary from 'expo-media-library/legacy';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAppTheme } from '../../context/ThemeContext';
import { haptic } from '../../constants/haptics';
import GlassSurface from '../ui/GlassSurface';
import { SkeletonCrossfade } from '../ui/Skeleton';
import { MediaGridSkeleton } from '../ui/SkeletonPresets';
import { useSharedTypography } from '../ui/sharedTypography';
import { profileColors } from './profileDesign';

interface AvatarCropModalProps {
  visible: boolean;
  onClose: () => void;
  onConfirmUri: (uri: string) => void;
  onFallbackSystemPicker: () => void;
}

/**
 * 更换头像图片选择与裁剪预览全套界面（严格还原 Figma `396:15219` 图片选择 + `395:779` 裁剪预览）。
 */
interface CropPanBridge {
  x: number;
  y: number;
}

function resetCropPanBridge(bridge: CropPanBridge) {
  bridge.x = 0;
  bridge.y = 0;
}

function createCropPanResponder(bridge: CropPanBridge, pan: Animated.ValueXY) {
  const maxShift = 90;
  return PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderMove: (_, gs) => {
      const nx = Math.max(-maxShift, Math.min(maxShift, bridge.x + gs.dx));
      const ny = Math.max(-maxShift, Math.min(maxShift, bridge.y + gs.dy));
      pan.setValue({ x: nx, y: ny });
    },
    onPanResponderRelease: (_, gs) => {
      const nx = Math.max(-maxShift, Math.min(maxShift, bridge.x + gs.dx));
      const ny = Math.max(-maxShift, Math.min(maxShift, bridge.y + gs.dy));
      bridge.x = nx;
      bridge.y = ny;
    },
  });
}

let cachedAvatarPhotos: MediaLibrary.Asset[] = [];

const ALL_MODAL_ORIENTATIONS: (
  | 'portrait'
  | 'portrait-upside-down'
  | 'landscape'
  | 'landscape-left'
  | 'landscape-right'
)[] = ['portrait', 'portrait-upside-down', 'landscape', 'landscape-left', 'landscape-right'];

async function ensureAvatarMediaPermission(): Promise<{ granted: boolean; limited: boolean }> {
  try {
    const current = await MediaLibrary.getPermissionsAsync();
    if (current.granted || current.status === 'granted' || current.accessPrivileges === 'limited') {
      return { granted: true, limited: current.accessPrivileges === 'limited' };
    }
    const requested = await MediaLibrary.requestPermissionsAsync();
    const ok = Boolean(
      requested.granted ||
        requested.status === 'granted' ||
        requested.accessPrivileges === 'limited',
    );
    return { granted: ok, limited: requested.accessPrivileges === 'limited' };
  } catch {
    return { granted: false, limited: false };
  }
}

export default function AvatarCropModal({
  visible,
  onClose,
  onConfirmUri,
  onFallbackSystemPicker,
}: AvatarCropModalProps) {
  const { isDark } = useAppTheme();
  const palette = isDark ? profileColors.dark : profileColors.light;
  const font = useSharedTypography();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();

  const [step, setStep] = useState<'pick' | 'crop'>('pick');
  const [loading, setLoading] = useState(visible && cachedAvatarPhotos.length === 0);
  const [prevVisible, setPrevVisible] = useState(visible);
  const [permissionDenied, setPermissionDenied] = useState(false);
  const [limitedAccess, setLimitedAccess] = useState(false);
  const [assets, setAssets] = useState<MediaLibrary.Asset[]>(() => cachedAvatarPhotos);
  const [selectedAsset, setSelectedAsset] = useState<MediaLibrary.Asset | null>(null);
  const [cropUri, setCropUri] = useState<string | null>(null);
  const [cropDims, setCropDims] = useState<{ width: number; height: number } | null>(null);
  const [scale, setScale] = useState(1);
  const [resolving, setResolving] = useState(false);
  const [cropping, setCropping] = useState(false);
  const endCursorRef = useRef<string | undefined>(undefined);
  const hasNextPageRef = useRef<boolean>(false);
  const loadingMoreRef = useRef<boolean>(false);
  const pendingFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (pendingFallbackTimerRef.current) {
      clearTimeout(pendingFallbackTimerRef.current);
      pendingFallbackTimerRef.current = null;
    }
  }, []);

  if (visible !== prevVisible) {
    setPrevVisible(visible);
    if (visible) {
      setStep('pick');
      setSelectedAsset(null);
      setCropUri(null);
      setScale(1);
      setPermissionDenied(false);
      setLimitedAccess(false);
      if (cachedAvatarPhotos.length > 0) {
        setAssets(cachedAvatarPhotos);
        setLoading(false);
      } else {
        setAssets([]);
        setLoading(true);
      }
    }
  }

  const [pan] = useState(() => new Animated.ValueXY({ x: 0, y: 0 }));
  const [panBridge] = useState<CropPanBridge>(() => ({ x: 0, y: 0 }));
  const [cropPanResponder] = useState(() => createCropPanResponder(panBridge, pan));

  const columns = width >= 768 ? 5 : 4;
  const tileGap = 3;
  const tileSize = Math.floor((width - tileGap * (columns - 1)) / columns);
  // 同时受屏幕宽高钳位，确保 iPad 横屏下裁剪区与底部缩放控件永不越界裁切
  const cropDiameter = Math.max(180, Math.min(width - 56, height - 290, 320));

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    resetCropPanBridge(panBridge);
    pan.setValue({ x: 0, y: 0 });

    (async () => {
      try {
        const perm = await ensureAvatarMediaPermission();
        if (cancelled) return;
        setLimitedAccess(perm.limited);
        if (!perm.granted) {
          setPermissionDenied(true);
          if (cachedAvatarPhotos.length === 0) setAssets([]);
          setLoading(false);
          return;
        }
        const loadOnce = () =>
          MediaLibrary.getAssetsAsync({
            first: 80,
            mediaType: [MediaLibrary.MediaType.photo],
            sortBy: [[MediaLibrary.SortBy.creationTime, false]],
          });
        let page: MediaLibrary.PagedInfo<MediaLibrary.Asset>;
        try {
          page = await loadOnce();
        } catch {
          await new Promise((r) => setTimeout(r, 220));
          if (cancelled) return;
          page = await loadOnce();
        }
        if (!cancelled) {
          const list = page.assets || [];
          cachedAvatarPhotos = list;
          endCursorRef.current = page.endCursor;
          hasNextPageRef.current = Boolean(page.hasNextPage);
          setAssets(list);
          setLoading(false);
        }
      } catch {
        if (!cancelled) {
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [visible, pan, panBridge]);

  const loadMoreAssets = useCallback(async () => {
    if (!hasNextPageRef.current || loadingMoreRef.current || !endCursorRef.current) return;
    loadingMoreRef.current = true;
    try {
      const page = await MediaLibrary.getAssetsAsync({
        first: 80,
        after: endCursorRef.current,
        mediaType: [MediaLibrary.MediaType.photo],
        sortBy: [[MediaLibrary.SortBy.creationTime, false]],
      });
      endCursorRef.current = page.endCursor;
      hasNextPageRef.current = Boolean(page.hasNextPage);
      if (page.assets?.length) {
        setAssets((prev) => {
          const seen = new Set(prev.map((a) => a.id));
          const merged = [...prev, ...page.assets.filter((a) => !seen.has(a.id))];
          cachedAvatarPhotos = merged;
          return merged;
        });
      }
    } catch {} finally {
      loadingMoreRef.current = false;
    }
  }, []);

  const handleNextToCrop = async () => {
    if (!selectedAsset || resolving) return;
    haptic.light();
    setResolving(true);
    try {
      let uri = selectedAsset.uri;
      let imgW = selectedAsset.width || 0;
      let imgH = selectedAsset.height || 0;
      try {
        const info = await MediaLibrary.getAssetInfoAsync(selectedAsset, {
          shouldDownloadFromNetwork: true,
        });
        if (info?.localUri) uri = info.localUri;
        if (info?.width) imgW = info.width;
        if (info?.height) imgH = info.height;
      } catch {}
      if (/^ph:\/\//i.test(uri)) {
        Alert.alert('图片下载失败', '该 iCloud 照片尚未下载到本机，请检查网络后重试。');
        return;
      }
      setCropUri(uri);
      setCropDims(imgW > 0 && imgH > 0 ? { width: imgW, height: imgH } : null);
      setScale(1);
      resetCropPanBridge(panBridge);
      pan.setValue({ x: 0, y: 0 });
      setStep('crop');
    } finally {
      setResolving(false);
    }
  };

  // 按用户实际拖动 pan 与缩放 scale 像素级真实裁剪并输出 640×640 高清头像
  const handleConfirmCrop = async () => {
    if (!cropUri || cropping) return;
    setCropping(true);
    try {
      const naturalW = cropDims?.width ?? 0;
      const naturalH = cropDims?.height ?? 0;
      const actions: ImageManipulatorAction[] = [];
      if (naturalW > 0 && naturalH > 0) {
        // 预览图以 cover 模式铺满 cropDiameter × cropDiameter 并乘以 scale、偏移 panBridge
        const baseFit = Math.max(cropDiameter / naturalW, cropDiameter / naturalH);
        const totalScale = baseFit * Math.max(1, scale);
        const cropW = Math.min(naturalW, Math.max(1, Math.round(cropDiameter / totalScale)));
        const cropH = Math.min(naturalH, Math.max(1, Math.round(cropDiameter / totalScale)));
        const centerX = naturalW / 2 - panBridge.x / totalScale;
        const centerY = naturalH / 2 - panBridge.y / totalScale;
        const originX = Math.max(0, Math.min(naturalW - cropW, Math.round(centerX - cropW / 2)));
        const originY = Math.max(0, Math.min(naturalH - cropH, Math.round(centerY - cropH / 2)));
        actions.push({ crop: { originX, originY, width: cropW, height: cropH } });
      }
      actions.push({ resize: { width: 640 } });
      const result = await safeManipulateImage(cropUri, actions, {
        compress: 0.88,
        format: 'jpeg',
      });
      haptic.success();
      onConfirmUri(result?.uri || cropUri);
    } catch {
      haptic.success();
      onConfirmUri(cropUri);
    } finally {
      setCropping(false);
    }
  };

  const triggerSystemPickerFallback = useCallback(() => {
    haptic.light();
    onClose();
    if (pendingFallbackTimerRef.current) clearTimeout(pendingFallbackTimerRef.current);
    // 等待当前全屏 Modal 彻底退场后再拉起 iOS 原生 PHPicker，杜绝 UIKit 静默丢弃
    pendingFallbackTimerRef.current = setTimeout(() => {
      pendingFallbackTimerRef.current = null;
      onFallbackSystemPicker();
    }, Platform.OS === 'ios' ? 380 : 60);
  }, [onClose, onFallbackSystemPicker]);

  if (!visible) return null;

  return (
    <Modal
      visible
      transparent={false}
      presentationStyle="fullScreen"
      supportedOrientations={ALL_MODAL_ORIENTATIONS}
      animationType="slide"
      onRequestClose={onClose}
    >
      <View
        style={[
          styles.root,
          { backgroundColor: step === 'crop' ? '#0d0d11' : palette.pageBg },
        ]}
      >
        {/* 顶部栏 */}
        <View
          style={[
            styles.topBar,
            {
              paddingTop: Math.max(insets.top + 8, 18),
              borderBottomColor: step === 'crop' ? 'rgba(255,255,255,0.12)' : palette.separator,
            },
          ]}
        >
          <Pressable
            onPress={() => {
              haptic.light();
              if (step === 'crop') setStep('pick');
              else onClose();
            }}
            style={({ pressed }) => [styles.topSideBtn, pressed && styles.pressed]}
          >
            <Text
              style={[
                styles.topSideText,
                font('400'),
                { color: step === 'crop' ? '#ffffff' : palette.primaryText },
              ]}
            >
              {step === 'crop' ? '重选' : '取消'}
            </Text>
          </Pressable>

          <Text
            style={[
              styles.topTitle,
              font('600'),
              { color: step === 'crop' ? '#ffffff' : palette.primaryText },
            ]}
          >
            {step === 'crop' ? '裁剪头像' : '选择照片'}
          </Text>

          {step === 'pick' ? (
            <Pressable
              disabled={!selectedAsset}
              onPress={handleNextToCrop}
              style={({ pressed }) => [
                styles.topActionPill,
                {
                  backgroundColor: selectedAsset ? palette.accent : palette.separator,
                },
                pressed && styles.pressed,
              ]}
            >
              <Text
                style={[
                  styles.topActionText,
                  font('600'),
                  { color: selectedAsset ? '#ffffff' : palette.mutedText },
                ]}
              >
                下一步
              </Text>
            </Pressable>
          ) : (
            <Pressable
              disabled={!cropUri || cropping}
              onPress={() => {
                void handleConfirmCrop();
              }}
              style={({ pressed }) => [
                styles.topActionPill,
                { backgroundColor: palette.accent, opacity: cropping ? 0.6 : 1 },
                pressed && styles.pressed,
              ]}
            >
              <Text style={[styles.topActionText, font('600'), { color: '#ffffff' }]}>
                {cropping ? '裁剪中' : '完成'}
              </Text>
            </Pressable>
          )}
        </View>

        {step === 'pick' ? (
          <View style={{ flex: 1 }}>
            {limitedAccess && !permissionDenied ? (
              <View style={[styles.limitedBar, { borderBottomColor: palette.separator }]}>
                <Text style={[styles.limitedText, font('400'), { color: palette.secondaryText }]} numberOfLines={1}>
                  仅授权部分照片，也可直接用系统相册
                </Text>
                <Pressable onPress={triggerSystemPickerFallback} style={({ pressed }) => [pressed && styles.pressed]}>
                  <Text style={[styles.limitedBtn, font('600'), { color: palette.accent }]}>系统相册</Text>
                </Pressable>
              </View>
            ) : null}
          <SkeletonCrossfade
            loading={loading}
            delayMs={0}
            fadeMs={180}
            style={{ flex: 1 }}
            skeleton={<MediaGridSkeleton columns={columns} rows={5} dark={isDark} />}
          >
            {permissionDenied || assets.length === 0 ? (
              <View style={styles.center}>
                <Ionicons name="images-outline" size={42} color={palette.mutedText} />
                <Text style={[styles.emptyTitle, font('500'), { color: palette.primaryText }]}>
                  {permissionDenied ? '未获得相册照片列表权限' : '相册中暂无可访问照片'}
                </Text>
                <Pressable
                  onPress={triggerSystemPickerFallback}
                  style={({ pressed }) => [pressed && styles.pressed]}
                >
                  <GlassSurface dark={isDark} radius={22} style={styles.fallbackPill}>
                    <Text style={[styles.fallbackText, font('600'), { color: palette.accent }]}>
                      使用系统相册裁剪
                    </Text>
                  </GlassSurface>
                </Pressable>
                <Pressable
                  onPress={() => {
                    haptic.light();
                    void Linking.openSettings();
                  }}
                  style={({ pressed }) => [pressed && styles.pressed, { paddingVertical: 6 }]}
                >
                  <Text style={[styles.fallbackText, font('500'), { color: palette.secondaryText, fontSize: 13 }]}>
                    前往系统设置管理相册权限
                  </Text>
                </Pressable>
              </View>
            ) : (
              <FlatList
                data={assets}
                extraData={{ selectedId: selectedAsset?.id ?? null, isDark }}
                key={columns}
                numColumns={columns}
                keyExtractor={(item) => item.id}
                onEndReached={() => {
                  void loadMoreAssets();
                }}
                onEndReachedThreshold={0.4}
                initialNumToRender={12}
                maxToRenderPerBatch={8}
                windowSize={3}
                columnWrapperStyle={{ gap: tileGap }}
                contentContainerStyle={{ gap: tileGap, paddingBottom: Math.max(insets.bottom + 16, 24) }}
                renderItem={({ item }) => {
                  const isSelected = selectedAsset?.id === item.id;
                  return (
                    <Pressable
                      onPress={() => {
                        haptic.selection();
                        setSelectedAsset(isSelected ? null : item);
                      }}
                      style={[styles.tile, { width: tileSize, height: tileSize }]}
                    >
                      <Image
                        source={{ uri: item.uri }}
                        contentFit="cover"
                        cachePolicy="memory-disk"
                        transition={0}
                        recyclingKey={item.id}
                        style={StyleSheet.absoluteFill}
                      />
                      {isSelected && <View style={styles.tileScrim} />}
                      <View
                        style={[
                          styles.badge,
                          isSelected
                            ? { backgroundColor: palette.accent, borderColor: '#ffffff' }
                            : styles.badgeIdle,
                        ]}
                      >
                        {isSelected ? (
                          <Text style={[styles.badgeText, font('700')]}>1</Text>
                        ) : null}
                      </View>
                    </Pressable>
                  );
                }}
              />
            )}
          </SkeletonCrossfade>
          </View>
        ) : (
          /* Figma `395:779` 裁剪头像预览 */
          <View style={styles.cropStage}>
            <View
              {...cropPanResponder.panHandlers}
              style={[
                styles.cropFrame,
                {
                  width: cropDiameter,
                  height: cropDiameter,
                  borderRadius: cropDiameter / 2,
                },
              ]}
            >
              {cropUri ? (
                <Animated.View
                  style={[
                    StyleSheet.absoluteFill,
                    {
                      transform: [
                        { translateX: pan.x },
                        { translateY: pan.y },
                        { scale },
                      ],
                    },
                  ]}
                >
                  <Image
                    source={{ uri: cropUri }}
                    contentFit="cover"
                    cachePolicy="memory-disk"
                    transition={0}
                    style={StyleSheet.absoluteFill}
                  />
                </Animated.View>
              ) : null}
            </View>

            <Text style={[styles.cropHint, font('400')]}>
              拖动或缩放图片，调整头像显示范围。
            </Text>

            <View style={[styles.zoomControls, { paddingBottom: Math.max(insets.bottom + 20, 32) }]}>
              <Pressable
                onPress={() => {
                  haptic.selection();
                  setScale((s) => Math.max(1, Number((s - 0.15).toFixed(2))));
                }}
                style={({ pressed }) => [styles.zoomBtn, pressed && styles.pressed]}
              >
                <Ionicons name="remove" size={20} color="#ffffff" />
              </Pressable>
              <Text style={[styles.zoomText, font('500')]}>{Math.round(scale * 100)}%</Text>
              <Pressable
                onPress={() => {
                  haptic.selection();
                  setScale((s) => Math.min(2.2, Number((s + 0.15).toFixed(2))));
                }}
                style={({ pressed }) => [styles.zoomBtn, pressed && styles.pressed]}
              >
                <Ionicons name="add" size={20} color="#ffffff" />
              </Pressable>
            </View>
          </View>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  topSideBtn: { paddingVertical: 6, minWidth: 56 },
  topSideText: { fontSize: 16 },
  topTitle: { fontSize: 17 },
  topActionPill: {
    height: 34,
    paddingHorizontal: 16,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  topActionText: { fontSize: 14 },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 14,
    paddingHorizontal: 24,
  },
  emptyTitle: { fontSize: 15 },
  limitedBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 12,
  },
  limitedText: { flex: 1, fontSize: 13 },
  limitedBtn: { fontSize: 13 },
  fallbackPill: {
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
  tileScrim: {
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
  badgeIdle: {
    backgroundColor: 'rgba(0,0,0,0.28)',
    borderColor: 'rgba(255,255,255,0.85)',
  },
  badgeText: { color: '#ffffff', fontSize: 12 },
  pickFooter: {
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
  },
  systemLink: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 6,
    paddingHorizontal: 12,
  },
  systemLinkText: { fontSize: 14 },
  cropStage: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  cropFrame: {
    overflow: 'hidden',
    borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.85)',
    backgroundColor: '#1a1a1f',
  },
  cropHint: {
    marginTop: 24,
    color: 'rgba(255,255,255,0.72)',
    fontSize: 14,
    textAlign: 'center',
  },
  zoomControls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 20,
    marginTop: 28,
  },
  zoomBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(255,255,255,0.16)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  zoomText: {
    color: '#ffffff',
    fontSize: 14,
    minWidth: 48,
    textAlign: 'center',
    fontVariant: ['tabular-nums'],
  },
  pressed: Platform.OS === 'ios' ? { opacity: 0.72 } : {},
});
