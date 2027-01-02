import type { ChatBackgroundParams } from '../../types/navigation';
import React, { useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import * as FileSystem from 'expo-file-system/legacy';
import { useLocalSearchParams, useRouter } from 'expo-router';

import { useAppTheme } from '../../context/ThemeContext';
import { useAuth } from '../../hooks/useAuth';
import { haptic } from '../../constants/haptics';
import { useChatPrefs } from '../../hooks/chat/useChatPrefs';
import ChatSubPageFrame from '../../components/chat/ChatSubPageFrame';
import { chatColors } from '../../components/chat/chatDesign';
import ChatMediaPickerSheet, { type PickedMediaAsset } from '../../components/chat/ChatMediaPickerSheet';
import { pickSingleSystemPhoto } from '../../utils/profileImage';
import SemanticIcon from '../../components/ui/SemanticIcon';
import { useSharedTypography } from '../../components/ui/sharedTypography';

type PresetKey = 'default' | 'light' | 'dark' | 'mist' | 'warm';

const PRESET_SWATCHES: readonly {
  key: PresetKey;
  label: string;
  lightBg: string;
  darkBg: string;
}[] = [
  { key: 'default', label: '跟随系统', lightBg: '#F2F2F7', darkBg: '#202124' },
  { key: 'light', label: '浅色', lightBg: '#F2F2F7', darkBg: '#F2F2F7' },
  { key: 'dark', label: '深色', lightBg: '#202124', darkBg: '#202124' },
  { key: 'mist', label: '雾蓝', lightBg: '#DCE5F0', darkBg: '#263242' },
  { key: 'warm', label: '暖米', lightBg: '#ECE4DA', darkBg: '#352F29' },
];

const DIM_STEPS = [0, 15, 25, 35, 50, 65] as const;

function parseBackgroundValue(raw: string): {
  mode: 'preset' | 'photo';
  preset: PresetKey;
  photoUri: string | null;
  dimPercent: number;
} {
  if (raw.startsWith('photo:')) {
    const rest = raw.slice('photo:'.length);
    const sep = rest.indexOf(':');
    if (sep > 0) {
      const pct = Number(rest.slice(0, sep));
      const uri = rest.slice(sep + 1);
      if (uri) {
        return {
          mode: 'photo',
          preset: 'default',
          photoUri: uri,
          dimPercent: Number.isFinite(pct) ? Math.max(0, Math.min(75, pct)) : 35,
        };
      }
    }
  }
  const validPreset = PRESET_SWATCHES.some((s) => s.key === raw) ? (raw as PresetKey) : 'default';
  return { mode: 'preset', preset: validPreset, photoUri: null, dimPercent: 35 };
}

async function persistChatBgPhoto(uri: string, uid: string, targetId: string): Promise<string> {
  try {
    if (uri.includes(`/chatbg_${uid}_${targetId}_`)) return uri;
    const baseDir = FileSystem.documentDirectory;
    if (!baseDir) return uri;
    const dest = `${baseDir}chatbg_${uid}_${targetId}_${Date.now()}.jpg`;
    await FileSystem.copyAsync({ from: uri, to: dest });
    return dest;
  } catch {
    return uri;
  }
}

function removeOldChatBgPhoto(oldUri: string | null, keepUri: string | null): void {
  if (!oldUri || oldUri === keepUri) return;
  if (!oldUri.includes('/chatbg_')) return;
  void FileSystem.deleteAsync(oldUri, { idempotent: true }).catch(() => {});
}

/**
 * 单聊独立背景设置页（对齐 Figma `14 · 聊天背景设置` 548:455 / 548:640）：
 * 支持自选相册照片 + 实时气泡预览窗 + 背景柔化压暗调节 + 5 款预设画布 + 恢复默认。
 */
export default function ChatBackgroundScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? chatColors.dark : chatColors.light;
  const font = useSharedTypography();
  const router = useRouter();
  const { user } = useAuth()!;
  const { targetId } = useLocalSearchParams<{
    [Key in keyof ChatBackgroundParams]: ChatBackgroundParams[Key];
  }>();

  const prefs = useChatPrefs(user);
  const savedRaw = prefs.getBackground(targetId);
  const syncCompositeKey = `${user?.id ?? 'guest'}::${targetId ?? ''}::${savedRaw}`;

  const [syncedKey, setSyncedKey] = useState(syncCompositeKey);
  const [mode, setMode] = useState<'preset' | 'photo'>(() => parseBackgroundValue(savedRaw).mode);
  const [preset, setPreset] = useState<PresetKey>(() => parseBackgroundValue(savedRaw).preset);
  const [photoUri, setPhotoUri] = useState<string | null>(() => parseBackgroundValue(savedRaw).photoUri);
  const [dimPercent, setDimPercent] = useState<number>(() => parseBackgroundValue(savedRaw).dimPercent);
  const [pickerOpen, setPickerOpen] = useState(false);

  if (syncCompositeKey !== syncedKey) {
    const parsed = parseBackgroundValue(savedRaw);
    setSyncedKey(syncCompositeKey);
    setMode(parsed.mode);
    setPreset(parsed.preset);
    setPhotoUri(parsed.photoUri);
    setDimPercent(parsed.dimPercent);
  }

  const activeSwatch = PRESET_SWATCHES.find((s) => s.key === preset) ?? PRESET_SWATCHES[0]!;
  const previewSolidBg = isDark ? activeSwatch.darkBg : activeSwatch.lightBg;
  const previewDarkBubbles =
    mode === 'photo' ? isDark : preset === 'dark' || (preset === 'default' && isDark);

  const handlePickedAssets = (assets: PickedMediaAsset[]) => {
    const first = assets[0];
    if (!first?.uri) return;
    // 预览阶段不立即写盘，仅在用户点击「应用到当前会话」时持久化并清理旧背景文件
    setPhotoUri(first.uri);
    setMode('photo');
    haptic.selection();
  };

  const handleApply = async () => {
    const prevSavedUri = parseBackgroundValue(savedRaw).photoUri;
    let finalPhotoUri: string | null = null;
    if (mode === 'photo' && photoUri) {
      finalPhotoUri = await persistChatBgPhoto(photoUri, user?.id || 'guest', targetId || 'room');
    }
    const nextValue =
      mode === 'photo' && finalPhotoUri ? `photo:${dimPercent}:${finalPhotoUri}` : preset;
    prefs.setBackground(targetId, nextValue);
    removeOldChatBgPhoto(prevSavedUri, finalPhotoUri);
    haptic.success();
    if (router.canGoBack()) router.back();
  };

  const handleReset = () => {
    const prevSavedUri = parseBackgroundValue(savedRaw).photoUri;
    setMode('preset');
    setPreset('default');
    setPhotoUri(null);
    setDimPercent(35);
    prefs.setBackground(targetId, 'default');
    removeOldChatBgPhoto(prevSavedUri, null);
    haptic.light();
  };

  return (
    <ChatSubPageFrame dark={isDark} title="聊天背景">
      {/* 实时聊天背景预览窗 */}
      <View style={[styles.previewBox, { backgroundColor: previewSolidBg }]}>
        {mode === 'photo' && photoUri ? (
          <Image
            source={{ uri: photoUri }}
            contentFit="cover"
            cachePolicy="memory-disk"
            transition={0}
            style={StyleSheet.absoluteFill}
          />
        ) : null}
        {mode === 'photo' ? (
          <View
            pointerEvents="none"
            style={[
              StyleSheet.absoluteFill,
              { backgroundColor: `rgba(0, 0, 0, ${dimPercent / 100})` },
            ]}
          />
        ) : null}

        <View style={styles.previewTag}>
          <Text style={[styles.previewTagText, font('500')]}>
            {mode === 'photo' ? '自选照片预览' : `${activeSwatch.label}预览`}
          </Text>
        </View>

        <View
          style={[
            styles.sampleBubbleIn,
            { backgroundColor: previewDarkBubbles ? 'rgba(42,44,49,0.94)' : 'rgba(255,255,255,0.94)' },
          ]}
        >
          <Text
            style={[
              styles.sampleBubbleText,
              font('400'),
              { color: previewDarkBubbles ? '#F5F5F7' : '#17171A' },
            ]}
          >
            这张背景看起来真舒服
          </Text>
        </View>

        <View style={styles.sampleBubbleOut}>
          <Text style={[styles.sampleBubbleText, font('400'), { color: '#FFFFFF' }]}>
            换上我们拍的晚霞
          </Text>
        </View>
      </View>

      {/* 自定义照片 */}
      <Text style={[styles.sectionTitle, font('700'), { color: palette.primaryText }]}>
        自定义照片
      </Text>
      <View style={[styles.groupCard, { backgroundColor: palette.cardBg }]}>
        <Pressable
          onPress={() => {
            haptic.light();
            setPickerOpen(true);
          }}
          accessibilityRole="button"
          accessibilityLabel="从相册选择照片"
          style={({ pressed }) => [
            styles.photoRow,
            { borderBottomColor: palette.rowSeparator },
            pressed && styles.pressed,
          ]}
        >
          <View style={styles.photoRowLeft}>
            <SemanticIcon name="photo" size={20} color={palette.accent} />
            <Text style={[styles.photoRowText, font('500'), { color: palette.accent }]}>
              从相册选择照片
            </Text>
          </View>
          <SemanticIcon name="chevronRight" size={14} color={palette.mutedText} />
        </Pressable>

        <View style={styles.dimRow}>
          <View style={styles.dimHeader}>
            <Text style={[styles.dimLabel, font('400'), { color: palette.primaryText }]}>
              背景柔化与压暗
            </Text>
            <Text style={[styles.dimValue, font('500'), { color: palette.secondaryText }]}>
              {dimPercent}%
            </Text>
          </View>
          <View style={styles.dimStepsRow}>
            {DIM_STEPS.map((pct) => {
              const active = dimPercent === pct;
              return (
                <Pressable
                  key={pct}
                  onPress={() => {
                    haptic.selection();
                    setDimPercent(pct);
                  }}
                  style={[
                    styles.dimChip,
                    {
                      backgroundColor: active ? palette.accent : palette.pageBg,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.dimChipText,
                      font(active ? '600' : '400'),
                      { color: active ? '#FFFFFF' : palette.secondaryText },
                    ]}
                  >
                    {pct}%
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      </View>

      {/* 预设画布 */}
      <Text style={[styles.sectionTitle, font('700'), { color: palette.primaryText }]}>
        预设画布
      </Text>
      <View style={styles.swatchRow}>
        {PRESET_SWATCHES.map((sw) => {
          const active = mode === 'preset' && preset === sw.key;
          const fill = isDark ? sw.darkBg : sw.lightBg;
          return (
            <Pressable
              key={sw.key}
              onPress={() => {
                haptic.selection();
                setMode('preset');
                setPreset(sw.key);
              }}
              style={styles.swatchCol}
            >
              <View
                style={[
                  styles.swatchBox,
                  {
                    backgroundColor: fill,
                    borderColor: active ? palette.accent : palette.divider,
                    borderWidth: active ? 2 : StyleSheet.hairlineWidth,
                  },
                ]}
              />
              <Text
                style={[
                  styles.swatchLabel,
                  font(active ? '500' : '400'),
                  { color: active ? palette.accent : palette.secondaryText },
                ]}
              >
                {sw.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      <Pressable
        onPress={() => {
          void handleApply();
        }}
        accessibilityRole="button"
        accessibilityLabel="应用到当前会话"
        style={({ pressed }) => [
          styles.applyBtn,
          { backgroundColor: palette.accent },
          pressed && styles.pressed,
        ]}
      >
        <Text style={[styles.applyBtnText, font('500')]}>应用到当前会话</Text>
      </Pressable>

      <Pressable
        onPress={handleReset}
        accessibilityRole="button"
        accessibilityLabel="恢复默认背景"
        style={({ pressed }) => [styles.resetBtn, pressed && styles.pressed]}
      >
        <Text style={[styles.resetBtnText, font('400'), { color: palette.secondaryText }]}>
          恢复默认背景
        </Text>
      </Pressable>

      <ChatMediaPickerSheet
        visible={pickerOpen}
        onClose={() => setPickerOpen(false)}
        mediaTypes="photo"
        maxSelection={1}
        title="选择聊天背景"
        confirmLabel="预览"
        onFallbackSystemPicker={() => {
          void pickSingleSystemPhoto({ quality: 0.85 }).then((uri) => {
            if (!uri) return;
            setPhotoUri(uri);
            setMode('photo');
            haptic.selection();
          });
        }}
        onSendAssets={handlePickedAssets}
      />
    </ChatSubPageFrame>
  );
}

const styles = StyleSheet.create({
  previewBox: {
    height: 186,
    borderRadius: 20,
    overflow: 'hidden',
    padding: 16,
    justifyContent: 'space-between',
    marginBottom: 20,
  },
  previewTag: {
    alignSelf: 'flex-start',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
    backgroundColor: 'rgba(0,0,0,0.36)',
  },
  previewTagText: {
    color: '#FFFFFF',
    fontSize: 11,
  },
  sampleBubbleIn: {
    alignSelf: 'flex-start',
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 16,
  },
  sampleBubbleOut: {
    alignSelf: 'flex-end',
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 16,
    backgroundColor: '#007AFF',
  },
  sampleBubbleText: {
    fontSize: 13,
  },
  sectionTitle: {
    fontSize: 16,
    marginBottom: 10,
    paddingHorizontal: 4,
  },
  groupCard: {
    borderRadius: 18,
    paddingHorizontal: 16,
    marginBottom: 22,
  },
  photoRow: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  photoRowLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  photoRowText: {
    fontSize: 16,
  },
  dimRow: {
    paddingVertical: 14,
    gap: 12,
  },
  dimHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  dimLabel: {
    fontSize: 14,
  },
  dimValue: {
    fontSize: 13,
  },
  dimStepsRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 6,
  },
  dimChip: {
    flex: 1,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dimChipText: {
    fontSize: 12,
  },
  swatchRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 10,
    marginBottom: 26,
  },
  swatchCol: {
    flex: 1,
    alignItems: 'center',
    gap: 6,
  },
  swatchBox: {
    width: '100%',
    aspectRatio: 1,
    borderRadius: 14,
  },
  swatchLabel: {
    fontSize: 12,
  },
  applyBtn: {
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  applyBtnText: {
    color: '#FFFFFF',
    fontSize: 16,
  },
  resetBtn: {
    alignItems: 'center',
    paddingVertical: 16,
  },
  resetBtnText: {
    fontSize: 14,
  },
  pressed: Platform.OS === 'ios' ? { opacity: 0.72 } : {},
});
