import type { Action, ImageResult, SaveOptions } from 'expo-image-manipulator';

type ImageManipulatorModule = typeof import('expo-image-manipulator');

let cachedModule: ImageManipulatorModule | null | undefined;

function loadImageManipulator(): ImageManipulatorModule | null {
  if (cachedModule !== undefined) return cachedModule;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('expo-image-manipulator') as ImageManipulatorModule;
    if (typeof mod?.manipulateAsync === 'function') {
      cachedModule = mod;
      return cachedModule;
    }
    cachedModule = null;
  } catch {
    cachedModule = null;
  }
  return cachedModule;
}

export type ImageManipulatorAction = Action;

export interface SafeManipulateOptions {
  compress?: number;
  format?: 'jpeg' | 'png' | 'webp';
  base64?: boolean;
}

/**
 * OTA 安全包装的 `expo-image-manipulator`：
 * - 新版原生安装包正常执行裁剪与 JPEG 转码；
 * - 未编入 `ExpoImageManipulator` 原生模块的旧版二进制（如 v2.0.3 热更用户）自动返回 null，
 *   调用方平滑回退到原图 URI，绝不触发启动或运行期闪退。
 */
export async function safeManipulateImage(
  uri: string,
  actions: Action[] = [],
  options: SafeManipulateOptions = {},
): Promise<ImageResult | null> {
  const mod = loadImageManipulator();
  if (!mod) return null;
  const formatMap = mod.SaveFormat;
  const saveFormat =
    options.format === 'png'
      ? formatMap.PNG
      : options.format === 'webp'
        ? formatMap.WEBP
        : formatMap.JPEG;
  const saveOptions: SaveOptions = {
    compress: options.compress,
    format: saveFormat,
    base64: options.base64,
  };
  return await mod.manipulateAsync(uri, actions, saveOptions);
}
