import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Animated,
  KeyboardAvoidingView,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { File, Paths } from 'expo-file-system';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useQuery } from 'convex/react';
import { api } from '../../../convex/_generated/api';
import type { Id } from '../../../convex/_generated/dataModel';
import { registerColdStartUserHydrator } from '../../services/coldStartHydration';
import {
  cancelPendingNoteCreate,
  enqueueOutboxOp,
  onOutboxNoteSynced,
  useOutboxPrivateNoteOverlay,
} from '../../services/offlineOutbox';
import { useAppTheme } from '../../context/ThemeContext';
import { useAuth } from '../../hooks/useAuth';
import { haptic } from '../../constants/haptics';
import SettingsPage from '../../components/settings/SettingsPage';
import GlassSurface from '../../components/ui/GlassSurface';
import SemanticIcon from '../../components/ui/SemanticIcon';
import ChatMediaPickerSheet, { type PickedMediaAsset } from '../../components/chat/ChatMediaPickerSheet';
import { useSharedTypography } from '../../components/ui/sharedTypography';
import { profileColors, profileType } from '../../components/profile/profileDesign';

interface PrivateNote {
  id: string;
  cloudId?: Id<'privateNotes'>;
  title: string;
  body: string;
  updatedAt: number;
}

interface PrivatePhoto {
  id: string;
  uri: string;
  addedAt: number;
}

interface PrivateVaultData {
  notes: PrivateNote[];
  photos: PrivatePhoto[];
}

type CachedCloudNote = {
  _id: Id<'privateNotes'>;
  title: string;
  content: string;
  updatedAt: number;
};

interface PrivateSpaceMemoryEntry {
  vault: PrivateVaultData;
  cloudNotes: CachedCloudNote[];
  lastTab: 'notes' | 'photos';
}

const privateSpaceMemory = new Map<string, PrivateSpaceMemoryEntry>();

export function clearPrivateSpaceMemoryForUser(uid: string | null | undefined): void {
  if (!uid) return;
  privateSpaceMemory.delete(uid);
}

registerColdStartUserHydrator('private_space', async (uid: string) => {
  if (privateSpaceMemory.has(uid)) return;
  try {
    const [rawVault, rawCloud, rawTab] = await Promise.all([
      AsyncStorage.getItem(`@sync_private_vault_v1_${uid}`).catch(() => null),
      AsyncStorage.getItem(`@sync_private_cloud_notes_v1_${uid}`).catch(() => null),
      AsyncStorage.getItem(`@sync_private_tab_v1_${uid}`).catch(() => null),
    ]);
    let vault: PrivateVaultData = { notes: [], photos: [] };
    if (rawVault) {
      try {
        const parsed = JSON.parse(rawVault) as Partial<PrivateVaultData>;
        vault = {
          notes: Array.isArray(parsed?.notes) ? parsed.notes : [],
          photos: Array.isArray(parsed?.photos) ? parsed.photos : [],
        };
      } catch {}
    }
    let cloudNotes: CachedCloudNote[] = [];
    if (rawCloud) {
      try {
        const parsed = JSON.parse(rawCloud);
        if (Array.isArray(parsed)) cloudNotes = parsed as CachedCloudNote[];
      } catch {}
    }
    const lastTab: 'notes' | 'photos' = rawTab === 'photos' ? 'photos' : 'notes';
    privateSpaceMemory.set(uid, { vault, cloudNotes, lastTab });
  } catch {}
});

function formatDate(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function copyIntoPrivateVault(uri: string, uid: string): string {
  try {
    const dest = new File(Paths.document, `vault_${uid}_${Date.now()}_${Math.floor(Math.random() * 1000)}.jpg`);
    new File(uri).copy(dest);
    return dest.uri;
  } catch {
    return uri;
  }
}

const SWIPE_ACTION_WIDTH = 96;

interface SwipeNoteBridge {
  isSwipedOpen: boolean;
  onSwipeOpen: (id: string | null) => void;
  id: string;
}

function updateSwipeNoteBridge(bridge: SwipeNoteBridge, next: SwipeNoteBridge) {
  bridge.isSwipedOpen = next.isSwipedOpen;
  bridge.onSwipeOpen = next.onSwipeOpen;
  bridge.id = next.id;
}

function SwipeablePrivateNoteRow({
  note,
  isFirst,
  isDark,
  isSwipedOpen,
  onSwipeOpen,
  onPress,
  onDelete,
}: {
  note: PrivateNote;
  isFirst: boolean;
  isDark: boolean;
  isSwipedOpen: boolean;
  onSwipeOpen: (id: string | null) => void;
  onPress: () => void;
  onDelete: () => void;
}) {
  const palette = isDark ? profileColors.dark : profileColors.light;
  const font = useSharedTypography();
  const [translateX] = useState(() => new Animated.Value(0));

  useEffect(() => {
    Animated.spring(translateX, {
      toValue: isSwipedOpen ? -SWIPE_ACTION_WIDTH : 0,
      useNativeDriver: true,
      damping: 20,
      stiffness: 240,
    }).start();
  }, [isSwipedOpen, translateX]);

  const [bridge] = useState<SwipeNoteBridge>(() => ({
    isSwipedOpen,
    onSwipeOpen,
    id: note.id,
  }));
  useEffect(() => {
    updateSwipeNoteBridge(bridge, {
      isSwipedOpen,
      onSwipeOpen,
      id: note.id,
    });
  });

  const [panResponder] = useState(() =>
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, gs) =>
        Math.abs(gs.dx) > 10 && Math.abs(gs.dx) > Math.abs(gs.dy) * 1.4,
      onPanResponderMove: (_, gs) => {
        const base = bridge.isSwipedOpen ? -SWIPE_ACTION_WIDTH : 0;
        const next = Math.max(-SWIPE_ACTION_WIDTH - 12, Math.min(0, base + gs.dx));
        translateX.setValue(next);
      },
      onPanResponderRelease: (_, gs) => {
        const base = bridge.isSwipedOpen ? -SWIPE_ACTION_WIDTH : 0;
        const endX = base + gs.dx;
        if (endX < -SWIPE_ACTION_WIDTH * 0.42 || gs.vx < -0.35) {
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
    }),
  );

  return (
    <View
      style={[
        styles.swipeRowWrap,
        !isFirst && {
          borderTopWidth: StyleSheet.hairlineWidth,
          borderTopColor: palette.separator,
        },
      ]}
    >
      <View style={styles.swipeActionSlot}>
        <Pressable
          onPress={() => {
            onSwipeOpen(null);
            onDelete();
          }}
          accessibilityRole="button"
          accessibilityLabel="删除笔记"
          style={({ pressed }) => [
            styles.swipeDeleteBtn,
            { backgroundColor: isDark ? '#FF453A' : '#FF3B30' },
            pressed && styles.pressed,
          ]}
        >
          <Text style={[styles.swipeDeleteText, font('500')]}>删除</Text>
        </Pressable>
      </View>

      <Animated.View
        {...panResponder.panHandlers}
        style={[
          styles.swipeForeground,
          { backgroundColor: palette.pageBg, transform: [{ translateX }] },
        ]}
      >
        <Pressable
          onPress={() => {
            if (isSwipedOpen) {
              onSwipeOpen(null);
              return;
            }
            onPress();
          }}
          onLongPress={onDelete}
          delayLongPress={320}
          style={({ pressed }) => [styles.noteRowInner, pressed && styles.pressed]}
        >
          <View style={styles.noteHeader}>
            <Text
              numberOfLines={1}
              style={[profileType.rowTitle, font('500'), styles.noteTitle, { color: palette.primaryText }]}
            >
              {note.title}
            </Text>
            <Text style={[profileType.caption, font('400'), { color: palette.mutedText }]}>
              {formatDate(note.updatedAt)}
            </Text>
          </View>
          {note.body ? (
            <Text
              numberOfLines={2}
              style={[profileType.caption, font('400'), styles.notePreview, { color: palette.secondaryText }]}
            >
              {note.body}
            </Text>
          ) : null}
        </Pressable>
      </Animated.View>
    </View>
  );
}

/**
 * 私密空间（对齐 Figma `09 · 私密空间`：开放画布无卡片、左滑 r12 红块删除、编辑页无删除键）。
 */
export default function PrivateSpaceScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? profileColors.dark : profileColors.light;
  const font = useSharedTypography();
  const insets = useSafeAreaInsets();
  const { user, isConvexAuthenticated } = useAuth()!;

  const uid = user?.id || 'guest';
  const storageKey = `@sync_private_vault_v1_${uid}`;
  const cloudCacheKey = `@sync_private_cloud_notes_v1_${uid}`;
  const initialMem = privateSpaceMemory.get(uid);
  const [tab, setTab] = useState<'notes' | 'photos'>(() => initialMem?.lastTab ?? 'notes');
  const [vaultState, setVaultState] = useState<{ owner: string; data: PrivateVaultData }>(() => ({
    owner: uid,
    data: initialMem?.vault ?? { notes: [], photos: [] },
  }));
  const vault = useMemo<PrivateVaultData>(
    () => (vaultState.owner === uid ? vaultState.data : { notes: [], photos: [] }),
    [vaultState, uid],
  );
  const setVault = useCallback(
    (updater: PrivateVaultData | ((prev: PrivateVaultData) => PrivateVaultData)) => {
      setVaultState((prev) => {
        const base = prev.owner === uid ? prev.data : { notes: [], photos: [] };
        const next = typeof updater === 'function' ? updater(base) : updater;
        const prevMem = privateSpaceMemory.get(uid);
        privateSpaceMemory.set(uid, {
          vault: next,
          cloudNotes: prevMem?.cloudNotes ?? [],
          lastTab: prevMem?.lastTab ?? 'notes',
        });
        return { owner: uid, data: next };
      });
    },
    [uid],
  );

  const [cachedCloudState, setCachedCloudState] = useState<{ owner: string; notes: CachedCloudNote[] }>(() => ({
    owner: uid,
    notes: initialMem?.cloudNotes ?? [],
  }));
  const [hydratedOwner, setHydratedOwner] = useState<string | null>(() => (initialMem ? uid : null));
  const cachedCloudNotes = useMemo(
    () => (cachedCloudState.owner === uid ? cachedCloudState.notes : []),
    [cachedCloudState, uid],
  );
  const [swipedNoteId, setSwipedNoteId] = useState<string | null>(null);

  const cloudNotes = useQuery(
    api.social.listPrivateNotes,
    user && isConvexAuthenticated ? {} : 'skip',
  );

  const [editingNote, setEditingNote] = useState<PrivateNote | null>(null);
  const [noteModalOpen, setNoteModalOpen] = useState(false);
  const [noteTitle, setNoteTitle] = useState('');
  const [noteBody, setNoteBody] = useState('');
  const [previewPhoto, setPreviewPhoto] = useState<PrivatePhoto | null>(null);
  const [photoPickerOpen, setPhotoPickerOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setSwipedNoteId(null);
      setEditingNote(null);
      setNoteModalOpen(false);
      setPreviewPhoto(null);
      setPhotoPickerOpen(false);
    });
    Promise.all([
      AsyncStorage.getItem(storageKey).catch(() => null),
      AsyncStorage.getItem(cloudCacheKey).catch(() => null),
    ])
      .then(([raw, rawCloud]) => {
        if (cancelled) return;
        let nextVault: PrivateVaultData = { notes: [], photos: [] };
        if (raw) {
          try {
            const parsed = JSON.parse(raw) as Partial<PrivateVaultData>;
            nextVault = {
              notes: Array.isArray(parsed.notes) ? parsed.notes : [],
              photos: Array.isArray(parsed.photos) ? parsed.photos : [],
            };
          } catch {}
        }
        let nextCloud: CachedCloudNote[] = [];
        if (rawCloud) {
          try {
            const parsed = JSON.parse(rawCloud) as CachedCloudNote[];
            if (Array.isArray(parsed)) nextCloud = parsed;
          } catch {}
        }
        const prevMem = privateSpaceMemory.get(uid);
        privateSpaceMemory.set(uid, {
          vault: nextVault,
          cloudNotes: nextCloud,
          lastTab: prevMem?.lastTab ?? 'notes',
        });
        setVaultState({ owner: uid, data: nextVault });
        setCachedCloudState({ owner: uid, notes: nextCloud });
        setHydratedOwner(uid);
      })
      .catch(() => {
        if (!cancelled) {
          setVaultState({ owner: uid, data: { notes: [], photos: [] } });
          setCachedCloudState({ owner: uid, notes: [] });
          setHydratedOwner(uid);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [uid, storageKey, cloudCacheKey]);

  useEffect(() => {
    if (!cloudNotes || !user?.id) return;
    const slim: CachedCloudNote[] = cloudNotes.map((cn) => ({
      _id: cn._id,
      title: cn.title,
      content: cn.content,
      updatedAt: cn.updatedAt,
    }));
    const prevMem = privateSpaceMemory.get(uid);
    privateSpaceMemory.set(uid, {
      vault: prevMem?.vault ?? { notes: [], photos: [] },
      cloudNotes: slim,
      lastTab: prevMem?.lastTab ?? 'notes',
    });
    AsyncStorage.setItem(cloudCacheKey, JSON.stringify(slim)).catch(() => {});
  }, [cloudNotes, user?.id, uid, cloudCacheKey]);

  const noteOverlay = useOutboxPrivateNoteOverlay(user?.id);

  // 离线新建笔记自动上云成功后，移除对应的本地临时占位条
  useEffect(() => {
    return onOutboxNoteSynced((localId) => {
      setVault((prev) => {
        const nextNotes = prev.notes.filter((n) => n.id !== localId);
        if (nextNotes.length === prev.notes.length) return prev;
        const next = { ...prev, notes: nextNotes };
        AsyncStorage.setItem(storageKey, JSON.stringify(next)).catch(() => {});
        return next;
      });
    });
  }, [storageKey, setVault]);

  // 纯派生合并 Convex 云端笔记（含离线冷启动本地快照）+ 离线队列增改删覆盖层 + 本机未同步笔记
  const visibleNotes = useMemo<PrivateNote[]>(() => {
    const upsertByNoteId = new Map<string, (typeof noteOverlay.upserts)[number]>();
    const pendingCreates: PrivateNote[] = [];
    for (const u of noteOverlay.upserts) {
      if (u.noteId) {
        upsertByNoteId.set(u.noteId, u);
      } else {
        pendingCreates.push({
          id: u.localId,
          title: u.title || '无标题笔记',
          body: u.content,
          updatedAt: u.updatedAt,
        });
      }
    }

    const baseCloud = cloudNotes ?? cachedCloudNotes;
    const cloudMapped: PrivateNote[] = baseCloud
      .filter((cn) => !noteOverlay.deletedIds.has(String(cn._id)))
      .map((cn) => {
        const pendingEdit = upsertByNoteId.get(String(cn._id));
        return {
          id: cn._id,
          cloudId: cn._id,
          title: (pendingEdit ? pendingEdit.title : cn.title) || '无标题笔记',
          body: pendingEdit ? pendingEdit.content : cn.content,
          updatedAt: pendingEdit ? pendingEdit.updatedAt : cn.updatedAt,
        };
      });

    const knownIds = new Set([...cloudMapped.map((n) => n.id), ...pendingCreates.map((n) => n.id)]);
    const unsyncedLocal = vault.notes.filter(
      (n) => !n.cloudId && !knownIds.has(n.id) && !noteOverlay.deletedIds.has(n.id),
    );
    return [...cloudMapped, ...pendingCreates, ...unsyncedLocal].sort((a, b) => b.updatedAt - a.updatedAt);
  }, [cloudNotes, cachedCloudNotes, vault.notes, noteOverlay]);

  const commitVault = useCallback(
    (updater: (prev: PrivateVaultData) => PrivateVaultData) => {
      setVault((prev) => {
        const next = updater(prev);
        AsyncStorage.setItem(storageKey, JSON.stringify(next)).catch(() => {});
        return next;
      });
    },
    [storageKey, setVault],
  );

  const openNewNote = () => {
    haptic.light();
    setEditingNote(null);
    setNoteTitle('');
    setNoteBody('');
    setNoteModalOpen(true);
  };

  const openEditNote = (note: PrivateNote) => {
    haptic.light();
    setEditingNote(note);
    setNoteTitle(note.title);
    setNoteBody(note.body);
    setNoteModalOpen(true);
  };

  const handleSaveNote = () => {
    const t = noteTitle.trim() || '无标题笔记';
    const b = noteBody.trim();
    if (!noteTitle.trim() && !b) {
      Alert.alert('请输入内容', '笔记标题和正文不能同时为空。');
      return;
    }
    const localTempId = editingNote ? editingNote.id : `pn_${Date.now()}`;
    const existingCloudId = editingNote?.cloudId;
    if (editingNote && !existingCloudId) {
      commitVault((prev) => ({
        ...prev,
        notes: prev.notes.map((n) =>
          n.id === editingNote.id ? { ...n, title: t, body: b, updatedAt: Date.now() } : n,
        ),
      }));
    } else if (!editingNote && !user?.id) {
      const nextNote: PrivateNote = {
        id: localTempId,
        title: t,
        body: b,
        updatedAt: Date.now(),
      };
      commitVault((prev) => ({ ...prev, notes: [nextNote, ...prev.notes] }));
    }
    setNoteModalOpen(false);
    haptic.success();

    if (user?.id) {
      enqueueOutboxOp(user.id, {
        kind: 'social.upsertPrivateNote',
        payload: {
          localId: localTempId,
          ...(existingCloudId ? { noteId: String(existingCloudId) } : {}),
          title: t,
          content: b,
        },
      });
    }
  };

  const handleDeleteNote = (noteId: string) => {
    const target = visibleNotes.find((n) => n.id === noteId);
    haptic.warning();
    Alert.alert('删除私密笔记', '删除后无法恢复，确定删除吗？', [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: () => {
          commitVault((prev) => ({ ...prev, notes: prev.notes.filter((n) => n.id !== noteId) }));
          setNoteModalOpen(false);
          if (user?.id) {
            if (target?.cloudId) {
              enqueueOutboxOp(user.id, {
                kind: 'social.deletePrivateNote',
                payload: { noteId: String(target.cloudId) },
              });
            } else {
              cancelPendingNoteCreate(user.id, noteId);
            }
          }
          haptic.success();
        },
      },
    ]);
  };

  const handleImportPhotos = () => {
    setPhotoPickerOpen(true);
  };

  const handlePrivateAssetsPicked = (assets: PickedMediaAsset[]) => {
    if (!assets.length) return;
    const uid = user?.id || 'guest';
    const now = Date.now();
    const added: PrivatePhoto[] = assets.map((a, idx) => ({
      id: `pp_${now}_${idx}`,
      uri: copyIntoPrivateVault(a.uri, uid),
      addedAt: now,
    }));
    commitVault((prev) => ({ ...prev, photos: [...added, ...prev.photos] }));
    haptic.success();
  };

  const handleDeletePhoto = (photo: PrivatePhoto) => {
    haptic.warning();
    Alert.alert('移除私密照片', '确定从私密相册中删除这张照片吗？', [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: () => {
          try {
            new File(photo.uri).delete();
          } catch {}
          commitVault((prev) => ({
            ...prev,
            photos: prev.photos.filter((p) => p.id !== photo.id),
          }));
          setPreviewPhoto(null);
          haptic.success();
        },
      },
    ]);
  };

  return (
    <SettingsPage
      title="私密空间"
      subtitle="仅保存在本机，不会同步或分享给任何好友"
      pageBgOverride={palette.pageBg}
      rightSlot={
        <Pressable
          onPress={tab === 'notes' ? openNewNote : handleImportPhotos}
          accessibilityRole="button"
          accessibilityLabel={tab === 'notes' ? '新建私密笔记' : '导入私密照片'}
          style={({ pressed }) => [pressed && styles.pressed]}
        >
          <GlassSurface dark={isDark} radius={22} style={styles.topActionPill}>
            <Text style={[styles.topActionText, font('600'), { color: palette.accent }]}>
              {tab === 'notes' ? '新建' : '导入'}
            </Text>
          </GlassSurface>
        </Pressable>
      }
    >
      {/* 分段切换：私密笔记 / 私密相册 */}
      <View style={[styles.segmentBar, { backgroundColor: palette.cardBg }]}>
        {(
          [
            { key: 'notes', label: `私密笔记 (${visibleNotes.length})` },
            { key: 'photos', label: `私密相册 (${vault.photos.length})` },
          ] as const
        ).map((item) => {
          const active = tab === item.key;
          return (
            <Pressable
              key={item.key}
              onPress={() => {
                haptic.selection();
                setTab(item.key);
                const prevMem = privateSpaceMemory.get(uid);
                privateSpaceMemory.set(uid, {
                  vault: prevMem?.vault ?? vault,
                  cloudNotes: prevMem?.cloudNotes ?? cachedCloudNotes,
                  lastTab: item.key,
                });
              }}
              style={[
                styles.segmentItem,
                active && { backgroundColor: palette.accentSoft },
              ]}
            >
              <Text
                style={[
                  styles.segmentText,
                  font(active ? '600' : '400'),
                  { color: active ? palette.accent : palette.secondaryText },
                ]}
              >
                {item.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {tab === 'notes' ? (
        visibleNotes.length === 0 ? (
          hydratedOwner !== uid && cloudNotes === undefined ? null : (
          <View style={styles.emptyOpenWrap}>
            <SemanticIcon name="lock" size={38} color={palette.mutedText} />
            <Text style={[profileType.tileTitle, font('500'), styles.title, { color: palette.primaryText }]}>
              还没有私密笔记
            </Text>
            <Text style={[profileType.caption, font('400'), styles.desc, { color: palette.secondaryText }]}>
              写在这里的内容仅保存在当前设备，不会上传云端
            </Text>
            <Pressable
              onPress={openNewNote}
              style={({ pressed }) => [
                styles.emptyBtn,
                { backgroundColor: palette.accent },
                pressed && styles.pressed,
              ]}
            >
              <Text style={[styles.emptyBtnText, font('500')]}>写第一条笔记</Text>
            </Pressable>
          </View>
          )
        ) : (
          <View style={styles.noteListOpen}>
            {visibleNotes.map((note, index) => (
              <SwipeablePrivateNoteRow
                key={note.id}
                note={note}
                isFirst={index === 0}
                isDark={isDark}
                isSwipedOpen={swipedNoteId === note.id}
                onSwipeOpen={setSwipedNoteId}
                onPress={() => openEditNote(note)}
                onDelete={() => handleDeleteNote(note.id)}
              />
            ))}
          </View>
        )
      ) : vault.photos.length === 0 ? (
        hydratedOwner !== uid ? null : (
        <View style={styles.emptyOpenWrap}>
          <SemanticIcon name="photo" size={38} color={palette.mutedText} />
          <Text style={[profileType.tileTitle, font('500'), styles.title, { color: palette.primaryText }]}>
            暂无私密照片
          </Text>
          <Text style={[profileType.caption, font('400'), styles.desc, { color: palette.secondaryText }]}>
            从相册导入的照片仅存于本机应用沙盒，不上传任何服务器
          </Text>
          <Pressable
            onPress={handleImportPhotos}
            style={({ pressed }) => [
              styles.emptyBtn,
              { backgroundColor: palette.accent },
              pressed && styles.pressed,
            ]}
          >
            <Text style={[styles.emptyBtnText, font('500')]}>导入照片</Text>
          </Pressable>
        </View>
        )
      ) : (
        <View style={styles.photoGrid}>
          {vault.photos.map((photo) => (
            <Pressable
              key={photo.id}
              onPress={() => {
                haptic.light();
                setPreviewPhoto(photo);
              }}
              style={[
                styles.photoCell,
                { backgroundColor: isDark ? '#1c1c20' : '#E5E5EA' },
              ]}
            >
              <Image
                source={{ uri: photo.uri }}
                contentFit="cover"
                cachePolicy="memory-disk"
                transition={0}
                recyclingKey={photo.id}
                style={StyleSheet.absoluteFill}
              />
            </Pressable>
          ))}
        </View>
      )}

      {/* 新建/编辑笔记 Modal */}
      <Modal
        visible={noteModalOpen}
        transparent={false}
        animationType="slide"
        statusBarTranslucent
        navigationBarTranslucent
        supportedOrientations={['portrait', 'landscape', 'landscape-left', 'landscape-right']}
        onRequestClose={() => setNoteModalOpen(false)}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={[styles.editorRoot, { backgroundColor: palette.pageBg }]}
        >
          <View
            style={[
              styles.editorBar,
              {
                paddingTop: Math.max(insets.top + 8, 16),
                paddingLeft: Math.max(16, insets.left + 12),
                paddingRight: Math.max(16, insets.right + 12),
                maxWidth: 720,
                width: '100%',
                alignSelf: 'center',
              },
            ]}
          >
            <Pressable
              onPress={() => setNoteModalOpen(false)}
              accessibilityRole="button"
              accessibilityLabel="关闭"
              style={({ pressed }) => [pressed && styles.pressed]}
            >
              <GlassSurface dark={isDark} radius={22} style={styles.editorCloseGlass}>
                <SemanticIcon name="close" size={18} color={palette.primaryText} />
              </GlassSurface>
            </Pressable>
            <Pressable
              onPress={() => {
                void handleSaveNote();
              }}
              accessibilityRole="button"
              accessibilityLabel="保存笔记"
              style={({ pressed }) => [pressed && styles.pressed]}
            >
              <GlassSurface dark={isDark} radius={22} style={styles.editorSaveGlass}>
                <Text style={[styles.editorSaveText, font('600'), { color: palette.accent }]}>
                  保存
                </Text>
              </GlassSurface>
            </Pressable>
          </View>
          <ScrollView
            contentContainerStyle={[
              styles.editorBody,
              {
                paddingLeft: Math.max(20, insets.left + 16),
                paddingRight: Math.max(20, insets.right + 16),
                paddingBottom: Math.max(insets.bottom + 40, 60),
                maxWidth: 720,
                width: '100%',
                alignSelf: 'center',
              },
            ]}
            keyboardShouldPersistTaps="handled"
          >
            <TextInput
              style={[styles.titleInput, font('700'), { color: palette.primaryText }]}
              placeholder="标题"
              placeholderTextColor={palette.mutedText}
              value={noteTitle}
              onChangeText={setNoteTitle}
              maxLength={60}
            />
            <TextInput
              style={[styles.bodyInput, font('400'), { color: palette.primaryText }]}
              placeholder="写下你的私密笔记..."
              placeholderTextColor={palette.mutedText}
              multiline
              textAlignVertical="top"
              value={noteBody}
              onChangeText={setNoteBody}
            />
          </ScrollView>
        </KeyboardAvoidingView>
      </Modal>

      {/* 私密照片全屏预览 Modal */}
      <Modal
        visible={previewPhoto !== null}
        transparent={false}
        animationType="fade"
        statusBarTranslucent
        navigationBarTranslucent
        supportedOrientations={['portrait', 'landscape', 'landscape-left', 'landscape-right']}
        onRequestClose={() => setPreviewPhoto(null)}
      >
        <View style={styles.previewRoot}>
          {previewPhoto ? (
            <Image
              source={{ uri: previewPhoto.uri }}
              contentFit="contain"
              cachePolicy="memory-disk"
              transition={0}
              style={StyleSheet.absoluteFill}
            />
          ) : null}
          <View style={[styles.previewBar, { paddingTop: Math.max(insets.top + 10, 20) }]}>
            <Pressable onPress={() => setPreviewPhoto(null)} style={styles.previewCircle}>
              <Ionicons name="close" size={22} color="#ffffff" />
            </Pressable>
            {previewPhoto ? (
              <Pressable
                onPress={() => handleDeletePhoto(previewPhoto)}
                style={styles.previewCircle}
              >
                <Ionicons name="trash-outline" size={20} color="#ff453a" />
              </Pressable>
            ) : null}
          </View>
        </View>
      </Modal>
      {/* 自制相册选择器：导入私密照片 */}
      <ChatMediaPickerSheet
        visible={photoPickerOpen}
        onClose={() => setPhotoPickerOpen(false)}
        mediaTypes="photo"
        maxSelection={9}
        title="导入私密照片"
        confirmLabel="导入"
        onSendAssets={handlePrivateAssetsPicked}
      />
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  topActionPill: {
    height: 40,
    paddingHorizontal: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  topActionText: { fontSize: 15 },
  segmentBar: {
    flexDirection: 'row',
    borderRadius: 16,
    padding: 4,
    marginBottom: 16,
    gap: 4,
  },
  segmentItem: {
    flex: 1,
    height: 38,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentText: { fontSize: 14 },
  emptyOpenWrap: {
    alignItems: 'center',
    paddingVertical: 68,
    paddingHorizontal: 24,
  },
  title: { marginTop: 14, marginBottom: 8 },
  desc: { textAlign: 'center', lineHeight: 20, marginBottom: 24 },
  emptyBtn: {
    height: 48,
    paddingHorizontal: 28,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyBtnText: { color: '#ffffff', fontSize: 16 },
  noteListOpen: {},
  swipeRowWrap: {
    position: 'relative',
    overflow: 'hidden',
    justifyContent: 'center',
  },
  swipeActionSlot: {
    position: 'absolute',
    right: 0,
    top: 4,
    bottom: 4,
    width: 92,
    justifyContent: 'center',
  },
  swipeDeleteBtn: {
    flex: 1,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  swipeDeleteText: {
    color: '#FFFFFF',
    fontSize: 14,
  },
  swipeForeground: {
    width: '100%',
  },
  noteRowInner: {
    paddingVertical: 14,
    gap: 6,
  },
  noteCard: {
    borderRadius: 18,
    padding: 16,
    gap: 8,
  },
  noteHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  noteTitle: { flex: 1 },
  notePreview: { lineHeight: 20 },
  photoGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  photoCell: {
    width: '31.5%',
    aspectRatio: 1,
    borderRadius: 12,
    overflow: 'hidden',
    backgroundColor: '#1c1c20',
  },
  editorRoot: { flex: 1 },
  editorBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingBottom: 12,
  },
  editorCloseGlass: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  editorSaveGlass: {
    height: 44,
    minWidth: 76,
    paddingHorizontal: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  editorSaveText: { fontSize: 15 },
  editorBody: { padding: 20, gap: 14 },
  titleInput: { fontSize: 22, lineHeight: 28 },
  bodyInput: { minHeight: 240, fontSize: 16, lineHeight: 24 },
  deleteNoteBtn: {
    marginTop: 24,
    height: 48,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  deleteNoteText: { fontSize: 15 },
  previewRoot: {
    flex: 1,
    backgroundColor: '#000000',
  },
  previewBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
  },
  previewCircle: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: 'rgba(255,255,255,0.16)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: Platform.OS === 'ios' ? { opacity: 0.72 } : {},
});
