import * as ScreenOrientation from 'expo-screen-orientation';
import { createCinemaOrientationOwner } from './cinemaOrientationOwner';

const locks = {
  adaptive: ScreenOrientation.OrientationLock.ALL,
  portrait: ScreenOrientation.OrientationLock.PORTRAIT_UP,
  landscape: ScreenOrientation.OrientationLock.LANDSCAPE,
} as const;

export const claimCinemaOrientation = createCinemaOrientationOwner(
  (orientation) => ScreenOrientation.lockAsync(locks[orientation]),
);
