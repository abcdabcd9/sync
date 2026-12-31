import { NativeModules, TurboModuleRegistry } from 'react-native';
import Constants, { ExecutionEnvironment } from 'expo-constants';

/**
 * 判断当前是否运行在 Expo Go 宿主环境中。
 * Expo Go 不包含第三方自定义原生 SDK（如 Agora RTC / Agora Chat），
 * 识别后自动降级为纯 Convex 实时通道与友好提示，确保零闪退。
 */
export function isExpoGoRuntime(): boolean {
  try {
    if (Constants.executionEnvironment === ExecutionEnvironment.StoreClient) {
      return true;
    }
    const legacyOwnership = (Constants as { appOwnership?: string | null }).appOwnership;
    if (legacyOwnership === 'expo') {
      return true;
    }
  } catch {}
  return false;
}

/**
 * 安全探测某个原生 TurboModule / NativeModule 是否已编译进当前二进制包（绝不抛错）。
 */
export function hasNativeModule(moduleName: string): boolean {
  try {
    if (NativeModules && Object.prototype.hasOwnProperty.call(NativeModules, moduleName) && NativeModules[moduleName]) {
      return true;
    }
  } catch {}
  try {
    if (typeof TurboModuleRegistry?.get === 'function' && TurboModuleRegistry.get(moduleName)) {
      return true;
    }
  } catch {}
  return false;
}
