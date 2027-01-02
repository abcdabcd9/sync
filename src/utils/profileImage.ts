import { Alert, Linking } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as FileSystem from 'expo-file-system/legacy';
import { safeManipulateImage, type ImageManipulatorAction } from './safeImageManipulator';

const AVATAR_CACHE_DIR = `${FileSystem.documentDirectory ?? ''}avatar_cache/`;

function sanitizeProfileSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'unknown';
}

/**
 * 拉起系统原生态图片选择器（iOS 14+ PHPicker / iPadOS / Android 13+ Photo Picker）：
 * - 不前置拦截 `requestMediaLibraryPermissionsAsync`，即使用户拒绝完整相册权限也能正常单选图片；
 * - 兼容所有版本 iPhone（含 iPhone 17 Pro / iOS 18/26）与 iPad，及 Expo Go / Dev Build。
 */
export async function pickSingleSystemPhoto(opts?: {
  allowsEditing?: boolean;
  aspect?: [number, number];
  quality?: number;
}): Promise<string | null> {
  try {
    const res = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsEditing: Boolean(opts?.allowsEditing),
      ...(opts?.allowsEditing && opts?.aspect ? { aspect: opts.aspect } : {}),
      quality: opts?.quality ?? 0.85,
    });
    if (res.canceled || !res.assets?.[0]?.uri) return null;
    return res.assets[0].uri;
  } catch {
    Alert.alert('无法打开系统相册', '请在系统设置中允许 Sync 访问照片后再试。', [
      { text: '取消', style: 'cancel' },
      { text: '前往设置', onPress: () => void Linking.openSettings() },
    ]);
    return null;
  }
}

/**
 * 将所选图片统一转码为通用 JPEG 并持久化至应用沙盒（`Paths.document`）：
 * - 彻底解决 iOS HEIC/ProRAW 原片直接拷贝成 `.jpg` 导致跨端/云端解析失败或 DCIM 拷贝失败的问题；
 * - 限制长边尺寸，兼顾清晰度与上传速度。
 */
export async function saveNormalizedProfileImage(
  sourceUri: string,
  prefix: 'profile_avatar' | 'profile_cover',
  userId: string,
  maxEdge: number = 1920,
): Promise<string> {
  let readyUri = sourceUri;
  try {
    const actions: ImageManipulatorAction[] =
      maxEdge > 0 ? [{ resize: { width: maxEdge } }] : [];
    // 若无法预先获知宽高，仅在头像（640）或明显超宽时缩放；封面先以 JPEG 0.85 转码避免放大窄图
    const manipulated = await safeManipulateImage(
      sourceUri,
      prefix === 'profile_avatar' ? actions : [],
      {
        compress: prefix === 'profile_avatar' ? 0.88 : 0.84,
        format: 'jpeg',
      },
    );
    if (manipulated) {
      readyUri = manipulated.uri || sourceUri;
      // 封面若长边超过 maxEdge 再等比缩小一次，确保极高像素 iPhone 48MP 照片不爆内存
      if (
        prefix === 'profile_cover' &&
        maxEdge > 0 &&
        Math.max(manipulated.width || 0, manipulated.height || 0) > maxEdge
      ) {
        const resizeAction: ImageManipulatorAction =
          (manipulated.width || 0) >= (manipulated.height || 0)
            ? { resize: { width: maxEdge } }
            : { resize: { height: maxEdge } };
        const resized = await safeManipulateImage(readyUri, [resizeAction], {
          compress: 0.84,
          format: 'jpeg',
        });
        if (resized?.uri) readyUri = resized.uri;
      }
    }
  } catch {
    // 转码异常时保留原 URI 继续落盘
  }

  try {
    if (FileSystem.documentDirectory) {
      const dirInfo = await FileSystem.getInfoAsync(AVATAR_CACHE_DIR);
      if (!dirInfo.exists) {
        await FileSystem.makeDirectoryAsync(AVATAR_CACHE_DIR, { intermediates: true });
      }
      const kind = prefix === 'profile_avatar' ? 'avatar' : 'cover';
      const safeUid = sanitizeProfileSegment(userId);
      const destUri = `${AVATAR_CACHE_DIR}${safeUid}_${kind}_${Date.now()}.jpg`;
      await FileSystem.copyAsync({ from: readyUri, to: destUri });
      // 顺带清理文档根目录下历史遗留的同前缀旧孤儿文件
      try {
        const rootEntries = await FileSystem.readDirectoryAsync(FileSystem.documentDirectory);
        const legacyPrefix = `${prefix}_${userId}_`;
        for (const name of rootEntries) {
          if (name.startsWith(legacyPrefix) && name.endsWith('.jpg')) {
            void FileSystem.deleteAsync(`${FileSystem.documentDirectory}${name}`, { idempotent: true }).catch(() => {});
          }
        }
      } catch {}
      return destUri;
    }
    return readyUri;
  } catch {
    return readyUri;
  }
}
