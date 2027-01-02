import type { FavoriteItem } from '../../hooks/chat/useChatFavorites';
import type { LocalChatMessage } from '../../hooks/chat/useChatMessages';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Platform,
  Alert,
  Animated,
  Linking,
  Modal,
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { useAudioPlayer, setAudioModeAsync } from 'expo-audio';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAppTheme } from '../../context/ThemeContext';
import { useAuth } from '../../hooks/useAuth';
import { haptic } from '../../constants/haptics';
import { useChatFavorites } from '../../hooks/chat/useChatFavorites';
import { useAppSettings } from '../../hooks/useAppSettings';
import { formatAgoraPreview } from '../../services/agoraChat';
import type { MessageType } from '../../types/chat';
import { useSignedMediaUrl, getSignedUrl } from '../../hooks/chat/useSignedMediaUrl';
import { getMemoryLocalMedia, isLocalUri, normalizeFileUri, resolveLocalMedia } from '../../services/mediaCache';
import InteractiveMediaViewer from '../../components/InteractiveMediaViewer';
import ChatSubPageFrame from '../../components/chat/ChatSubPageFrame';
import { chatColors, chatType } from '../../components/chat/chatDesign';
import GlassSurface from '../../components/ui/GlassSurface';
import SemanticIcon from '../../components/ui/SemanticIcon';
import type { SemanticIconName } from '../../components/ui/semanticIcons';
import { useSharedTypography } from '../../components/ui/sharedTypography';

const TYPE_LABEL: Partial<Record<string, string>> = {
  text: '文字',
  image: '图片',
  video: '视频',
  audio: '语音',
};

const TYPE_ICON: Partial<Record<string, SemanticIconName>> = {
  text: 'messages',
  image: 'photo',
  video: 'videocam',
  audio: 'mic',
};

const SWIPE_ACTION_WIDTH = 92;

const formatTime = (ts: number) => {
  if (!ts) return '';
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

interface SwipeableFavRowProps {
  item: FavoriteItem;
  isFirst: boolean;
  dark: boolean;
  selectMode: boolean;
  selected: boolean;
  isSwipedOpen: boolean;
  isPlayingAudio: boolean;
  onSwipeOpen: (id: string | null) => void;
  onPress: () => void;
  onOpenChat?: () => void;
  onLongPress: () => void;
  onRemoveSingle: () => void;
  previewText: string;
}

function FavoriteThumbnail({ item, dark }: { item: FavoriteItem; dark: boolean }) {
  const palette = dark ? chatColors.dark : chatColors.light;
  const isMedia = item.type === 'image' || item.type === 'video';
  const mediaKey = item.msgId || item.id;
  const mediaKind = item.type === 'video' ? 'thumb' : 'image';
  const rawThumb = item.type === 'video' ? (item.thumbnailUrl || item.mediaUrl) : item.mediaUrl;
  const localMem = isMedia ? getMemoryLocalMedia(mediaKey, mediaKind) : null;
  const [diskLocalState, setDiskLocalState] = useState<{ key: string; uri: string | null }>({
    key: mediaKey,
    uri: localMem,
  });

  useEffect(() => {
    if (!isMedia || localMem) return undefined;
    let cancelled = false;
    resolveLocalMedia(mediaKey, mediaKind)
      .then((uri) => {
        if (!cancelled && uri) setDiskLocalState({ key: mediaKey, uri });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isMedia, localMem, mediaKey, mediaKind]);

  const resolvedLocal =
    localMem || (diskLocalState.key === mediaKey ? diskLocalState.uri : null);
  const { url: signedUrl } = useSignedMediaUrl(isMedia && !resolvedLocal ? rawThumb : null);
  const thumbUri =
    (resolvedLocal ? normalizeFileUri(resolvedLocal) : null) ||
    (isLocalUri(rawThumb) ? normalizeFileUri(rawThumb) : null) ||
    signedUrl ||
    (typeof rawThumb === 'string' && /^https?:\/\//i.test(rawThumb) ? rawThumb : null);

  const [thumbFailed, setThumbFailed] = useState(false);

  if (isMedia && thumbUri && !thumbFailed) {
    const isRemoteThumb = /^https?:\/\//i.test(thumbUri);
    return (
      <View style={[styles.iconBox, { overflow: 'hidden', backgroundColor: '#1a1a1a' }]}>
        <Image
          source={
            isRemoteThumb
              ? { uri: thumbUri, cacheKey: rawThumb || item.id }
              : { uri: thumbUri }
          }
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          cachePolicy="memory-disk"
          transition={0}
          recyclingKey={item.id}
          onError={() => setThumbFailed(true)}
        />
        {item.type === 'video' ? (
          <View style={styles.videoMiniPlay}>
            <Ionicons name="play" size={14} color="#FFFFFF" />
          </View>
        ) : null}
      </View>
    );
  }
  return (
    <View style={[styles.iconBox, { backgroundColor: palette.accentSoft }]}>
      <SemanticIcon
        name={TYPE_ICON[item.type] || 'messages'}
        size={18}
        color={palette.accent}
      />
    </View>
  );
}

interface SwipeBridge {
  selectMode: boolean;
  isSwipedOpen: boolean;
  onSwipeOpen: (id: string | null) => void;
  id: string;
}

function updateSwipeBridge(bridge: SwipeBridge, next: SwipeBridge) {
  bridge.selectMode = next.selectMode;
  bridge.isSwipedOpen = next.isSwipedOpen;
  bridge.onSwipeOpen = next.onSwipeOpen;
  bridge.id = next.id;
}

function createSwipePanResponder(bridge: SwipeBridge, translateX: Animated.Value) {
  return PanResponder.create({
    onMoveShouldSetPanResponder: (_, gs) =>
      !bridge.selectMode &&
      Math.abs(gs.dx) > 10 &&
      Math.abs(gs.dx) > Math.abs(gs.dy) * 1.4,
    onPanResponderMove: (_, gs) => {
      const base = bridge.isSwipedOpen ? -SWIPE_ACTION_WIDTH : 0;
      const next = Math.max(-SWIPE_ACTION_WIDTH - 12, Math.min(0, base + gs.dx));
      translateX.setValue(next);
    },
    onPanResponderRelease: (_, gs) => {
      const base = bridge.isSwipedOpen ? -SWIPE_ACTION_WIDTH : 0;
      const endX = base + gs.dx;
      if (endX < -SWIPE_ACTION_WIDTH * 0.45 || gs.vx < -0.35) {
        haptic.light();
        bridge.onSwipeOpen(bridge.id);
      } else {
        bridge.onSwipeOpen(null);
        Animated.spring(translateX, {
          toValue: 0,
          useNativeDriver: true,
          damping: 20,
          stiffness: 240,
        }).start();
      }
    },
    onPanResponderTerminate: () => {
      bridge.onSwipeOpen(null);
    },
  });
}

function SwipeableFavoriteRow({
  item,
  isFirst,
  dark,
  selectMode,
  selected,
  isSwipedOpen,
  isPlayingAudio,
  onSwipeOpen,
  onPress,
  onOpenChat,
  onLongPress,
  onRemoveSingle,
  previewText,
}: SwipeableFavRowProps) {
  const palette = dark ? chatColors.dark : chatColors.light;
  const font = useSharedTypography();
  const [translateX] = useState(() => new Animated.Value(0));

  useEffect(() => {
    Animated.spring(translateX, {
      toValue: !selectMode && isSwipedOpen ? -SWIPE_ACTION_WIDTH : 0,
      useNativeDriver: true,
      damping: 20,
      stiffness: 240,
    }).start();
  }, [isSwipedOpen, selectMode, translateX]);

  const [swipeBridge] = useState<SwipeBridge>(() => ({
    selectMode,
    isSwipedOpen,
    onSwipeOpen,
    id: item.id,
  }));
  useEffect(() => {
    updateSwipeBridge(swipeBridge, { selectMode, isSwipedOpen, onSwipeOpen, id: item.id });
  });

  const [panResponder] = useState(() => createSwipePanResponder(swipeBridge, translateX));

  return (
    <View
      style={[
        styles.swipeContainer,
        !isFirst && {
          borderTopWidth: StyleSheet.hairlineWidth,
          borderTopColor: palette.rowSeparator,
        },
      ]}
    >
      {/* 右侧左滑露出操作区（Figma 321:1875 收藏左滑操作） */}
      {!selectMode && (
        <View style={styles.swipeRightSlot}>
          <Pressable
            onPress={onRemoveSingle}
            accessibilityRole="button"
            accessibilityLabel="取消收藏"
            style={({ pressed }) => [
              styles.swipeDeleteBtn,
              { backgroundColor: palette.danger },
              pressed && styles.pressed,
            ]}
          >
            <Text style={[styles.swipeDeleteText, font('600')]}>取消收藏</Text>
          </Pressable>
        </View>
      )}

      <Animated.View
        {...panResponder.panHandlers}
        style={[
          styles.swipeForeground,
          { backgroundColor: palette.cardBg, transform: [{ translateX }] },
        ]}
      >
        <Pressable
          style={({ pressed }) => [
            styles.row,
            selected && { backgroundColor: palette.selectedBg },
            pressed && styles.pressed,
          ]}
          onPress={onPress}
          onLongPress={onLongPress}
          delayLongPress={250}
          accessibilityRole="button"
          accessibilityLabel={`收藏消息：${previewText}`}
          accessibilityHint={selectMode ? '点击选中或取消选中' : '点击回到原会话，左滑可取消收藏'}
        >
          {selectMode && (
            <View style={styles.checkWrap}>
              <Ionicons
                name={selected ? 'checkmark-circle' : 'ellipse-outline'}
                size={23}
                color={selected ? palette.accent : palette.mutedText}
              />
            </View>
          )}
          {item.type === 'audio' ? (
            <View style={[styles.iconBox, { backgroundColor: isPlayingAudio ? palette.accent : palette.accentSoft }]}>
              <Ionicons
                name={isPlayingAudio ? 'pause' : 'play'}
                size={18}
                color={isPlayingAudio ? '#FFFFFF' : palette.accent}
              />
            </View>
          ) : (
            <FavoriteThumbnail item={item} dark={dark} />
          )}
          <View style={styles.textCol}>
            <Text
              numberOfLines={2}
              style={[chatType.rowTitle, font('400'), { color: palette.primaryText }]}
            >
              {previewText}
            </Text>
            <View style={styles.metaRow}>
              <Text
                numberOfLines={1}
                style={[chatType.timestamp, font('400'), { color: palette.secondaryText }]}
              >
                {item.peerName || '未知会话'}
              </Text>
              <Text
                numberOfLines={1}
                style={[chatType.timestamp, font('400'), { color: palette.mutedText }]}
              >
                {formatTime(item.savedAt)}
              </Text>
            </View>
          </View>
          {!selectMode && onOpenChat && item.peerId ? (
            <Pressable
              onPress={(e) => {
                e.stopPropagation();
                onOpenChat();
              }}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="前往原会话"
              style={({ pressed }) => [styles.jumpBtn, pressed && styles.pressed]}
            >
              <Ionicons name="chatbubble-outline" size={16} color={palette.mutedText} />
            </Pressable>
          ) : null}
        </Pressable>
      </Animated.View>
    </View>
  );
}

/**
 * 消息收藏页（完整还原 Figma `308:1563` / `320:1739` / `320:1760` 收藏多选 /
 * `320:1781` 批量取消收藏与撤销 / `320:1802` 收藏为空 / `321:1875` 收藏左滑操作）。
 */
export default function ChatFavoritesScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? chatColors.dark : chatColors.light;
  const font = useSharedTypography();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { user } = useAuth()!;
  const favorites = useChatFavorites(user);

  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [swipedId, setSwipedId] = useState<string | null>(null);
  const [undoStack, setUndoStack] = useState<FavoriteItem[] | null>(null);
  const [previewMedia, setPreviewMedia] = useState<LocalChatMessage | null>(null);
  const [playingAudioId, setPlayingAudioId] = useState<string | null>(null);
  const audioPlayer = useAudioPlayer(null);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const playSeqRef = useRef(0);
  const prevFavOwnerRef = useRef(user?.id ?? null);

  useEffect(() => {
    const nextOwner = user?.id ?? null;
    if (prevFavOwnerRef.current === nextOwner) return;
    prevFavOwnerRef.current = nextOwner;
    playSeqRef.current += 1;
    if (undoTimerRef.current) {
      clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    try { audioPlayer.pause(); } catch {}
    queueMicrotask(() => {
      setSelectMode(false);
      setSelectedIds([]);
      setSwipedId(null);
      setUndoStack(null);
      setPreviewMedia(null);
      setPlayingAudioId(null);
    });
  }, [user?.id, audioPlayer]);

  useEffect(
    () => () => {
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
      try {
        audioPlayer.pause();
        audioPlayer.replace(null);
      } catch {}
    },
    [audioPlayer],
  );

  useEffect(() => {
    if (!playingAudioId) return undefined;
    const sub = audioPlayer.addListener('playbackStatusUpdate', (status) => {
      if (status.didJustFinish) {
        try { audioPlayer.pause(); } catch {}
        setPlayingAudioId(null);
        void setAudioModeAsync({
          allowsRecording: false,
          playsInSilentMode: true,
          shouldPlayInBackground: true,
          interruptionMode: 'mixWithOthers',
          shouldRouteThroughEarpiece: false,
        }).catch(() => {});
      }
    });
    return () => {
      try { sub.remove(); } catch {}
    };
  }, [audioPlayer, playingAudioId]);

  const triggerUndoBanner = useCallback((removed: FavoriteItem[]) => {
    if (!removed.length) return;
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    setUndoStack(removed);
    undoTimerRef.current = setTimeout(() => {
      setUndoStack(null);
      undoTimerRef.current = null;
    }, 5000);
  }, []);

  const handleUndoRemove = useCallback(() => {
    if (!undoStack?.length) return;
    if (undoTimerRef.current) {
      clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    favorites.restoreFavorites(undoStack);
    setUndoStack(null);
    haptic.success();
  }, [undoStack, favorites]);

  const { settings: appSettings } = useAppSettings();

  const handleOpenSource = useCallback(
    (item: FavoriteItem) => {
      if (!item?.peerId) return;
      haptic.light();
      router.push({
        pathname: '/chat_room',
        params: {
          targetId: item.peerId,
          targetName: item.peerName || '好友',
          ...(item.msgId ? { jumpMsgId: item.msgId } : {}),
        },
      });
    },
    [router],
  );

  const handleToggleFavAudio = useCallback(
    async (item: FavoriteItem) => {
      if (playingAudioId === item.id) {
        playSeqRef.current += 1;
        try { audioPlayer.pause(); } catch {}
        setPlayingAudioId(null);
        void setAudioModeAsync({
          allowsRecording: false,
          playsInSilentMode: true,
          shouldPlayInBackground: true,
          interruptionMode: 'mixWithOthers',
          shouldRouteThroughEarpiece: false,
        }).catch(() => {});
        return;
      }
      const seq = ++playSeqRef.current;
      haptic.light();
      const mediaKey = item.msgId || item.id;
      let uri = await resolveLocalMedia(mediaKey, 'audio').catch(() => null);
      if (seq !== playSeqRef.current) return;
      if (!uri && isLocalUri(item.mediaUrl)) uri = normalizeFileUri(item.mediaUrl);
      if (!uri && item.mediaUrl) {
        uri = /^https?:\/\//i.test(item.mediaUrl)
          ? item.mediaUrl
          : await getSignedUrl(item.mediaUrl).catch(() => null);
      }
      if (seq !== playSeqRef.current) return;
      if (!uri) {
        Alert.alert('无法播放', '语音文件不可用，请检查网络或回到原会话查看。');
        return;
      }
      try {
        await setAudioModeAsync({
          allowsRecording: false,
          playsInSilentMode: true,
          shouldPlayInBackground: true,
          interruptionMode: 'mixWithOthers',
          shouldRouteThroughEarpiece: Boolean(appSettings.earpieceMode),
        }).catch(() => {});
        if (seq !== playSeqRef.current) return;
        setPlayingAudioId(item.id);
        audioPlayer.replace(uri);
        await audioPlayer.seekTo(0).catch(() => {});
        if (seq !== playSeqRef.current) return;
        audioPlayer.play();
      } catch {
        if (seq === playSeqRef.current) setPlayingAudioId(null);
      }
    },
    [audioPlayer, playingAudioId, appSettings.earpieceMode],
  );

  const handlePreviewFavorite = useCallback(
    (item: FavoriteItem) => {
      if (item.type === 'image' || item.type === 'video') {
        haptic.light();
        setPreviewMedia({
          id: item.msgId || item.id,
          type: item.type,
          mediaUrl: item.mediaUrl,
          thumbnailUrl: item.thumbnailUrl,
          isMe: false,
          timestamp: item.savedAt,
        });
        return;
      }
      if (item.type === 'audio') {
        void handleToggleFavAudio(item);
        return;
      }
      const locMatch = (item.text || '')
        .trim()
        .match(/^\[位置\]\s*(.+?)\s*\((-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)\)$/);
      if (locMatch) {
        haptic.light();
        const q = encodeURIComponent(locMatch[1]!.trim());
        const url = Platform.select({
          ios: `http://maps.apple.com/?ll=${locMatch[2]},${locMatch[3]}&q=${q}`,
          default: `https://maps.google.com/?q=${locMatch[2]},${locMatch[3]}(${q})`,
        });
        if (url) Linking.openURL(url).catch(() => {});
        return;
      }
      handleOpenSource(item);
    },
    [handleOpenSource, handleToggleFavAudio],
  );

  const toggleSelectId = useCallback((id: string) => {
    haptic.selection();
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  }, []);

  const toggleSelectAll = useCallback(() => {
    haptic.selection();
    if (selectedIds.length === favorites.items.length) {
      setSelectedIds([]);
    } else {
      setSelectedIds(favorites.items.map((it) => it.id));
    }
  }, [selectedIds.length, favorites.items]);

  const handleBatchRemove = useCallback(() => {
    if (!selectedIds.length) return;
    haptic.medium();
    const removed = favorites.removeMany(selectedIds);
    setSelectedIds([]);
    setSelectMode(false);
    triggerUndoBanner(removed);
  }, [selectedIds, favorites, triggerUndoBanner]);

  const handleRemoveSingle = useCallback(
    (item: FavoriteItem) => {
      haptic.medium();
      setSwipedId(null);
      const removed = favorites.removeMany([item.id]);
      triggerUndoBanner(removed);
    },
    [favorites, triggerUndoBanner],
  );

  const handleClearAll = useCallback(() => {
    if (favorites.count === 0) return;
    haptic.warning();
    Alert.alert('清空收藏', '确定要清空全部收藏吗？此操作不可恢复。', [
      { text: '取消', style: 'cancel' },
      {
        text: '清空',
        style: 'destructive',
        onPress: () => {
          if (undoTimerRef.current) {
            clearTimeout(undoTimerRef.current);
            undoTimerRef.current = null;
          }
          setUndoStack(null);
          favorites.clearFavorites();
          setSelectMode(false);
          setSelectedIds([]);
          haptic.success();
        },
      },
    ]);
  }, [favorites]);

  const renderPreview = (item: FavoriteItem) => {
    if (item.type === 'text') {
      return formatAgoraPreview({
        id: item.id,
        type: 'text' as MessageType,
        text: item.text || '（空消息）',
        isMe: false,
        timestamp: item.savedAt,
      });
    }
    if (item.type === 'audio') return `语音 ${item.duration || 0}"`;
    return `[${TYPE_LABEL[item.type] || '消息'}]`;
  };

  const allSelected = favorites.count > 0 && selectedIds.length === favorites.count;

  return (
    <View style={styles.root}>
      <ChatSubPageFrame
        dark={isDark}
        title="消息收藏"
        rightSlot={
          favorites.count > 0 ? (
            <Pressable
              onPress={() => {
                haptic.light();
                setSwipedId(null);
                setSelectMode((prev) => {
                  if (prev) setSelectedIds([]);
                  return !prev;
                });
              }}
              accessibilityRole="button"
              accessibilityLabel={selectMode ? '完成管理' : '管理收藏'}
              style={({ pressed }) => [pressed && styles.pressed]}
            >
              <GlassSurface dark={isDark} radius={22} style={styles.managePill}>
                <Text style={[styles.managePillText, font('600'), { color: palette.accent }]}>
                  {selectMode ? '完成' : '管理'}
                </Text>
              </GlassSurface>
            </Pressable>
          ) : undefined
        }
      >
        {favorites.count > 0 && (
          <Text
            style={[
              chatType.rowSubtitle,
              font('400'),
              styles.countLabel,
              { color: palette.secondaryText },
            ]}
          >
            {selectMode ? `已选择 ${selectedIds.length} / ${favorites.count} 条` : `共 ${favorites.count} 条 · 左滑可取消收藏`}
          </Text>
        )}

        <View style={[styles.card, { backgroundColor: palette.cardBg }]}>
          {!favorites.loaded ? null : favorites.count === 0 ? (
            <View style={styles.empty}>
              <SemanticIcon name="starOutline" size={38} color={palette.mutedText} />
              <Text style={[chatType.rowTitle, font('500'), { color: palette.primaryText }]}>
                还没有收藏任何消息
              </Text>
              <Text
                style={[
                  chatType.rowSubtitle,
                  font('400'),
                  styles.emptyHint,
                  { color: palette.secondaryText },
                ]}
              >
                在聊天中长按消息，选择「收藏」即可保存到这里
              </Text>
            </View>
          ) : (
            favorites.items.map((item, index) => (
              <SwipeableFavoriteRow
                key={item.id}
                item={item}
                isFirst={index === 0}
                dark={isDark}
                selectMode={selectMode}
                selected={selectedIds.includes(item.id)}
                isSwipedOpen={swipedId === item.id}
                isPlayingAudio={playingAudioId === item.id}
                onSwipeOpen={setSwipedId}
                onPress={() => {
                  if (selectMode) {
                    toggleSelectId(item.id);
                    return;
                  }
                  if (swipedId) {
                    setSwipedId(null);
                    return;
                  }
                  handlePreviewFavorite(item);
                }}
                onOpenChat={() => handleOpenSource(item)}
                onLongPress={() => {
                  haptic.medium();
                  setSwipedId(null);
                  if (!selectMode) {
                    setSelectMode(true);
                    setSelectedIds([item.id]);
                  } else {
                    toggleSelectId(item.id);
                  }
                }}
                onRemoveSingle={() => handleRemoveSingle(item)}
                previewText={renderPreview(item)}
              />
            ))
          )}
        </View>

        {favorites.count > 0 && !selectMode && (
          <Pressable
            style={({ pressed }) => [
              styles.clearBtn,
              { backgroundColor: isDark ? 'rgba(255,69,58,0.16)' : 'rgba(255,59,48,0.1)' },
              pressed && styles.pressed,
            ]}
            onPress={handleClearAll}
            accessibilityRole="button"
            accessibilityLabel="清空收藏"
          >
            <Text style={[styles.clearText, font('500'), { color: palette.danger }]}>清空收藏</Text>
          </Pressable>
        )}
        {selectMode ? <View style={{ height: 96 }} /> : null}
      </ChatSubPageFrame>

      <Modal
        visible={previewMedia !== null}
        transparent
        statusBarTranslucent
        navigationBarTranslucent
        supportedOrientations={['portrait', 'landscape', 'landscape-left', 'landscape-right']}
        animationType="none"
        onRequestClose={() => setPreviewMedia(null)}
      >
        {previewMedia ? (
          <InteractiveMediaViewer
            mediaList={[previewMedia]}
            initialIndex={0}
            onClose={() => setPreviewMedia(null)}
          />
        ) : null}
      </Modal>

      {/* Figma `320:1760` 底部多选批量操作玻璃条（全选 / 取消收藏 (N)） */}
      {selectMode && (
        <View
          pointerEvents="box-none"
          style={[styles.bottomBarHost, { bottom: Math.max(insets.bottom + 14, 22) }]}
        >
          <GlassSurface dark={isDark} radius={26} style={styles.batchBar}>
            <Pressable
              onPress={toggleSelectAll}
              style={({ pressed }) => [styles.batchSideBtn, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityLabel={allSelected ? '取消全选' : '全选'}
            >
              <Text style={[styles.batchSideText, font('500'), { color: palette.primaryText }]}>
                {allSelected ? '取消全选' : '全选'}
              </Text>
            </Pressable>

            <Pressable
              disabled={selectedIds.length === 0}
              onPress={handleBatchRemove}
              style={({ pressed }) => [
                styles.batchDangerBtn,
                selectedIds.length === 0 && styles.batchDisabled,
                pressed && styles.pressed,
              ]}
              accessibilityRole="button"
              accessibilityLabel={`取消收藏（${selectedIds.length}）`}
            >
              <Text style={[styles.batchDangerText, font('600'), { color: palette.danger }]}>
                {selectedIds.length > 0 ? `取消收藏（${selectedIds.length}）` : '取消收藏'}
              </Text>
            </Pressable>
          </GlassSurface>
        </View>
      )}

      {/* Figma `320:1781` 底部「✓ 已取消收藏 | 撤销」胶囊反馈 */}
      {!selectMode && undoStack && undoStack.length > 0 && (
        <View
          pointerEvents="box-none"
          style={[styles.undoHost, { bottom: Math.max(insets.bottom + 20, 28) }]}
        >
          <GlassSurface dark={isDark} radius={24} style={styles.undoPill}>
            <View style={styles.undoLeft}>
              <Ionicons name="checkmark" size={16} color={palette.accent} />
              <Text style={[styles.undoText, font('500'), { color: palette.primaryText }]}>
                已取消收藏
              </Text>
            </View>
            <View style={[styles.undoSep, { backgroundColor: palette.divider }]} />
            <Pressable
              onPress={handleUndoRemove}
              accessibilityRole="button"
              accessibilityLabel="撤销取消收藏"
              style={({ pressed }) => [styles.undoBtn, pressed && styles.pressed]}
            >
              <Text style={[styles.undoActionText, font('600'), { color: palette.accent }]}>
                撤销
              </Text>
            </Pressable>
          </GlassSurface>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, position: 'relative' },
  managePill: {
    height: 44,
    paddingHorizontal: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  managePillText: { fontSize: 15 },
  countLabel: { marginTop: -8, marginBottom: 14 },
  card: {
    borderRadius: 18,
    overflow: 'hidden',
  },
  swipeContainer: {
    position: 'relative',
    overflow: 'hidden',
  },
  swipeRightSlot: {
    position: 'absolute',
    right: 0,
    top: 0,
    bottom: 0,
    width: SWIPE_ACTION_WIDTH,
    justifyContent: 'center',
    alignItems: 'stretch',
  },
  swipeDeleteBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8,
  },
  swipeDeleteText: {
    color: '#ffffff',
    fontSize: 14,
  },
  swipeForeground: {
    width: '100%',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
    minHeight: 68,
  },
  checkWrap: {
    width: 26,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconBox: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  videoMiniPlay: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: 'rgba(0,0,0,0.48)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  jumpBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  textCol: { flex: 1, minWidth: 0, gap: 5 },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  empty: {
    alignItems: 'center',
    paddingVertical: 48,
    paddingHorizontal: 24,
    gap: 10,
  },
  emptyHint: { textAlign: 'center', lineHeight: 19 },
  clearBtn: {
    marginTop: 20,
    marginBottom: 80,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  clearText: { fontSize: 16, lineHeight: 21 },
  bottomBarHost: {
    position: 'absolute',
    left: 20,
    right: 20,
    maxWidth: 720,
    alignSelf: 'center',
    zIndex: 30,
  },
  batchBar: {
    height: 54,
    paddingHorizontal: 20,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.14,
    shadowRadius: 18,
    elevation: 8,
  },
  batchSideBtn: { paddingVertical: 8, paddingHorizontal: 4 },
  batchSideText: { fontSize: 15 },
  batchDangerBtn: { paddingVertical: 8, paddingHorizontal: 4 },
  batchDangerText: { fontSize: 15 },
  batchDisabled: { opacity: 0.38 },
  undoHost: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
    zIndex: 30,
  },
  undoPill: {
    height: 46,
    paddingHorizontal: 18,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.16,
    shadowRadius: 18,
    elevation: 8,
  },
  undoLeft: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  undoText: { fontSize: 14 },
  undoSep: { width: 1, height: 16 },
  undoBtn: { paddingVertical: 4, paddingHorizontal: 2 },
  undoActionText: { fontSize: 14 },
  pressed: Platform.OS === 'ios' ? { opacity: 0.68 } : {},
});
