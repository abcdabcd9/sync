import React, { useEffect, useState } from 'react';
import {
  Platform,
  ActivityIndicator,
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
import { Ionicons } from '@expo/vector-icons';
import * as MediaLibrary from 'expo-media-library/legacy';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAppTheme } from '../../context/ThemeContext';
import { haptic } from '../../constants/haptics';
import GlassSurface from '../ui/GlassSurface';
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
  const { width } = useWindowDimensions();

  const [step, setStep] = useState<'pick' | 'crop'>('pick');
  const [loading, setLoading] = useState(false);
  const [permissionDenied, setPermissionDenied] = useState(false);
  const [assets, setAssets] = useState<MediaLibrary.Asset[]>([]);
  const [selectedAsset, setSelectedAsset] = useState<MediaLibrary.Asset | null>(null);
  const [cropUri, setCropUri] = useState<string | null>(null);
  const [scale, setScale] = useState(1);

  const [pan] = useState(() => new Animated.ValueXY({ x: 0, y: 0 }));
  const [panBridge] = useState<CropPanBridge>(() => ({ x: 0, y: 0 }));
  const [cropPanResponder] = useState(() => createCropPanResponder(panBridge, pan));

  const columns = width >= 768 ? 5 : 4;
  const tileGap = 3;
  const tileSize = Math.floor((width - tileGap * (columns - 1)) / columns);
  const cropDiameter = Math.min(width - 56, 300);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    const initTimer = setTimeout(() => {
      setStep('pick');
      setSelectedAsset(null);
      setCropUri(null);
      setScale(1);
      setPermissionDenied(false);
      setLoading(true);
      resetCropPanBridge(panBridge);
      pan.setValue({ x: 0, y: 0 });
    }, 0);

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
          first: 60,
          mediaType: [MediaLibrary.MediaType.photo],
          sortBy: [[MediaLibrary.SortBy.creationTime, false]],
        });
        if (!cancelled) {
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
      clearTimeout(initTimer);
    };
  }, [visible, pan, panBridge]);

  const handleNextToCrop = async () => {
    if (!selectedAsset) return;
    haptic.light();
    let uri = selectedAsset.uri;
    try {
      const info = await MediaLibrary.getAssetInfoAsync(selectedAsset);
      if (info?.localUri) uri = info.localUri;
    } catch {}
    setCropUri(uri);
    setScale(1);
    resetCropPanBridge(panBridge);
    pan.setValue({ x: 0, y: 0 });
    setStep('crop');
  };

  if (!visible) return null;

  return (
    <Modal visible transparent={false} animationType="slide" onRequestClose={onClose}>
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
              disabled={!cropUri}
              onPress={() => {
                if (!cropUri) return;
                haptic.success();
                onConfirmUri(cropUri);
              }}
              style={({ pressed }) => [
                styles.topActionPill,
                { backgroundColor: palette.accent },
                pressed && styles.pressed,
              ]}
            >
              <Text style={[styles.topActionText, font('600'), { color: '#ffffff' }]}>完成</Text>
            </Pressable>
          )}
        </View>

        {step === 'pick' ? (
          loading ? (
            <View style={styles.center}>
              <ActivityIndicator color={palette.accent} />
            </View>
          ) : permissionDenied || assets.length === 0 ? (
            <View style={styles.center}>
              <Ionicons name="images-outline" size={42} color={palette.mutedText} />
              <Text style={[styles.emptyTitle, font('500'), { color: palette.primaryText }]}>
                {permissionDenied ? '未获得相册照片列表权限' : '相册中暂无照片'}
              </Text>
              <Pressable
                onPress={() => {
                  onClose();
                  onFallbackSystemPicker();
                }}
                style={({ pressed }) => [pressed && styles.pressed]}
              >
                <GlassSurface dark={isDark} radius={22} style={styles.fallbackPill}>
                  <Text style={[styles.fallbackText, font('600'), { color: palette.accent }]}>
                    使用系统相册裁剪
                  </Text>
                </GlassSurface>
              </Pressable>
            </View>
          ) : (
            <>
              <FlatList
                data={assets}
                key={columns}
                numColumns={columns}
                keyExtractor={(item) => item.id}
                columnWrapperStyle={{ gap: tileGap }}
                contentContainerStyle={{ gap: tileGap, paddingBottom: 20 }}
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
              <View
                style={[
                  styles.pickFooter,
                  {
                    borderTopColor: palette.separator,
                    paddingBottom: Math.max(insets.bottom + 8, 16),
                  },
                ]}
              >
                <Pressable
                  onPress={() => {
                    haptic.light();
                    onClose();
                    onFallbackSystemPicker();
                  }}
                  style={({ pressed }) => [styles.systemLink, pressed && styles.pressed]}
                >
                  <Ionicons name="folder-open-outline" size={16} color={palette.accent} />
                  <Text style={[styles.systemLinkText, font('500'), { color: palette.accent }]}>
                    打开系统相册
                  </Text>
                </Pressable>
              </View>
            </>
          )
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
