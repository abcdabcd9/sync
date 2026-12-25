export type DeviceLayout = 'compact' | 'tablet-portrait' | 'tablet-landscape';

export function getDeviceLayout(width: number, height: number): DeviceLayout {
  if (Math.min(width, height) < 600) return 'compact';
  return width > height ? 'tablet-landscape' : 'tablet-portrait';
}
