import type { LocalChatMessage } from './useChatMessages';
// --- START OF FILE src/hooks/chat/useMediaUpload.ts ---
import { useState, useCallback, useRef, useEffect } from 'react';
import { Alert, Linking, Platform } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { safeManipulateImage, type ImageManipulatorAction } from '../../utils/safeImageManipulator';
import * as VideoThumbnails from 'expo-video-thumbnails';
import { File } from 'expo-file-system';
import * as Haptics from 'expo-haptics';
import * as Crypto from 'expo-crypto';

import { uploadLocalUriToR2OrConvex } from '../../services/convexMedia';
import { sendAgoraChatMessage } from '../../services/agoraChat';
import { sendPushNotification } from '../../services/pushService';
import { persistMedia, resolveLocalMedia } from '../../services/mediaCache';
import { getSignedUrl } from './useSignedMediaUrl';
import { useOwnerKey } from '../useOwnerKey';

const MAX_MEDIA_BYTES = 50 * 1024 * 1024; // 50MB
export const SIGNED_URL_TTL = 60 * 60 * 24 * 7;

export interface UploadResult {
  path: string;
  signedUrl: string | null;
}

export interface MediaUploadUser {
  id: string;
}

export interface MediaUploadOptions {
  targetId: string | null | undefined;
  user: MediaUploadUser | null | undefined;
  saveAndSend: (msg: LocalChatMessage) => void;
  patchMessage?: (id: string, patch: Record<string, unknown>) => void;
  deleteMessage?: (id: string) => void;
}

export interface LocalPickedAsset {
  uri: string;
  type: 'image' | 'video';
  width?: number;
  height?: number;
  original?: boolean;
}

export interface MediaUploadApi {
  uploading: boolean;
  uploadProgress: number;
  pickAndSendMedia: () => Promise<void>;
  sendMediaAssets: (assets: LocalPickedAsset[]) => Promise<void>;
  uploadMediaFile: typeof uploadMediaFile;
  createSignedMediaUrl: typeof createSignedMediaUrl;
}

export function cleanStoragePath(pathOrUrl: string | null | undefined): string {
  if (!pathOrUrl || typeof pathOrUrl !== 'string') return '';
  const trimmed = pathOrUrl.trim();
  if (!trimmed) return '';
  if (/^(file|content|ph|assets-library|data|blob):/i.test(trimmed)) return '';
  return trimmed;
}

export async function createSignedMediaUrl(
  fileName: string | null | undefined,
  expiresIn: number = SIGNED_URL_TTL,
): Promise<string | null> {
  const objectPath = cleanStoragePath(fileName);
  if (!objectPath) return null;
  return await getSignedUrl(objectPath, expiresIn);
}

/**
 * 统一媒体上传入口（直传 Cloudflare R2 私有桶，零出站流量费；不可用时自动降级 Convex Storage）
 */
export async function uploadMediaFile(
  uri: string | null | undefined,
  prefix: string,
  userId: string | null | undefined,
): Promise<UploadResult | null> {
  if (!uri || !userId) return null;
  try {
    let safeUri = uri.trim();
    if (Platform.OS === 'ios' && !/^[a-z][a-z0-9+.-]*:\/\//i.test(safeUri)) {
      safeUri = 'file://' + safeUri;
    }

    let ext: string | undefined = uri.split('.').pop()?.split('?')[0];
    if (!ext || ext.length > 5) {
      if (prefix === 'audio') ext = 'm4a';
      else if (prefix === 'vid') ext = 'mp4';
      else ext = 'jpg';
    }

    const uploaded = await uploadLocalUriToR2OrConvex(safeUri, 'chat', guessContentType(ext));
    return {
      path: uploaded.path,
      signedUrl: uploaded.url,
    };
  } catch (e) {
    console.warn('媒体上传失败:', (e as { message?: string } | null | undefined)?.message || e);
    return null;
  }
}

function guessContentType(ext: string | null | undefined): string {
  switch (String(ext || '').toLowerCase()) {
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'png':
      return 'image/png';
    case 'webp':
      return 'image/webp';
    case 'heic':
      return 'image/heic';
    case 'heif':
      return 'image/heif';
    case 'gif':
      return 'image/gif';
    case 'mp4':
      return 'video/mp4';
    case 'mov':
      return 'video/quicktime';
    case 'm4v':
      return 'video/x-m4v';
    case 'm4a':
      return 'audio/mp4';
    case 'aac':
      return 'audio/aac';
    case 'mp3':
      return 'audio/mpeg';
    case 'wav':
      return 'audio/wav';
    case 'caf':
      return 'audio/x-caf';
    default:
      return 'application/octet-stream';
  }
}

function getLocalFileSize(uri: string): number | null {
  try {
    const info = new File(uri).info();
    return typeof info?.size === 'number' ? info.size : null;
  } catch {
    return null;
  }
}

const MAX_COMPRESSED_EDGE = 1920;

async function prepareImageForUpload(
  asset: LocalPickedAsset,
): Promise<{ uri: string; width: number; height: number }> {
  const origW = Number(asset.width) || 0;
  const origH = Number(asset.height) || 0;
  if (asset.original) {
    return { uri: asset.uri, width: origW, height: origH };
  }
  try {
    const actions: ImageManipulatorAction[] = [];
    if (origW > 0 && origH > 0) {
      const longEdge = Math.max(origW, origH);
      if (longEdge > MAX_COMPRESSED_EDGE) {
        actions.push(
          origW >= origH
            ? { resize: { width: MAX_COMPRESSED_EDGE } }
            : { resize: { height: MAX_COMPRESSED_EDGE } },
        );
      }
    }
    const manipulated = await safeManipulateImage(asset.uri, actions, {
      compress: 0.72,
      format: 'jpeg',
    });
    if (!manipulated) {
      return { uri: asset.uri, width: origW, height: origH };
    }
    return {
      uri: manipulated.uri,
      width: manipulated.width || origW,
      height: manipulated.height || origH,
    };
  } catch {
    return { uri: asset.uri, width: origW, height: origH };
  }
}

export function useMediaUpload({
  targetId,
  user,
  saveAndSend,
  patchMessage,
}: MediaUploadOptions): MediaUploadApi {
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const uploadingRef = useRef(false);
  const pendingQueueRef = useRef<LocalPickedAsset[]>([]);
  const mountedRef = useRef(true);
  const { ownerKey, isOwnerKeyCurrent } = useOwnerKey();

  // 切号、切换会话或页面卸载时立刻清空尚未开始的媒体队列，杜绝把账号 A 的私密媒体传给账号 B
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      pendingQueueRef.current = [];
    };
  }, []);

  useEffect(() => {
    pendingQueueRef.current = [];
  }, [ownerKey, targetId]);

  const sendSingleAsset = useCallback(
    async (asset: LocalPickedAsset, ownerKeySnapshot: string): Promise<void> => {
      if (!user || !targetId) return;
      const isStillValid = () => mountedRef.current && isOwnerKeyCurrent(ownerKeySnapshot);
      if (!isStillValid()) return;
      const preSize = getLocalFileSize(asset.uri);
      if (preSize && preSize > MAX_MEDIA_BYTES) {
        Alert.alert('文件过大', '单个照片或视频不能超过 50MB。');
        return;
      }

      const isVideo = asset.type === 'video';
      const msgType = isVideo ? 'video' : 'image';
      const prefix = isVideo ? 'vid' : 'img';

      const msgId = Crypto.randomUUID();
      let optimisticInserted = false;

      try {
        // 非原图图片先按长边 ≤ 1920px / JPEG 0.72 压缩（同时统一 HEIC→JPEG 跨端兼容）
        const prepared = isVideo
          ? { uri: asset.uri, width: Number(asset.width) || 0, height: Number(asset.height) || 0 }
          : await prepareImageForUpload(asset);
        if (!isStillValid()) return;

        const sandboxMediaUri = await persistMedia(
          prepared.uri,
          msgId,
          isVideo ? 'video' : 'image',
        );
        if (!isStillValid()) return;
        const localMediaUri = sandboxMediaUri || prepared.uri;

        // 落盘后再次校验体积（覆盖 Android content:// 此前无法读取大小的场景）
        const localSize = getLocalFileSize(localMediaUri);
        if (localSize && localSize > MAX_MEDIA_BYTES) {
          Alert.alert('文件过大', '单个照片或视频不能超过 50MB。');
          return;
        }

        let localThumbUri: string | null = null;
        if (isVideo) {
          try {
            const { uri } = await VideoThumbnails.getThumbnailAsync(localMediaUri, { time: 500 });
            localThumbUri = uri;
          } catch {}
        }
        if (!isStillValid()) return;

        const sandboxThumbUri = localThumbUri
          ? await persistMedia(localThumbUri, msgId, 'thumb')
          : null;
        if (!isStillValid()) return;
        const localThumbFinal = sandboxThumbUri || localThumbUri;

        saveAndSend({
          id: msgId,
          type: msgType,
          mediaUrl: localMediaUri,
          localUri: localMediaUri,
          thumbnailUrl: localThumbFinal,
          localThumbUri: localThumbFinal,
          mediaWidth: prepared.width,
          mediaHeight: prepared.height,
          isMe: true,
          status: 'sending',
          timestamp: Date.now(),
        });
        optimisticInserted = true;

        setUploadProgress(0.3);
        // 始终读取已持久化的沙盒副本上传，避免 Android content:// 临时授权过期
        const mediaResult = await uploadMediaFile(localMediaUri, prefix, user.id);
        if (!isStillValid()) return;
        setUploadProgress(0.6);

        let thumbResult: UploadResult | null = null;
        if (localThumbFinal) {
          thumbResult = await uploadMediaFile(localThumbFinal, 'thumb', user.id);
          if (!isStillValid()) return;
        }
        setUploadProgress(0.9);

        if (!mediaResult?.path) throw new Error('media upload failed');

        // 上传成功后立刻落盘 remotePath/remoteThumbPath，若发送环节失败，后续重发直接复用云端对象
        patchMessage?.(msgId, {
          remotePath: mediaResult.path,
          ...(thumbResult?.path ? { remoteThumbPath: thumbResult.path } : {}),
        });

        const sent = await sendAgoraChatMessage(user.id, targetId, {
          clientMsgId: msgId,
          type: msgType,
          mediaUrl: mediaResult.path,
          thumbnailUrl: thumbResult?.path ?? null,
        });
        if (!isStillValid()) return;
        if (!sent.ok) throw new Error(sent.error || 'send failed');

        const finalId = sent.msgId || msgId;
        const sandboxMedia =
          (finalId !== msgId && (sandboxMediaUri || localMediaUri)
            ? await persistMedia(sandboxMediaUri || localMediaUri, finalId, isVideo ? 'video' : 'image')
            : null) ||
          sandboxMediaUri ||
          (await resolveLocalMedia(finalId, isVideo ? 'video' : 'image'));
        const sandboxThumb =
          (finalId !== msgId && (sandboxThumbUri || localThumbFinal)
            ? await persistMedia(sandboxThumbUri || localThumbFinal, finalId, 'thumb')
            : null) ||
          sandboxThumbUri ||
          (await resolveLocalMedia(finalId, 'thumb'));
        if (!isStillValid()) return;
        patchMessage?.(msgId, {
          id: finalId,
          mediaUrl: mediaResult.path,
          thumbnailUrl: thumbResult?.path ?? null,
          remotePath: mediaResult.path,
          remoteThumbPath: thumbResult?.path ?? null,
          localUri: sandboxMedia || localMediaUri,
          localThumbUri: sandboxThumb || localThumbFinal,
          status: 'sent',
        });

        const msgLabel = isVideo ? '[视频]' : '[图片]';
        void sendPushNotification(targetId, '', msgLabel, {
          type: 'chat',
          targetId: user.id,
        });

        setUploadProgress(1);
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      } catch (e) {
        if (!isStillValid()) return;
        console.warn(
          '离线/发送失败，已标记为待重发',
          (e as { message?: string } | null | undefined)?.message || e,
        );
        if (optimisticInserted) {
          patchMessage?.(msgId, { status: 'failed' });
        }
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      }
    },
    [user, targetId, saveAndSend, patchMessage, isOwnerKeyCurrent],
  );

  const sendMediaAssets = useCallback(
    async (assets: LocalPickedAsset[]): Promise<void> => {
      if (!user || !targetId || !assets.length) return;
      const ownerKeySnapshot = ownerKey;
      pendingQueueRef.current.push(...assets);
      if (uploadingRef.current) return;
      uploadingRef.current = true;
      setUploading(true);
      setUploadProgress(0);
      try {
        while (pendingQueueRef.current.length > 0) {
          if (!mountedRef.current || !isOwnerKeyCurrent(ownerKeySnapshot)) {
            pendingQueueRef.current = [];
            break;
          }
          const item = pendingQueueRef.current.shift()!;
          await sendSingleAsset(item, ownerKeySnapshot);
        }
      } finally {
        uploadingRef.current = false;
        if (mountedRef.current) {
          setUploading(false);
          setUploadProgress(0);
        }
      }
    },
    [user, targetId, sendSingleAsset, ownerKey, isOwnerKeyCurrent],
  );

  const pickAndSendMedia = useCallback(async (): Promise<void> => {
    if (!user || !targetId) return;

    let result: ImagePicker.ImagePickerResult;
    try {
      // iOS 14+ PHPicker 与 Android 13+ Photo Picker 无需完整相册读权限即可直接拉起系统选择器
      result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images', 'videos'],
        quality: 0.72,
        videoMaxDuration: 120,
      });
    } catch {
      Alert.alert('无法打开相册', '请在系统设置中允许 Sync 访问相册后再试。', [
        { text: '取消', style: 'cancel' },
        { text: '前往设置', onPress: () => void Linking.openSettings() },
      ]);
      return;
    }

    if (result.canceled || !result.assets?.length) return;

    const asset = result.assets[0]!;
    await sendMediaAssets([
      {
        uri: asset.uri,
        type: asset.type === 'video' ? 'video' : 'image',
        width: asset.width,
        height: asset.height,
        original: true,
      },
    ]);
  }, [user, targetId, sendMediaAssets]);

  return {
    uploading,
    uploadProgress,
    pickAndSendMedia,
    sendMediaAssets,
    uploadMediaFile,
    createSignedMediaUrl,
  };
}

export default useMediaUpload;
// --- END OF FILE src/hooks/chat/useMediaUpload.ts ---
