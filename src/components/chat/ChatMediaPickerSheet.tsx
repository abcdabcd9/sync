import React, { useEffect, useState } from 'react';
import {
  Platform,
  ActivityIndicator,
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
import { useSharedTypography } from '../ui/sharedTypography';
import { chatColors } from './chatDesign';

export interface PickedMediaAsset {
  uri: string;
  type: 'image' | 'video';
  width?: number;
  height?: number;
}

interface ChatMediaPickerSheetProps {
  visible: boolean;
  onClose: () => void;
  onSendAssets: (assets: PickedMediaAsset[]) => void;
  onFallbackSystemPicker: () => void;
}

function formatVideoDuration(sec: number): string {
  const safe = Math.max(0, Math.round(sec || 0));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * 聊天媒体选择抽屉与全屏网格（还原 Figma `294:849` 媒体选择 + `295:940` 媒体选择·全屏）。
 * 支持多选编号角标（1 / 2 / ...）、视频时长角标、半屏/全屏一键切换，并在无相册权限或受限环境提供系统相册直达兜底。
 */
export default function ChatMediaPickerSheet({
  visible,
  onClose,
  onSendAssets,
  onFallbackSystemPicker,
}: ChatMediaPickerSheetProps) {
  const { isDark } = useAppTheme();
  const palette = isDark ? chatColors.dark : chatColors.light;
  const font = useSharedTypography();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();

  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [assets, setAssets] = useState<MediaLibrary.Asset[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [permissionDenied, setPermissionDenied] = useState(false);
  const [resolving, setResolving] = useState(false);

  const columns = width >= 768 ? 5 : 4;
  const tileGap = 3;
  const tileSize = Math.floor((width - tileGap * (columns - 1)) / columns);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    const initTimer = setTimeout(() => {
      setExpanded(false);
      setSelectedIds([]);
      setPermissionDenied(false);
      setLoading(true);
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
          mediaType: [MediaLibrary.MediaType.photo, MediaLibrary.MediaType.video],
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
  }, [visible]);

  const toggleSelect = (id: string) => {
    haptic.selection();
    setSelectedIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 9) return prev;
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
        });
      }
      onClose();
      if (picked.length > 0) onSendAssets(picked);
    } finally {
      setResolving(false);
    }
  };

  if (!visible) return null;

  const sheetHeight = expanded ? height : Math.min(height * 0.62, 540);

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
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

          {/* 顶部标题栏：取消 | 照片与视频 | 全屏切换 + 发送 (N) */}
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
                照片与视频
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
                {resolving
                  ? '处理中'
                  : selectedIds.length > 0
                    ? `发送 (${selectedIds.length})`
                    : '发送'}
              </Text>
            </Pressable>
          </View>

          {loading ? (
            <View style={styles.center}>
              <ActivityIndicator color={palette.accent} />
            </View>
          ) : permissionDenied || assets.length === 0 ? (
            <View style={styles.center}>
              <Ionicons name="images-outline" size={40} color={palette.mutedText} />
              <Text style={[styles.emptyTitle, font('500'), { color: palette.primaryText }]}>
                {permissionDenied ? '未获得相册网格访问权限' : '相册暂无照片或视频'}
              </Text>
              <Pressable
                onPress={() => {
                  onClose();
                  onFallbackSystemPicker();
                }}
                style={({ pressed }) => [pressed && styles.pressed]}
              >
                <GlassSurface dark={isDark} radius={22} style={styles.fallbackBtn}>
                  <Text style={[styles.fallbackText, font('600'), { color: palette.accent }]}>
                    使用系统相册选择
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
                contentContainerStyle={{ gap: tileGap, paddingBottom: 16 }}
                showsVerticalScrollIndicator={false}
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
                          <Text style={[styles.badgeText, font('700')]}>{selIdx + 1}</Text>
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
              <View style={[styles.footerBar, { borderTopColor: palette.divider }]}>
                <Pressable
                  onPress={() => {
                    haptic.light();
                    onClose();
                    onFallbackSystemPicker();
                  }}
                  style={({ pressed }) => [styles.footerLink, pressed && styles.pressed]}
                >
                  <Ionicons name="folder-open-outline" size={16} color={palette.accent} />
                  <Text style={[styles.footerLinkText, font('500'), { color: palette.accent }]}>
                    打开系统相册
                  </Text>
                </Pressable>
              </View>
            </>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(0,0,0,0.34)',
  },
  dismissArea: { flex: 1 },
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
  footerBar: {
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 4,
    borderTopWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    justifyContent: 'center',
  },
  footerLink: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 6,
    paddingHorizontal: 12,
  },
  footerLinkText: { fontSize: 14 },
  pressed: Platform.OS === 'ios' ? { opacity: 0.7 } : {},
});
