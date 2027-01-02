const { withAndroidManifest, withAndroidStyles } = require('@expo/config-plugins');

/**
 * Android 系统级后台留存与主题防反色增强插件：
 * - android:largeHeap="true"：允许高内存手机保留更大应用堆，显著降低长后台内存回收与 GC 卡顿；
 * - android:alwaysRetainTaskState="true"：阻止 Android 默认 30 分钟后自动清空任务栈把用户踢回首页；
 * - android:launchMode="singleTask"：桌面图标二次点开始终复原原任务栈与当前页面，绝不重建新实例；
 * - android:forceDarkAllowed="false"：禁止厂商系统强行反色浅色界面文字与头像。
 */
function withBackgroundRetention(config) {
  config = withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults?.manifest;
    const app = manifest?.application?.[0];
    if (!app) return cfg;

    app.$ = app.$ || {};
    app.$['android:largeHeap'] = 'true';

    const activities = Array.isArray(app.activity) ? app.activity : [];
    const mainActivity =
      activities.find((a) => a?.$?.['android:name'] === '.MainActivity') || activities[0];
    if (mainActivity) {
      mainActivity.$ = mainActivity.$ || {};
      mainActivity.$['android:alwaysRetainTaskState'] = 'true';
      mainActivity.$['android:launchMode'] = 'singleTask';
    }
    return cfg;
  });

  config = withAndroidStyles(config, (cfg) => {
    const styles = cfg.modResults?.resources?.style;
    if (!Array.isArray(styles)) return cfg;
    const appTheme = styles.find((s) => s?.$?.name === 'AppTheme');
    if (appTheme) {
      appTheme.item = Array.isArray(appTheme.item) ? appTheme.item : [];
      const existing = appTheme.item.find((i) => i?.$?.name === 'android:forceDarkAllowed');
      if (existing) {
        existing._ = 'false';
      } else {
        appTheme.item.push({ $: { name: 'android:forceDarkAllowed' }, _: 'false' });
      }
    }
    return cfg;
  });

  return config;
}

module.exports = withBackgroundRetention;
