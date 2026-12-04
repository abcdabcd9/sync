import * as Location from 'expo-location';

/**
 * Keep the existing timeout and Promise settlement order.
 * @template T
 * @param {PromiseLike<T>} promise
 * @param {number} ms
 * @param {string} [label]
 * @returns {Promise<T>}
 */
export function withTimeout(promise, ms, label = 'operation') {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timeout after ${ms}ms`));
    }, ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (err) => { clearTimeout(timer); reject(err); },
    );
  });
}

/**
 * The existing screen forwards { lat, lng } unchanged. Expo SDK 58 expects
 * { latitude, longitude } and rejects that legacy shape. Preserve the empty
 * address fallback and its Promise ordering during the type-only migration.
 * @param {{ lat: number, lng: number } | null} coords
 * @returns {Promise<string>}
 */
export async function resolveAddress(coords) {
  try {
    const places = await withTimeout(Location.reverseGeocodeAsync(coords), 6000, 'reverseGeocode');
    const p = places?.[0];
    if (!p) return '';
    const parts = [p.name, p.street, p.district, p.city, p.region, p.country]
      .filter(Boolean)
      .filter((v, i, arr) => arr.indexOf(v) === i);
    return parts.join(' ');
  } catch {
    return '';
  }
}
