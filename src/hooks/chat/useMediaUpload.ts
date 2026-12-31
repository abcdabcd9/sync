import type { LocalChatMessage } from './useChatMessages';
// --- START OF FILE src/hooks/chat/useMediaUpload.ts ---
import { useState, useCallback, useRef } from 'react';
import { Alert, Platform } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as VideoThumbnails from 'expo-video-thumbnails';
import { File } from 'expo-file-system';
import * as Haptics from 'expo-haptics';
import * as Crypto from 'expo-crypto';

import { uploadLocalUriToR2OrConvex } from '../../services/convexMedia';
import { sendAgoraChatMessage } from '../../services/agoraChat';
import { sendPushNotification } from '../../services/pushService';
import { persistMedia, resolveLocalMedia } from '../../services/mediaCache';
import { getSignedUrl } from './useSignedMediaUrl';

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

export function useMediaUpload({
  targetId,
  user,
  saveAndSend,
  patchMessage,
}: MediaUploadOptions): MediaUploadApi {
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const uploadingRef = useRef(false);

  const sendSingleAsset = useCallback(
    async (asset: LocalPickedAsset): Promise<void> => {
      if (!user || !targetId) return;
      const size = getLocalFileSize(asset.uri);
      if (size && size > MAX_MEDIA_BYTES) {
        Alert.alert('文件过大', '单个照片或视频不能超过 50MB。');
        return;
      }

      const isVideo = asset.type === 'video';
      const msgType = isVideo ? 'video' : 'image';
      const prefix = isVideo ? 'vid' : 'img';

      const msgId = Crypto.randomUUID();
      let optimisticInserted = false;

      try {
        let localThumbUri: string | null = null;
        if (isVideo) {
          try {
            const { uri } = await VideoThumbnails.getThumbnailAsync(asset.uri, { time: 500 });
            localThumbUri = uri;
          } catch {}
        }

        const sandboxMediaUri = await persistMedia(asset.uri, msgId, isVideo ? 'video' : 'image');
        const sandboxThumbUri = localThumbUri
          ? await persistMedia(localThumbUri, msgId, 'thumb')
          : null;

        const assetW = Number(asset.width) || 0;
        const assetH = Number(asset.height) || 0;
        const localMediaUri = sandboxMediaUri || asset.uri;
        const localThumbFinal = sandboxThumbUri || localThumbUri;

        saveAndSend({
          id: msgId,
          type: msgType,
          mediaUrl: localMediaUri,
          localUri: localMediaUri,
          thumbnailUrl: localThumbFinal,
          localThumbUri: localThumbFinal,
          mediaWidth: assetW,
          mediaHeight: assetH,
          isMe: true,
          status: 'sending',
          timestamp: Date.now(),
        });
        optimisticInserted = true;

        setUploadProgress(0.3);
        const mediaResult = await uploadMediaFile(asset.uri, prefix, user.id);
        setUploadProgress(0.6);

        let thumbResult: UploadResult | null = null;
        if (localThumbUri) {
          thumbResult = await uploadMediaFile(localThumbUri, 'thumb', user.id);
        }
        setUploadProgress(0.9);

        if (!mediaResult?.path) throw new Error('media upload failed');

        const sent = await sendAgoraChatMessage(user.id, targetId, {
          type: msgType,
          mediaUrl: mediaResult.path,
          thumbnailUrl: thumbResult?.path ?? null,
        });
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
    [user, targetId, saveAndSend, patchMessage],
  );

  const sendMediaAssets = useCallback(
    async (assets: LocalPickedAsset[]): Promise<void> => {
      if (!user || !targetId || !assets.length) return;
      if (uploadingRef.current) return;
      uploadingRef.current = true;
      setUploading(true);
      setUploadProgress(0);
      try {
        for (const item of assets) {
          await sendSingleAsset(item);
        }
      } finally {
        uploadingRef.current = false;
        setUploading(false);
        setUploadProgress(0);
      }
    },
    [user, targetId, sendSingleAsset],
  );

  const pickAndSendMedia = useCallback(async (): Promise<void> => {
    if (!user || !targetId) return;
    if (uploadingRef.current) return;

    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) return;
    } catch {}

    let result: ImagePicker.ImagePickerResult;
    try {
      result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images', 'videos'],
        quality: 0.6,
        videoMaxDuration: 120,
      });
    } catch {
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
