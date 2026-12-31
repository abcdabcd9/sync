import type { Id } from '../../convex/_generated/dataModel';
import { api } from '../../convex/_generated/api';
import { convexClient } from './convex';

export type MediaScope = 'avatar' | 'cover' | 'moment' | 'chat';

export interface UploadedConvexMedia {
  storageId: Id<'_storage'>;
  url: string | null;
}

/**
 * 将本地媒体 URI 上传至 Convex File Storage 并登记归属（后续可无缝切 Cloudflare R2 预签名）
 */
export async function uploadLocalUriToConvex(
  localUri: string,
  scope: MediaScope,
  mimeType: string = 'image/jpeg',
): Promise<UploadedConvexMedia> {
  if (!convexClient) {
    throw new Error('Convex 客户端未配置');
  }
  const uploadUrl = await convexClient.mutation(api.storage.generateUploadUrl, {});
  const localResp = await fetch(localUri);
  const blob = await localResp.blob();

  const uploadResp = await fetch(uploadUrl, {
    method: 'POST',
    headers: { 'Content-Type': mimeType || blob.type || 'application/octet-stream' },
    body: blob,
  });
  if (!uploadResp.ok) {
    throw new Error(`媒体上传失败 (${uploadResp.status})`);
  }
  const { storageId } = (await uploadResp.json()) as { storageId: Id<'_storage'> };
  const registered = await convexClient.mutation(api.storage.registerMediaObject, {
    storageId,
    scope,
    mimeType: mimeType || blob.type || undefined,
  });
  return { storageId: registered.storageId, url: registered.url ?? null };
}
