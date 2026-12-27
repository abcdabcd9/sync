import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Keyboard,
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
import { useAppSettings } from '../../hooks/useAppSettings';
import { haptic } from '../../constants/haptics';
import SettingsPage from '../../components/settings/SettingsPage';
import GlassSurface from '../../components/ui/GlassSurface';
import SemanticIcon from '../../components/ui/SemanticIcon';
import ChatMediaPickerSheet, { type PickedMediaAsset } from '../../components/chat/ChatMediaPickerSheet';
import { useSharedTypography } from '../../components/ui/sharedTypography';
import { profileColors, profileType } from '../../components/profile/profileDesign';

type MomentVisibility = 'friends' | 'partner' | 'self';

interface LocalMomentPost {
  id: string;
  content: string;
  imageUris: string[];
  visibility: MomentVisibility;
  liked: boolean;
  createdAt: number;
}

const VISIBILITY_OPTIONS: readonly { key: MomentVisibility; label: string }[] = [
  { key: 'friends', label: '仅好友可见' },
  { key: 'partner', label: '仅搭子可见' },
  { key: 'self', label: '仅自己可见' },
];

function formatMomentTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function persistLocalPhoto(uri: string, uid: string): string {
  try {
    const dest = new File(Paths.document, `moment_${uid}_${Date.now()}_${Math.floor(Math.random() * 1000)}.jpg`);
    new File(uri).copy(dest);
    return dest.uri;
  } catch {
    return uri;
  }
}

/**
 * 我的动态（完整实现：发布文字/多图动态、可见范围、点赞、删除、按账号隔离持久化）。
 */
export default function MomentsScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? profileColors.dark : profileColors.light;
  const font = useSharedTypography();
  const insets = useSafeAreaInsets();
  const { user } = useAuth()!;
  const { settings } = useAppSettings();

  const storageKey = `@sync_moments_v1_${user?.id || 'guest'}`;
  const defaultVis: MomentVisibility = settings.momentsVisibility === 'self' ? 'self' : 'friends';

  const [posts, setPosts] = useState<LocalMomentPost[]>([]);
  const [composerOpen, setComposerOpen] = useState(false);
  const [photoPickerOpen, setPhotoPickerOpen] = useState(false);
  const [draftText, setDraftText] = useState('');
  const [draftImages, setDraftImages] = useState<string[]>([]);
  const [draftVis, setDraftVis] = useState<MomentVisibility>(defaultVis);

  useEffect(() => {
    let cancelled = false;
    AsyncStorage.getItem(storageKey)
      .then((raw) => {
        if (cancelled || !raw) return;
        const parsed = JSON.parse(raw) as LocalMomentPost[];
        if (Array.isArray(parsed)) setPosts(parsed);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [storageKey]);

  const commitPosts = useCallback(
    (updater: (prev: LocalMomentPost[]) => LocalMomentPost[]) => {
      setPosts((prev) => {
        const next = updater(prev);
        AsyncStorage.setItem(storageKey, JSON.stringify(next)).catch(() => {});
        return next;
      });
    },
    [storageKey],
  );

  const handlePickImages = () => {
    Keyboard.dismiss();
    setPhotoPickerOpen(true);
  };

  const handlePickedMomentAssets = (assets: PickedMediaAsset[]) => {
    if (!assets.length) return;
    const uid = user?.id || 'guest';
    const saved = assets.map((a) => persistLocalPhoto(a.uri, uid));
    setDraftImages((prev) => [...prev, ...saved].slice(0, 6));
    haptic.light();
  };

  const handlePublish = () => {
    const content = draftText.trim();
    if (!content && draftImages.length === 0) {
      Alert.alert('请输入内容', '至少输入一段文字或选择一张照片。');
      return;
    }
    const entry: LocalMomentPost = {
      id: `mom_${Date.now()}`,
      content,
      imageUris: draftImages,
      visibility: draftVis,
      liked: false,
      createdAt: Date.now(),
    };
    commitPosts((prev) => [entry, ...prev]);
    setDraftText('');
    setDraftImages([]);
    setDraftVis(defaultVis);
    setComposerOpen(false);
    haptic.success();
  };

  const handleDelete = (postId: string) => {
    haptic.warning();
    Alert.alert('删除动态', '确定要删除这条动态吗？', [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: () => {
          commitPosts((prev) => prev.filter((p) => p.id !== postId));
          haptic.success();
        },
      },
    ]);
  };

  return (
    <SettingsPage
      title="我的动态"
      subtitle="记录此刻，仅向你允许的范围展示"
      pageBgOverride={palette.pageBg}
      rightSlot={
        <Pressable
          onPress={() => {
            haptic.light();
            setDraftVis(defaultVis);
            setComposerOpen(true);
          }}
          accessibilityRole="button"
          accessibilityLabel="发布新动态"
          style={({ pressed }) => [pressed && styles.pressed]}
        >
          <GlassSurface dark={isDark} radius={22} style={styles.composePill}>
            <Text style={[styles.composePillText, font('600'), { color: palette.accent }]}>
              发布
            </Text>
          </GlassSurface>
        </Pressable>
      }
    >
      {posts.length === 0 ? (
        <View style={[styles.emptyCard, { backgroundColor: palette.cardBg }]}>
          <View style={[styles.iconBox, { backgroundColor: palette.accentSoft }]}>
            <SemanticIcon name="photo" size={28} color={palette.accent} />
          </View>
          <Text style={[profileType.tileTitle, font('600'), styles.title, { color: palette.primaryText }]}>
            还没有发布过动态
          </Text>
          <Text style={[profileType.caption, font('400'), styles.desc, { color: palette.secondaryText }]}>
            记录生活瞬间与日常心情，发布前可自由设定可见范围。
          </Text>
          <Pressable
            onPress={() => {
              haptic.light();
              setDraftVis(defaultVis);
              setComposerOpen(true);
            }}
            style={({ pressed }) => [
              styles.emptyActionBtn,
              { backgroundColor: palette.accent },
              pressed && styles.pressed,
            ]}
          >
            <Text style={[styles.emptyActionText, font('600')]}>发布第一条动态</Text>
          </Pressable>
        </View>
      ) : (
        <View style={styles.feedList}>
          {posts.map((post) => {
            const visLabel =
              VISIBILITY_OPTIONS.find((v) => v.key === post.visibility)?.label || '仅好友可见';
            return (
              <View key={post.id} style={[styles.postCard, { backgroundColor: palette.cardBg }]}>
                <View style={styles.postHeader}>
                  <Text style={[profileType.caption, font('500'), { color: palette.secondaryText }]}>
                    {formatMomentTime(post.createdAt)} · {visLabel}
                  </Text>
                  <Pressable
                    onPress={() => handleDelete(post.id)}
                    hitSlop={10}
                    accessibilityRole="button"
                    accessibilityLabel="删除动态"
                  >
                    <SemanticIcon name="trash" size={16} color={palette.mutedText} />
                  </Pressable>
                </View>

                {post.content ? (
                  <Text style={[styles.postBody, font('400'), { color: palette.primaryText }]}>
                    {post.content}
                  </Text>
                ) : null}

                {post.imageUris.length > 0 && (
                  <View style={styles.photoGrid}>
                    {post.imageUris.map((uri, idx) => (
                      <Image
                        key={`${post.id}_${idx}`}
                        source={{ uri }}
                        contentFit="cover"
                        style={[
                          styles.postPhoto,
                          post.imageUris.length === 1 && styles.postPhotoSingle,
                        ]}
                      />
                    ))}
                  </View>
                )}

                <View style={[styles.postFooter, { borderTopColor: palette.separator }]}>
                  <Pressable
                    onPress={() => {
                      haptic.selection();
                      commitPosts((prev) =>
                        prev.map((p) => (p.id === post.id ? { ...p, liked: !p.liked } : p)),
                      );
                    }}
                    style={({ pressed }) => [styles.likeBtn, pressed && styles.pressed]}
                  >
                    <Ionicons
                      name={post.liked ? 'heart' : 'heart-outline'}
                      size={18}
                      color={post.liked ? '#ff2d55' : palette.secondaryText}
                    />
                    <Text
                      style={[
                        styles.likeText,
                        font('500'),
                        { color: post.liked ? '#ff2d55' : palette.secondaryText },
                      ]}
                    >
                      {post.liked ? '已赞' : '赞'}
                    </Text>
                  </Pressable>
                </View>
              </View>
            );
          })}
        </View>
      )}

      {/* 发布动态 Modal */}
      <Modal
        visible={composerOpen}
        transparent={false}
        animationType="slide"
        onRequestClose={() => setComposerOpen(false)}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={[styles.composerRoot, { backgroundColor: palette.pageBg }]}
        >
          <View
            style={[
              styles.composerBar,
              { paddingTop: Math.max(insets.top + 8, 16), borderBottomColor: palette.separator },
            ]}
          >
            <Pressable onPress={() => setComposerOpen(false)} style={styles.composerSide}>
              <Text style={[styles.composerCancel, font('400'), { color: palette.primaryText }]}>
                取消
              </Text>
            </Pressable>
            <Text style={[styles.composerTitle, font('600'), { color: palette.primaryText }]}>
              发布动态
            </Text>
            <Pressable
              onPress={handlePublish}
              style={[styles.composerPublishBtn, { backgroundColor: palette.accent }]}
            >
              <Text style={[styles.composerPublishText, font('600')]}>发表</Text>
            </Pressable>
          </View>

          <ScrollView contentContainerStyle={styles.composerBody} keyboardShouldPersistTaps="handled">
            <TextInput
              style={[styles.composerInput, font('400'), { color: palette.primaryText }]}
              placeholder="记录此刻的想法..."
              placeholderTextColor={palette.mutedText}
              multiline
              textAlignVertical="top"
              value={draftText}
              onChangeText={setDraftText}
              maxLength={500}
              autoFocus
            />

            <View style={styles.draftPhotoGrid}>
              {draftImages.map((uri, idx) => (
                <View key={`${uri}_${idx}`} style={styles.draftPhotoWrap}>
                  <Image source={{ uri }} contentFit="cover" style={StyleSheet.absoluteFill} />
                  <Pressable
                    onPress={() => setDraftImages((prev) => prev.filter((_, i) => i !== idx))}
                    style={styles.removePhotoBtn}
                  >
                    <Ionicons name="close" size={14} color="#ffffff" />
                  </Pressable>
                </View>
              ))}
              {draftImages.length < 6 && (
                <Pressable
                  onPress={handlePickImages}
                  style={[
                    styles.addPhotoSlot,
                    { backgroundColor: palette.cardBg, borderColor: palette.separator },
                  ]}
                >
                  <Ionicons name="add" size={28} color={palette.secondaryText} />
                </Pressable>
              )}
            </View>

            <Text style={[styles.visHeading, font('600'), { color: palette.secondaryText }]}>
              谁可以看
            </Text>
            <View style={styles.visRow}>
              {VISIBILITY_OPTIONS.map((opt) => {
                const active = draftVis === opt.key;
                return (
                  <Pressable
                    key={opt.key}
                    onPress={() => {
                      haptic.selection();
                      setDraftVis(opt.key);
                    }}
                    style={[
                      styles.visChip,
                      {
                        backgroundColor: active ? palette.accentSoft : palette.cardBg,
                        borderColor: active ? palette.accent : palette.separator,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.visChipText,
                        font(active ? '600' : '400'),
                        { color: active ? palette.accent : palette.primaryText },
                      ]}
                    >
                      {opt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </ScrollView>
          <ChatMediaPickerSheet
            inline
            visible={photoPickerOpen}
            onClose={() => setPhotoPickerOpen(false)}
            mediaTypes="photo"
            maxSelection={Math.max(1, 6 - draftImages.length)}
            title="选择配图"
            confirmLabel="添加"
            onSendAssets={handlePickedMomentAssets}
          />
        </KeyboardAvoidingView>
      </Modal>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  composePill: {
    height: 40,
    paddingHorizontal: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  composePillText: { fontSize: 15 },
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
  emptyActionBtn: {
    height: 44,
    paddingHorizontal: 24,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyActionText: { color: '#ffffff', fontSize: 15 },
  feedList: { gap: 14 },
  postCard: {
    borderRadius: 20,
    padding: 16,
    gap: 12,
  },
  postHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  postBody: {
    fontSize: 16,
    lineHeight: 23,
  },
  photoGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  postPhoto: {
    width: 102,
    height: 102,
    borderRadius: 12,
    backgroundColor: '#1e1e22',
  },
  postPhotoSingle: {
    width: '100%',
    height: 210,
  },
  postFooter: {
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
  likeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 4,
    paddingHorizontal: 8,
  },
  likeText: { fontSize: 14 },
  composerRoot: { flex: 1 },
  composerBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  composerSide: { minWidth: 56, paddingVertical: 6 },
  composerCancel: { fontSize: 16 },
  composerTitle: { fontSize: 17 },
  composerPublishBtn: {
    height: 34,
    paddingHorizontal: 16,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  composerPublishText: { color: '#ffffff', fontSize: 14 },
  composerBody: { padding: 20, gap: 16 },
  composerInput: {
    minHeight: 120,
    fontSize: 16,
    lineHeight: 24,
  },
  draftPhotoGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  draftPhotoWrap: {
    width: 96,
    height: 96,
    borderRadius: 14,
    overflow: 'hidden',
    position: 'relative',
  },
  removePhotoBtn: {
    position: 'absolute',
    top: 4,
    right: 4,
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: 'rgba(0,0,0,0.65)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  addPhotoSlot: {
    width: 96,
    height: 96,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  visHeading: { fontSize: 13, marginTop: 8 },
  visRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  visChip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 14,
    borderWidth: 1,
  },
  visChipText: { fontSize: 14 },
  pressed: Platform.OS === 'ios' ? { opacity: 0.72 } : {},
});
