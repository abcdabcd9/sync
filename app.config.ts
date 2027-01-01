import type { ConfigContext, ExpoConfig } from 'expo/config';

export default ({ config }: ConfigContext): ExpoConfig => {
  const isDevVariant = process.env.APP_VARIANT === 'development';

  return {
    ...config,
    name: isDevVariant ? 'Sync test' : config.name ?? 'Sync',
    version: isDevVariant ? '3.0.2' : config.version ?? '2.1.0',
    slug: config.slug ?? 'my-app',
    ios: {
      ...config.ios,
      bundleIdentifier: isDevVariant
        ? 'com.mycoupleapp.app'
        : config.ios?.bundleIdentifier ?? 'com.sync.app',
    },
    android: {
      ...config.android,
      package: isDevVariant
        ? 'com.mycoupleapp.app'
        : config.android?.package ?? 'com.sync.app',
    },
  };
};
