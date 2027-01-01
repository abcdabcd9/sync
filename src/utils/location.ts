// --- START OF FILE src/utils/location.ts ---
import * as Location from 'expo-location';

export type LocationCoordsInput =
  | { lat: number; lng: number }
  | { latitude: number; longitude: number };

/**
 * 带超时的 Promise 包装器（保持原有超时语义与 settlement 顺序）。
 */
export function withTimeout<T>(
  promise: PromiseLike<T>,
  ms: number,
  label = 'operation',
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timeout after ${ms}ms`));
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * 将 `{ lat, lng }` 或 `{ latitude, longitude }` 归一化为 Expo SDK 58 要求的坐标形态。
 */
export function normalizeGeocodeCoords(
  coords: LocationCoordsInput | null | undefined,
): { latitude: number; longitude: number } | null {
  if (!coords || typeof coords !== 'object') return null;
  const latitude = 'latitude' in coords ? coords.latitude : coords.lat;
  const longitude = 'longitude' in coords ? coords.longitude : coords.lng;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  return { latitude, longitude };
}

/**
 * 反向地理编码：将坐标解析为可读地址字符串；失败或超时时安全回退空串。
 */
export async function resolveAddress(
  coords: LocationCoordsInput | null | undefined,
): Promise<string> {
  const normalized = normalizeGeocodeCoords(coords);
  if (!normalized) return '';
  try {
    const places = await withTimeout(
      Location.reverseGeocodeAsync(normalized),
      6000,
      'reverseGeocode',
    );
    const p = places?.[0];
    if (!p) return '';
    const parts = [p.name, p.street, p.district, p.city, p.region, p.country]
      .filter((v): v is string => Boolean(v))
      .filter((v, i, arr) => arr.indexOf(v) === i);
    return parts.join(' ');
  } catch {
    return '';
  }
}

export interface PendingChatLocation {
  ownerId?: string | null;
  targetId: string;
  lat: string;
  lng: string;
  label: string;
  nonce: string;
}

let pendingChatLocation: PendingChatLocation | null = null;
const pendingLocationListeners = new Set<() => void>();

export function setPendingChatLocation(loc: PendingChatLocation): void {
  pendingChatLocation = loc;
  for (const fn of pendingLocationListeners) {
    try {
      fn();
    } catch {}
  }
}

export function getPendingChatLocation(
  targetId: string | undefined,
  ownerId?: string | null,
): PendingChatLocation | null {
  if (!targetId || !pendingChatLocation) return null;
  if (ownerId && pendingChatLocation.ownerId && pendingChatLocation.ownerId !== ownerId) {
    return null;
  }
  return pendingChatLocation.targetId === targetId ? pendingChatLocation : null;
}

export function clearPendingChatLocation(targetId?: string): void {
  if (!pendingChatLocation) return;
  if (!targetId || pendingChatLocation.targetId === targetId) {
    pendingChatLocation = null;
    for (const fn of pendingLocationListeners) {
      try {
        fn();
      } catch {}
    }
  }
}

export function subscribePendingChatLocation(listener: () => void): () => void {
  pendingLocationListeners.add(listener);
  return () => {
    pendingLocationListeners.delete(listener);
  };
}
// --- END OF FILE src/utils/location.ts ---
