import type { Id } from '../../convex/_generated/dataModel';
import { api } from '../../convex/_generated/api';
import { convexClient } from './convex';

export type MediaScope = 'avatar' | 'cover' | 'moment' | 'chat';

export interface UploadedConvexMedia {
  storageId?: Id<'_storage'>;
  r2Key?: string;
  /** 统一持久化对象路径：`r2:<key>` 或 `convex:<storageId>` */
  path: string;
  url: string | null;
}

function inferExtFromMime(mimeType: string, uri: string): string {
  const fromUri = uri.split('?')[0]?.split('.').pop()?.toLowerCase();
  if (fromUri && /^[a-z0-9]{2,5}$/.test(fromUri)) return fromUri;
  if (mimeType.includes('png')) return 'png';
  if (mimeType.includes('webp')) return 'webp';
  if (mimeType.includes('mp4')) return 'mp4';
  if (mimeType.includes('quicktime')) return 'mov';
  if (mimeType.includes('audio')) return 'm4a';
  return 'jpg';
}

function normalizeUploadUri(rawUri: string): string {
  const trimmed = rawUri.trim();
  if (/^file:\/(?!\/\/)/i.test(trimmed)) {
    return `file:///${trimmed.replace(/^file:\/*/i, '')}`;
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return trimmed;
  return `file://${trimmed.startsWith('/') ? '' : '/'}${trimmed}`;
}

async function readLocalBlobChecked(localUri: string): Promise<Blob> {
  const safeUri = normalizeUploadUri(localUri);
  const localResp = await fetch(safeUri);
  if (!localResp.ok) {
    throw new Error(`无法读取本地文件 (${localResp.status})`);
  }
  const blob = await localResp.blob();
  if (!blob || blob.size === 0) {
    throw new Error('本地文件为空');
  }
  return blob;
}

function withTimeout<T>(promise: Promise<T>, ms: number, code: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(code)), ms)),
  ]);
}

function assertConvexOnline(): void {
  if (!convexClient) {
    throw new Error('Convex 客户端未配置');
  }
  if (!convexClient.connectionState().isWebSocketConnected) {
    throw new Error('OFFLINE_NO_NETWORK');
  }
}

/**
 * 直传 Convex File Storage（主要用于需要 Convex Storage ID 的头像/封面/语音转写）
 */
export async function uploadLocalUriToConvex(
  localUri: string,
  scope: MediaScope,
  mimeType: string = 'image/jpeg',
): Promise<UploadedConvexMedia & { storageId: Id<'_storage'> }> {
  assertConvexOnline();
  const client = convexClient!;
  const blob = await readLocalBlobChecked(localUri);
  const uploadUrl = await withTimeout(
    client.mutation(api.storage.generateUploadUrl, {}),
    10000,
    'UPLOAD_URL_TIMEOUT',
  );

  const uploadResp = await withTimeout(
    fetch(uploadUrl, {
      method: 'POST',
      headers: { 'Content-Type': mimeType || blob.type || 'application/octet-stream' },
      body: blob,
    }),
    30000,
    'UPLOAD_PUT_TIMEOUT',
  );
  if (!uploadResp.ok) {
    throw new Error(`媒体上传失败 (${uploadResp.status})`);
  }
  const { storageId } = (await uploadResp.json()) as { storageId: Id<'_storage'> };
  const registered = await withTimeout(
    client.mutation(api.storage.registerMediaObject, {
      storageId,
      scope,
      mimeType: mimeType || blob.type || undefined,
    }),
    10000,
    'REGISTER_MEDIA_TIMEOUT',
  );
  return {
    storageId: registered.storageId,
    path: `convex:${registered.storageId}`,
    url: registered.url ?? null,
  };
}

/**
 * 优先直传 Cloudflare R2 私有桶（零出站流量费 + 7 天鉴权预签名链接），
 * 若 R2 不可用则自动降级至 Convex File Storage；断网时立刻抛错，绝不挂起。
 */
export async function uploadLocalUriToR2OrConvex(
  localUri: string,
  scope: MediaScope,
  mimeType: string = 'image/jpeg',
): Promise<UploadedConvexMedia> {
  assertConvexOnline();
  const client = convexClient!;
  try {
    const safeUri = normalizeUploadUri(localUri);
    const blob = await readLocalBlobChecked(safeUri);
    const ext = inferExtFromMime(mimeType, safeUri);
    const { r2Key, uploadUrl, readUrl } = await withTimeout(
      client.action(api.r2.createUploadUrl, {
        scope,
        mimeType,
        ext,
      }),
      10000,
      'R2_SIGN_TIMEOUT',
    );
    const putResp = await withTimeout(
      fetch(uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': mimeType || blob.type || 'application/octet-stream' },
        body: blob,
      }),
      30000,
      'R2_PUT_TIMEOUT',
    );
    if (!putResp.ok) {
      throw new Error(`R2 上传失败 (${putResp.status})`);
    }
    return {
      r2Key,
      path: `r2:${r2Key}`,
      url: readUrl,
    };
  } catch (err) {
    // 断网直接快速失败，不进入降级重试避免卡死或误触发后台排队
    if (!client.connectionState().isWebSocketConnected) {
      throw err;
    }
    console.warn('⚠️ R2 上传降级至 Convex Storage:', (err as { message?: string } | null)?.message ?? err);
    return await uploadLocalUriToConvex(localUri, scope, mimeType);
  }
}
