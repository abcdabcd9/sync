import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Modal,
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

/**
 * 私密空间（完整实现：本机隔离的私密笔记与私密相册，绝不上传云端）。
 */
export default function PrivateSpaceScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? profileColors.dark : profileColors.light;
  const font = useSharedTypography();
  const insets = useSafeAreaInsets();
  const { user } = useAuth()!;

  const storageKey = `@sync_private_vault_v1_${user?.id || 'guest'}`;
  const [tab, setTab] = useState<'notes' | 'photos'>('notes');
  const [vault, setVault] = useState<PrivateVaultData>({ notes: [], photos: [] });

  const [editingNote, setEditingNote] = useState<PrivateNote | null>(null);
  const [noteModalOpen, setNoteModalOpen] = useState(false);
  const [noteTitle, setNoteTitle] = useState('');
  const [noteBody, setNoteBody] = useState('');
  const [previewPhoto, setPreviewPhoto] = useState<PrivatePhoto | null>(null);
  const [photoPickerOpen, setPhotoPickerOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    AsyncStorage.getItem(storageKey)
      .then((raw) => {
        if (cancelled || !raw) return;
        const parsed = JSON.parse(raw) as Partial<PrivateVaultData>;
        setVault({
          notes: Array.isArray(parsed.notes) ? parsed.notes : [],
          photos: Array.isArray(parsed.photos) ? parsed.photos : [],
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [storageKey]);

  const commitVault = useCallback(
    (updater: (prev: PrivateVaultData) => PrivateVaultData) => {
      setVault((prev) => {
        const next = updater(prev);
        AsyncStorage.setItem(storageKey, JSON.stringify(next)).catch(() => {});
        return next;
      });
    },
    [storageKey],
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
    if (editingNote) {
      commitVault((prev) => ({
        ...prev,
        notes: prev.notes.map((n) =>
          n.id === editingNote.id ? { ...n, title: t, body: b, updatedAt: Date.now() } : n,
        ),
      }));
    } else {
      const nextNote: PrivateNote = {
        id: `pn_${Date.now()}`,
        title: t,
        body: b,
        updatedAt: Date.now(),
      };
      commitVault((prev) => ({ ...prev, notes: [nextNote, ...prev.notes] }));
    }
    setNoteModalOpen(false);
    haptic.success();
  };

  const handleDeleteNote = (noteId: string) => {
    haptic.warning();
    Alert.alert('删除私密笔记', '删除后无法恢复，确定删除吗？', [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: () => {
          commitVault((prev) => ({ ...prev, notes: prev.notes.filter((n) => n.id !== noteId) }));
          setNoteModalOpen(false);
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
            { key: 'notes', label: `私密笔记 (${vault.notes.length})` },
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
        vault.notes.length === 0 ? (
          <View style={[styles.emptyCard, { backgroundColor: palette.cardBg }]}>
            <View style={[styles.iconBox, { backgroundColor: palette.accentSoft }]}>
              <SemanticIcon name="lock" size={26} color={palette.accent} />
            </View>
            <Text style={[profileType.tileTitle, font('600'), styles.title, { color: palette.primaryText }]}>
              暂无私密笔记
            </Text>
            <Text style={[profileType.caption, font('400'), styles.desc, { color: palette.secondaryText }]}>
              写下只属于你自己的想法与备忘，内容严格留在当前设备本地。
            </Text>
            <Pressable
              onPress={openNewNote}
              style={({ pressed }) => [
                styles.emptyBtn,
                { backgroundColor: palette.accent },
                pressed && styles.pressed,
              ]}
            >
              <Text style={[styles.emptyBtnText, font('600')]}>新建笔记</Text>
            </Pressable>
          </View>
        ) : (
          <View style={styles.noteList}>
            {vault.notes.map((note) => (
              <Pressable
                key={note.id}
                onPress={() => openEditNote(note)}
                style={({ pressed }) => [
                  styles.noteCard,
                  { backgroundColor: palette.cardBg },
                  pressed && styles.pressed,
                ]}
              >
                <View style={styles.noteHeader}>
                  <Text
                    numberOfLines={1}
                    style={[profileType.rowTitle, font('600'), styles.noteTitle, { color: palette.primaryText }]}
                  >
                    {note.title}
                  </Text>
                  <Text style={[profileType.caption, font('400'), { color: palette.mutedText }]}>
                    {formatDate(note.updatedAt)}
                  </Text>
                </View>
                {note.body ? (
                  <Text
                    numberOfLines={3}
                    style={[profileType.caption, font('400'), styles.notePreview, { color: palette.secondaryText }]}
                  >
                    {note.body}
                  </Text>
                ) : null}
              </Pressable>
            ))}
          </View>
        )
      ) : vault.photos.length === 0 ? (
        <View style={[styles.emptyCard, { backgroundColor: palette.cardBg }]}>
          <View style={[styles.iconBox, { backgroundColor: palette.accentSoft }]}>
            <SemanticIcon name="photo" size={26} color={palette.accent} />
          </View>
          <Text style={[profileType.tileTitle, font('600'), styles.title, { color: palette.primaryText }]}>
            暂无私密照片
          </Text>
          <Text style={[profileType.caption, font('400'), styles.desc, { color: palette.secondaryText }]}>
            从相册导入的照片仅存于本机应用沙盒，不上传任何服务器。
          </Text>
          <Pressable
            onPress={handleImportPhotos}
            style={({ pressed }) => [
              styles.emptyBtn,
              { backgroundColor: palette.accent },
              pressed && styles.pressed,
            ]}
          >
            <Text style={[styles.emptyBtnText, font('600')]}>导入照片</Text>
          </Pressable>
        </View>
      ) : (
        <View style={styles.photoGrid}>
          {vault.photos.map((photo) => (
            <Pressable
              key={photo.id}
              onPress={() => {
                haptic.light();
                setPreviewPhoto(photo);
              }}
              style={styles.photoCell}
            >
              <Image source={{ uri: photo.uri }} contentFit="cover" style={StyleSheet.absoluteFill} />
            </Pressable>
          ))}
        </View>
      )}

      {/* 新建/编辑笔记 Modal */}
      <Modal
        visible={noteModalOpen}
        transparent={false}
        animationType="slide"
        onRequestClose={() => setNoteModalOpen(false)}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={[styles.editorRoot, { backgroundColor: palette.pageBg }]}
        >
          <View
            style={[
              styles.editorBar,
              { paddingTop: Math.max(insets.top + 8, 16), borderBottomColor: palette.separator },
            ]}
          >
            <Pressable onPress={() => setNoteModalOpen(false)} style={styles.editorSide}>
              <Text style={[styles.editorCancel, font('400'), { color: palette.primaryText }]}>
                取消
              </Text>
            </Pressable>
            <Text style={[styles.editorTitle, font('600'), { color: palette.primaryText }]}>
              {editingNote ? '编辑笔记' : '新建私密笔记'}
            </Text>
            <Pressable
              onPress={handleSaveNote}
              style={[styles.editorSaveBtn, { backgroundColor: palette.accent }]}
            >
              <Text style={[styles.editorSaveText, font('600')]}>保存</Text>
            </Pressable>
          </View>
          <ScrollView contentContainerStyle={styles.editorBody} keyboardShouldPersistTaps="handled">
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
            {editingNote && (
              <Pressable
                onPress={() => handleDeleteNote(editingNote.id)}
                style={[styles.deleteNoteBtn, { backgroundColor: palette.cardBg }]}
              >
                <Text style={[styles.deleteNoteText, font('500'), { color: palette.danger }]}>
                  删除这条笔记
                </Text>
              </Pressable>
            )}
          </ScrollView>
        </KeyboardAvoidingView>
      </Modal>

      {/* 私密照片全屏预览 Modal */}
      <Modal
        visible={previewPhoto !== null}
        transparent={false}
        animationType="fade"
        onRequestClose={() => setPreviewPhoto(null)}
      >
        <View style={styles.previewRoot}>
          {previewPhoto ? (
            <Image
              source={{ uri: previewPhoto.uri }}
              contentFit="contain"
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
  emptyCard: {
    borderRadius: 20,
    alignItems: 'center',
    paddingVertical: 44,
    paddingHorizontal: 24,
  },
  iconBox: {
    width: 60,
    height: 60,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
  },
  title: { marginBottom: 8 },
  desc: { textAlign: 'center', lineHeight: 20, marginBottom: 22 },
  emptyBtn: {
    height: 44,
    paddingHorizontal: 24,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyBtnText: { color: '#ffffff', fontSize: 15 },
  noteList: { gap: 12 },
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
    paddingHorizontal: 16,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  editorSide: { minWidth: 56, paddingVertical: 6 },
  editorCancel: { fontSize: 16 },
  editorTitle: { fontSize: 17 },
  editorSaveBtn: {
    height: 34,
    paddingHorizontal: 16,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  editorSaveText: { color: '#ffffff', fontSize: 14 },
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
