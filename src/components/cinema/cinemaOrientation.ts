import * as ScreenOrientation from 'expo-screen-orientation';
import { createCinemaOrientationOwner } from './cinemaOrientationOwner';

const locks = {
  // DEFAULT 在 iOS 上允许除倒立外的全部横竖屏方向（兼容所有刘海屏/灵动岛 iPhone 与 iPad），Android 交由系统自适应；
  // 原 ALL 包含 PORTRAIT_DOWN，在刘海屏 iPhone 上会被 iOS 直接抛 UnsupportedOrientationLockException 拒绝。
  adaptive: ScreenOrientation.OrientationLock.DEFAULT,
  portrait: ScreenOrientation.OrientationLock.PORTRAIT_UP,
  landscape: ScreenOrientation.OrientationLock.LANDSCAPE,
} as const;

export const claimCinemaOrientation = createCinemaOrientationOwner(
  (orientation) => ScreenOrientation.lockAsync(locks[orientation]),
);
