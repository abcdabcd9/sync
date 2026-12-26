import { Dimensions, Platform } from 'react-native';
import * as ScreenOrientation from 'expo-screen-orientation';
import { createCinemaOrientationOwner, type CinemaOrientation } from './cinemaOrientationOwner';

// Android 原生 ActivityInfo.SCREEN_ORIENTATION_LOCKED = 14：原地锁死当前旋转角，
// 避免不同厂商设备 Surface rotation 定义差异导致锁定瞬间左右横屏 180° 倒转。
const ANDROID_SCREEN_ORIENTATION_LOCKED = 14;

const locks = {
  // DEFAULT 在 iOS 上允许除倒立外的全部横竖屏方向（兼容所有刘海屏/灵动岛 iPhone 与 iPad），Android 交由系统自适应；
  // 原 ALL 包含 PORTRAIT_DOWN，在刘海屏 iPhone 上会被 iOS 直接抛 UnsupportedOrientationLockException 拒绝。
  adaptive: ScreenOrientation.OrientationLock.DEFAULT,
  portrait: ScreenOrientation.OrientationLock.PORTRAIT_UP,
  landscape: ScreenOrientation.OrientationLock.LANDSCAPE,
} as const;

async function resolveCurrentOrientationLock(): Promise<ScreenOrientation.OrientationLock> {
  const current = await ScreenOrientation.getOrientationAsync().catch(
    () => ScreenOrientation.Orientation.UNKNOWN,
  );
  switch (current) {
    case ScreenOrientation.Orientation.PORTRAIT_UP:
      return ScreenOrientation.OrientationLock.PORTRAIT_UP;
    case ScreenOrientation.Orientation.PORTRAIT_DOWN: {
      const supported = await ScreenOrientation.supportsOrientationLockAsync(
        ScreenOrientation.OrientationLock.PORTRAIT_DOWN,
      ).catch(() => false);
      return supported
        ? ScreenOrientation.OrientationLock.PORTRAIT_DOWN
        : ScreenOrientation.OrientationLock.PORTRAIT_UP;
    }
    case ScreenOrientation.Orientation.LANDSCAPE_LEFT:
      return ScreenOrientation.OrientationLock.LANDSCAPE_LEFT;
    case ScreenOrientation.Orientation.LANDSCAPE_RIGHT:
      return ScreenOrientation.OrientationLock.LANDSCAPE_RIGHT;
    default: {
      const { width, height } = Dimensions.get('window');
      return width >= height
        ? ScreenOrientation.OrientationLock.LANDSCAPE_RIGHT
        : ScreenOrientation.OrientationLock.PORTRAIT_UP;
    }
  }
}

async function applyCinemaOrientation(orientation: CinemaOrientation): Promise<void> {
  if (orientation === 'locked') {
    if (Platform.OS === 'android') {
      try {
        await ScreenOrientation.lockPlatformAsync({
          screenOrientationConstantAndroid: ANDROID_SCREEN_ORIENTATION_LOCKED,
        });
        return;
      } catch {
        // 个别环境不支持 lockPlatformAsync 时回退到当前方向单向锁
      }
    }
    const exactLock = await resolveCurrentOrientationLock();
    await ScreenOrientation.lockAsync(exactLock);
    return;
  }
  await ScreenOrientation.lockAsync(locks[orientation]);
}

export const claimCinemaOrientation = createCinemaOrientationOwner(applyCinemaOrientation);
